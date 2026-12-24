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

// With disabled chances, both autoprocess and autobank still use the unified
// per-material processing path. 36 gathering successes followed by 36 normal
// processing successes, with exactly the first 7 material saves succeeding.
const draws:number[]=[];
for(let i=0;i<36;i++) draws.push(0);
for(let i=0;i<36;i++) draws.push(0,i<7?0:0.9);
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
  // gather success; first lucky; second lucky (guaranteed double gather);
  // then one successful processing action per item.
  const sequence=[0,firstRoll,secondRoll,0,0];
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
  0,0.005,  // success, lucky (no double)
  0,0.5,    // success, normal
  0,0.5,    // success, normal, bag now full
  0,0,0,    // all three processing actions succeed; saving is guaranteed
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
  p.auto_process_bank_chance=0;
  p.role_stats[role].tier=tier;
  p.role_stats[role].gather_success=1;
  p.role_stats[role].process_success=1;
  p.role_stats[role].material_save=0;
  return Gauntlet.generateOneLoop(p,role,cfg,new SequenceRandom(draws),0,false).deposit.amount;
}
if(oneItemAt('Melee',9,forcedLuckyCfg,[0,0])!==40) throw new Error('T9 lucky item should be T10 material');
if(oneItemAt('Melee',10,forcedLuckyCfg,[0,0])!==40) throw new Error('T10 must never lucky-upgrade');
if(oneItemAt('Melee',10,forcedLuckyCfg,[0,0],'Generic T11')!==40) throw new Error('Named T11 still has T10 materials and cannot lucky-upgrade');
if(oneItemAt('Defense',7,forcedLuckyCfg,[0,0])!==16) throw new Error('Defense gathering cannot lucky-upgrade');
const truncatedCfg=Gauntlet.deepClone(forcedLuckyCfg);
truncatedCfg.material_values=truncatedCfg.material_values.slice(0,8);
if(oneItemAt('Health',7,truncatedCfg,[0,0])!==16) throw new Error('Lucky upgrade must not exceed configured material values');

// Newly shipped unlock defaults and missing-field behavior.
for (const [tier, chance] of [[0,0],[7,0],[8,0.05],[9,0.05],[10,0.15],[11,0.15]]) {
  const p=docMS.defaults.profiles[`Generic T${tier}`];
  if (Gauntlet.autoProcessBankChance(p)!==chance) throw new Error(`T${tier} unlock should be ${chance}`);
  const old=Gauntlet.deepClone(p);
  delete old.auto_process_bank_chance;
  if (Gauntlet.autoProcessBankChance(old)!==chance) throw new Error(`Old T${tier} unlock fallback should be ${chance}`);
}
const customMissing=Gauntlet.deepClone(profile);customMissing.name='My custom';delete customMissing.auto_process_bank_chance;
if(Gauntlet.autoProcessBankChance(customMissing)!==0) throw new Error('Legacy custom unlock must default to 0%');
const profileWithUnlock=Gauntlet.deepClone(customMissing);profileWithUnlock.auto_process_bank_chance=0.05;
if(Gauntlet.profileSignature(customMissing)===Gauntlet.profileSignature(profileWithUnlock)) throw new Error('Unlock must affect profile signature');

// A double gather can yield one instant-bank item and one normal bag item,
// even with only one free slot. Both award gather XP independently. An
// autoprocessed and autobanked item can also generate a saved raw resource
// that stays outside the bag until the normal deposit.
const autoProfile=Gauntlet.deepClone(docMS.defaults.profiles['Generic T8']);
autoProfile.backpack_size=1;
autoProfile.auto_process_bank_chance=0.15;
const autoRole=autoProfile.role_stats.Health;
autoRole.double_gather=1;
autoRole.gather_success=1;
autoRole.process_success=1;
autoRole.material_save=1;
const noLuckyAutoCfg=Gauntlet.deepClone(cfgMS);
noLuckyAutoCfg.lucky_upgrade_chance=0;
// gather success, first item autoprocess yes, autobank yes,
// bonus item autoprocess no, autobank no, ordinary processing succeeds.
const autoExample=Gauntlet.generateOneLoop(autoProfile,'Health',noLuckyAutoCfg,
  new SequenceRandom([0,0,0,0.9,0.9,0]),0,true);
if(autoExample.instantDeposits.length!==1 || autoExample.instantDeposits[0].amount!==22) throw new Error('Expected immediate processed T8 autobank of 22');
if(autoExample.deposit.amount!==36) throw new Error(`Expected bag processed 22 + floor((22+22)/3)=36, got ${autoExample.deposit.amount}`);
if(autoExample.instantDeposits[0].time>=autoExample.deposit.time) throw new Error('Autobank must precede normal deposit');
if(autoExample.xpEvents.length!==4 || autoExample.xpEvents.reduce((sum,e)=>sum+e.multiplier,0)!==3.5) throw new Error('Expected 2 gather XP + half autoprocess XP + ordinary process XP');

