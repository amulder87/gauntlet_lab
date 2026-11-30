/// <reference path="../src/core.ts" />
/// <reference path="../src/engine.ts" />
declare const require:any; declare const __dirname:string;
const fsMS=require('fs'), pathMS=require('path');
const docMS=JSON.parse(fsMS.readFileSync(pathMS.join(__dirname,'../public/gauntlet_lab_config.default.json'),'utf8')) as Gauntlet.ConfigDocument;
const cfgMS=Gauntlet.deepClone(docMS.defaults.game);

class SequenceRandom implements Gauntlet.RandomSource {
  private idx=0;
  constructor(private readonly values:number[]) {}
  random():number {
    if(this.idx>=this.values.length) throw new Error(`SequenceRandom exhausted at draw ${this.idx}`);
    return this.values[this.idx++];
  }
  uniform(a:number,b:number):number { return a+(b-a)*this.random(); }
}
class ConstantRandom implements Gauntlet.RandomSource {
  constructor(private readonly value:number) {}
  random():number { return this.value; }
  uniform(a:number,b:number):number { return a+(b-a)*this.value; }
}


if(Math.abs(Gauntlet.defaultMaterialSaveForTier(7)-0.175)>1e-12) throw new Error('Expected T7 fallback material save to be 17.5%');
if(Math.abs(Gauntlet.defaultMaterialSaveForTier(4)-0.10)>1e-12) throw new Error('Expected T4 fallback material save to be 10%');
if(Math.abs(Gauntlet.defaultMaterialSaveForTier(10)-0.25)>1e-12) throw new Error('Expected T10 fallback material save to be 25%');

const fallbackProfile=Gauntlet.deepClone(docMS.defaults.profiles['Generic T7']);
delete fallbackProfile.role_stats.Health.material_save;
if(Math.abs(Gauntlet.materialSaveChance(fallbackProfile.role_stats.Health)-0.175)>1e-12) throw new Error('Missing T7 material save should fall back to 17.5%');
const explicitFallbackProfile=Gauntlet.deepClone(fallbackProfile);
explicitFallbackProfile.role_stats.Health.material_save=0.175;
if(Gauntlet.profileSignature(fallbackProfile)!==Gauntlet.profileSignature(explicitFallbackProfile)) throw new Error('Missing tier-default material save should deduplicate like the equivalent explicit value');
const namedT11=Gauntlet.deepClone(docMS.defaults.profiles['Generic T11']);
if(Math.abs(Gauntlet.materialSaveChance(namedT11.role_stats.Health)-0.30)>1e-12) throw new Error('Shipped Generic T11 profile should explicitly use 30% material save');
delete namedT11.role_stats.Health.material_save;
if(Math.abs(Gauntlet.materialSaveChance(namedT11.role_stats.Health)-0.25)>1e-12) throw new Error('Missing material save on T11-named profile should fall back from its actual T10 role tier to 25%');

const profile=Gauntlet.deepClone(docMS.defaults.profiles['Generic T7']);
profile.backpack_size=36;
profile.role_stats.Health.gather_success=1;
profile.role_stats.Health.double_gather=0;
profile.role_stats.Health.process_success=1;
profile.role_stats.Health.material_save=0.20;

// 36 gather successes, with 35 failed double-gather checks; then 36 successful
// processing actions, with exactly the first 7 material-save checks succeeding.
const draws:number[]=[];
for(let i=0;i<36;i++){draws.push(0);if(i<35)draws.push(0.9);}
for(let i=0;i<36;i++){draws.push(0);draws.push(i<7?0:0.9);}
// Disable luck in the historical example so the original deterministic
// sequence remains unchanged and still exercises material-save behavior.
const noLuckyCfg=Gauntlet.deepClone(cfgMS);
noLuckyCfg.lucky_upgrade_chance=0;
const exact=Gauntlet.generateOneLoop(profile,'Health',noLuckyCfg,new SequenceRandom(draws),0,false);
if(exact.deposit.amount!==613) throw new Error(`Expected T7 example deposit 613, got ${exact.deposit.amount}`);
if(Gauntlet.savedRawContribution(7,16,cfgMS)!==37) throw new Error('Expected 7 saved T7 raws to contribute 37');

const failProfile=Gauntlet.deepClone(profile);
failProfile.role_stats.Health.process_success=0;
failProfile.role_stats.Health.material_save=1;
const failed=Gauntlet.generateOneLoop(failProfile,'Health',cfgMS,new ConstantRandom(0.5),0,false);
if(failed.deposit.amount!==0) throw new Error(`Processing failures must not trigger material saving; got deposit ${failed.deposit.amount}`);

