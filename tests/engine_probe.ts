/// <reference path="../src/core.ts" />
/// <reference path="../src/engine.ts" />
/// <reference path="./python_random_reference.ts" />
declare const require: any;
declare const __dirname: string;
const fs = require('fs');
const path = require('path');
const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '../public/gauntlet_lab_config.default.json'),'utf8')) as Gauntlet.ConfigDocument;
const state = doc.defaults;
const profiles = state.party.map(s=>state.profiles[s.profile_name]);
const roles = state.party.map(s=>s.manual_role);
// Published enemy HP checkpoints across the original and eased curves.
// The boundary wave (100) must still use the original growth and milestone.
const expectedEnemyHp: Array<[number,number]> = [
  [1,33],[20,2132],[40,14207],[60,70995],[80,315363],
  [99,807330],[100,1313298],[101,1355612],
  [120,2581477],[140,4933315],[149,6386385],[150,6570690],
];
for (const [wave,expected] of expectedEnemyHp) {
  const actual=Gauntlet.enemyHealth(wave,state.game);
  if (actual!==expected) throw new Error(`Enemy HP wave ${wave}: expected ${expected}, got ${actual}`);
}
const customLate = Gauntlet.deepClone(state.game);
customLate.health_late_growth=1;
customLate.health_late_milestone_mult=1;
if (Gauntlet.enemyHealth(100,customLate)!==Gauntlet.enemyHealth(100,state.game)) throw new Error('Late-game parameters must not change Wave 100 HP');
if (Gauntlet.enemyHealth(120,customLate)===Gauntlet.enemyHealth(120,state.game)) throw new Error('Late-game parameters should affect Wave 120 HP');
const customEasing = Gauntlet.deepClone(state.game);
customEasing.health_easing_wave=120;
if (Gauntlet.enemyHealth(100,customEasing)!==Gauntlet.enemyHealth(100,state.game)) throw new Error('Later easing point must not change earlier HP');
if (Gauntlet.enemyHealth(120,customEasing)===Gauntlet.enemyHealth(120,state.game)) throw new Error('Moving easing point should change Wave 120 HP');
console.log(JSON.stringify({
  health: [1,19,20,30,40].map(w=>Gauntlet.enemyHealth(w,state.game)),
  attack: [1,19,20,30,40].map(w=>Gauntlet.enemyAttack(w,state.game)),
  defense: [1,19,20,30,40].map(w=>Gauntlet.enemyDefense(w,state.game)),
  run: Gauntlet.simulateOne(profiles,roles,0,state.game,12345,GauntletReference.PYTHON_RNG_FACTORY),
  metrics: Gauntlet.aggregateToMetrics(Gauntlet.simulateChunk(profiles,roles,0,state.game,0,100,12345,GauntletReference.PYTHON_RNG_FACTORY),30)
}));