// Raw autobank rounds a fractional material contribution independently, not
// as part of the material-save accumulator. T8 raw 22/3 => 7 or 8.
const rawExample=(roundRoll:number)=>Gauntlet.generateOneLoop(autoProfile,'Health',noLuckyAutoCfg,
  new SequenceRandom([0,0.9,0,roundRoll,0.9,0.9,0]),0,true);
const rawUp=rawExample(0.2),rawDown=rawExample(0.8);
if(rawUp.instantDeposits[0].amount!==8 || rawDown.instantDeposits[0].amount!==7) throw new Error('Raw autobank must use per-item probabilistic rounding');
if(rawUp.deposit.amount!==29 || rawDown.deposit.amount!==29) throw new Error('Raw autobank must not trigger save, but bag processing can');
if(rawUp.xpEvents.length!==3 || rawUp.xpEvents.reduce((sum,e)=>sum+e.multiplier,0)!==3) throw new Error('Double gather must produce 2 gather XP and 1 normal process XP');

// An item autoprocessed into the bag skips the later processing action; its
// saved raw input still contributes once on normal deposit.
const processedBag=Gauntlet.deepClone(autoProfile);
processedBag.role_stats.Health.double_gather=0;
const preprocessed=Gauntlet.generateOneLoop(processedBag,'Health',noLuckyAutoCfg,
  new SequenceRandom([0,0,0.9]),0,true);
if(preprocessed.deposit.amount!==29 || preprocessed.instantDeposits.length!==0) throw new Error('Preprocessed bag item should give 22+floor(22/3)=29');
if(preprocessed.xpEvents.length!==2 || preprocessed.xpEvents[1].multiplier!==0.5) throw new Error('Preprocessed item must award only half processing XP');

// Autos are checked during gathering only: a raw item left in the bag must
// get a standard processing attempt even when its subsequent process fails.
const rawFail=Gauntlet.deepClone(processedBag);
rawFail.role_stats.Health.process_success=0;
const rawFailLoop=Gauntlet.generateOneLoop(rawFail,'Health',noLuckyAutoCfg,
  new SequenceRandom([0,0.9,0.9,0.5]),0,true);
if(rawFailLoop.deposit.amount!==0 || rawFailLoop.xpEvents[1].multiplier!==noLuckyAutoCfg.failure_xp_mult) throw new Error('Failed ordinary processing should lose raw item');

// Independently replay every worker's completed loops to verify that the
// simulator applies instant autobanks at their actual times, schedules the
// next loop only on normal deposit, and awards XP at the right wave.
for (const seed of [1023,4019,9531]) {
  const player=Gauntlet.deepClone(docMS.defaults.profiles['Generic T8']);
  player.auto_process_bank_chance=0.15;
  const party=Array.from({length:5},()=>player);
  const roles:Gauntlet.Role[]=['Health','Melee','Ranged','Magic','Defense'];
  const run=Gauntlet.simulateOne(party,roles,0,cfgMS,seed);
  const expected:Record<Gauntlet.Role,number>={Health:cfgMS.starting_stat,Melee:cfgMS.starting_stat,Ranged:cfgMS.starting_stat,Magic:cfgMS.starting_stat,Defense:cfgMS.starting_stat};
  let expectedXp=0;
  let instantCount=0;
  for(let worker=0;worker<party.length;worker++) {
    const role=roles[worker];
    const rng=Gauntlet.FAST_RNG_FACTORY.worker(seed,worker);
    let t=0;
    for(let loopNum=0;loopNum<1000 && t<run.death_time;loopNum++) {
      const loop=Gauntlet.generateOneLoop(player,role,cfgMS,rng,t,worker===0);
      for(const ev of loop.instantDeposits) {
        if(ev.time<=run.death_time+1e-9){expected[role]+=ev.amount;instantCount++;}
      }
      if(loop.deposit.time<=run.death_time+1e-9) expected[role]+=loop.deposit.amount;
      if(worker===0) for(const ev of loop.xpEvents) {
        if(ev.time<=run.death_time+1e-9) expectedXp+=(cfgMS.action_xp_base+cfgMS.action_xp_wave_slope*Gauntlet.currentWaveForXp(ev.time,cfgMS))*ev.multiplier;
      }
      t=loop.deposit.time;
    }
  }
  if(instantCount<10) throw new Error('Expected many real-time autobank events in replay check');
  if(run.final_max_hp!==expected.Health || run.final_melee!==expected.Melee || run.final_ranged!==expected.Ranged || run.final_magic!==expected.Magic || run.final_defense!==expected.Defense) {
    throw new Error(`Event queue mismatch for seed ${seed}: ${JSON.stringify(expected)} vs ${JSON.stringify(run)}`);
  }
  if(Math.abs(run.action_xp-expectedXp)>1e-6) throw new Error(`Timed XP mismatch seed ${seed}: ${run.action_xp} vs ${expectedXp}`);
}

console.log(JSON.stringify({
  exact_example:exact.deposit.amount,
  failed_processing_example:failed.deposit.amount,
  double_gather_lucky_cases:[32,38,38,44],
  mixed_tier_material_save:mixed.deposit.amount,
  defense_and_t10_no_upgrade:true,
}));