// Exercise each gathered item independently, including BOTH items of a double
// gather. A T7 normal good is worth 16 and a lucky T8 one is worth 22.
if (cfgMS.lucky_upgrade_chance !== 0.01) throw new Error('Lucky-upgrade default should be 1%');
const luckyProfile=Gauntlet.deepClone(profile);
luckyProfile.backpack_size=2;
luckyProfile.role_stats.Health.double_gather=1;
luckyProfile.role_stats.Health.material_save=0;
function testDoubleLucky(firstRoll:number,secondRoll:number,expected:number):void {
  // gather success; first lucky; double gather success; second lucky;
  // then one successful processing action for each gathered item.
  const sequence=[0,firstRoll,0,secondRoll,0,0];
  const amount=Gauntlet.generateOneLoop(luckyProfile,'Health',cfgMS,new SequenceRandom(sequence),0,false).deposit.amount;
  if(amount!==expected) throw new Error(`Double gather luck ${firstRoll}/${secondRoll}: expected ${expected}, got ${amount}`);
}
testDoubleLucky(0.5,0.5,32);      // neither upgraded
testDoubleLucky(0.005,0.5,38);    // only first upgraded
testDoubleLucky(0.5,0.005,38);    // only second upgraded
testDoubleLucky(0.005,0.005,44);  // both upgraded

// Each successful material save retains the RAW item's own tier, including
// lucky upgraded items. Floor the total raw value once across mixed tiers.
const luckySaveProfile=Gauntlet.deepClone(luckyProfile);
luckySaveProfile.backpack_size=3;
luckySaveProfile.role_stats.Health.double_gather=0;
luckySaveProfile.role_stats.Health.material_save=1;
const mixedRawSequence=[
  0,0.005,0.5, // success, lucky, no double
  0,0.5,0.5,   // success, normal, no double
  0,0.5,       // success, normal, bag now full
  0,0, 0,0, 0,0, // all three processing actions succeed and save material
];
const mixed=Gauntlet.generateOneLoop(luckySaveProfile,'Health',cfgMS,new SequenceRandom(mixedRawSequence),0,false);
// Processed: 22+16+16=54. Saved raw: floor((22+16+16)/3)=18.
if(mixed.deposit.amount!==72) throw new Error(`Expected mixed-tier saved-raw deposit 72, got ${mixed.deposit.amount}`);

// Failed processing loses an upgraded raw good, regardless of save chance.
const luckyFail=Gauntlet.deepClone(luckySaveProfile);
luckyFail.backpack_size=1;
luckyFail.role_stats.Health.process_success=0;
const forcedLuckyCfg=Gauntlet.deepClone(cfgMS);
forcedLuckyCfg.lucky_upgrade_chance=1;
const luckyFailAmount=Gauntlet.generateOneLoop(luckyFail,'Health',forcedLuckyCfg,new ConstantRandom(0.5),0,false).deposit.amount;
if(luckyFailAmount!==0) throw new Error('Failed lucky-item processing must lose the entire good');

// At T9, lucky gathering promotes the item to T10's value. At T10 (including
// Generic T11's underlying T10 role) there is NO lucky roll, even at 100%.
function oneItemAt(role:Gauntlet.Role,tier:number,cfg:Gauntlet.GameConfig,draws:number[],profileName='Generic T7'):number {
  const p=Gauntlet.deepClone(docMS.defaults.profiles[profileName]);
  p.backpack_size=1;
  p.role_stats[role].tier=tier;
  p.role_stats[role].gather_success=1;
  p.role_stats[role].process_success=1;
  p.role_stats[role].material_save=0;
  return Gauntlet.generateOneLoop(p,role,cfg,new SequenceRandom(draws),0,false).deposit.amount;
}
if(oneItemAt('Melee',9,forcedLuckyCfg,[0,0.5,0])!==40) throw new Error('T9 lucky item should be T10 material');
if(oneItemAt('Melee',10,forcedLuckyCfg,[0,0])!==40) throw new Error('T10 must never lucky-upgrade');
if(oneItemAt('Melee',10,forcedLuckyCfg,[0,0],'Generic T11')!==40) throw new Error('Named T11 still has T10 materials and cannot lucky-upgrade');
if(oneItemAt('Defense',7,forcedLuckyCfg,[0,0])!==16) throw new Error('Defense gathering cannot lucky-upgrade');
const truncatedCfg=Gauntlet.deepClone(forcedLuckyCfg);
truncatedCfg.material_values=truncatedCfg.material_values.slice(0,8);
if(oneItemAt('Health',7,truncatedCfg,[0,0])!==16) throw new Error('Lucky upgrade must not exceed configured material values');

console.log(JSON.stringify({
  exact_example:exact.deposit.amount,
  failed_processing_example:failed.deposit.amount,
  double_gather_lucky_cases:[32,38,38,44],
  mixed_tier_material_save:mixed.deposit.amount,
  defense_and_t10_no_upgrade:true,
}));
