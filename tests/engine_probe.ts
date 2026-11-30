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

// Regression cases from actual in-game combat observations. Damage should be
// rounded only after summing the three incoming lanes; outgoing damage floors.
const observedIncoming: Array<{player:[number,number,number,number]; enemy:[number,number,number]; damage:number}> = [
  {player:[230,10,10,120], enemy:[1,1,1], damage:2},
  {player:[230,10,10,120], enemy:[2,2,2], damage:4},
  {player:[445,10,10,225], enemy:[3,3,3], damage:5},
  {player:[445,10,10,225], enemy:[3,4,4], damage:6},
  {player:[445,10,10,225], enemy:[3,4,6], damage:8},
  {player:[722,10,10,355], enemy:[9,8,12], damage:13},
  {player:[959,10,10,480], enemy:[16,14,16], damage:18},
  {player:[1174,10,10,580], enemy:[27,28,16], damage:24},
  {player:[1362,10,10,670], enemy:[24,72,34], damage:44},
  {player:[1631,10,10,794], enemy:[58,67,48], damage:48},
  {player:[25804,26221,21707,20634], enemy:[6030,2553,8469], damage:185},
];
const observedOutgoing: Array<{player:[number,number,number]; enemyDefense:number; damage:number}> = [
  {player:[949,10,10], enemyDefense:27, damage:927},
  {player:[25804,26221,21707], enemyDefense:135, damage:60189},
];
function armyStats(melee:number,ranged:number,magic:number,defense:number):Record<Gauntlet.Role,number> {
  return {Health:10,Melee:melee,Ranged:ranged,Magic:magic,Defense:defense};
}
if (state.game.mitigation_constant!==600 || state.game.player_defense_factor!==1.5) throw new Error('Unexpected mitigation defaults');
for (const {player,enemy,damage} of observedIncoming) {
  const actual=Gauntlet.incomingDamage(enemy,armyStats(...player),state.game);
  if (actual!==damage) throw new Error(`Incoming regression: expected ${damage}, got ${actual}`);
}
for (const {player,enemyDefense,damage} of observedOutgoing) {
  const actual=Gauntlet.outgoingDamage(armyStats(...player,10),enemyDefense,state.game);
  if (actual!==damage) throw new Error(`Outgoing regression: expected ${damage}, got ${actual}`);
}
const baselineStats=armyStats(230,10,10,120);
const baselineHit=Gauntlet.incomingDamage([2,2,2],baselineStats,state.game);
const lowerFactor=Gauntlet.deepClone(state.game); lowerFactor.player_defense_factor=0;
if (Gauntlet.incomingDamage([2,2,2],baselineStats,lowerFactor)<=baselineHit) throw new Error('Player defense factor must affect incoming damage');
const lowerMitigation=Gauntlet.deepClone(state.game); lowerMitigation.mitigation_constant=300;
if (Gauntlet.incomingDamage([2,2,2],baselineStats,lowerMitigation)>=baselineHit) throw new Error('Shared mitigation constant must affect incoming damage');
if (Gauntlet.outgoingDamage(baselineStats,27,lowerMitigation)>=Gauntlet.outgoingDamage(baselineStats,27,state.game)) throw new Error('Shared mitigation constant must affect outgoing damage');
console.log(JSON.stringify({
  health: [1,19,20,30,40].map(w=>Gauntlet.enemyHealth(w,state.game)),
  attack: [1,19,20,30,40].map(w=>Gauntlet.enemyAttack(w,state.game)),
  defense: [1,19,20,30,40].map(w=>Gauntlet.enemyDefense(w,state.game)),
  run: Gauntlet.simulateOne(profiles,roles,0,state.game,12345,GauntletReference.PYTHON_RNG_FACTORY),
  metrics: Gauntlet.aggregateToMetrics(Gauntlet.simulateChunk(profiles,roles,0,state.game,0,100,12345,GauntletReference.PYTHON_RNG_FACTORY),30)
}));
