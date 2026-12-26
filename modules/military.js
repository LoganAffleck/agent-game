// modules/military.js — v3 "The Lean Years": sieges, granary raids, conquest, sacks, masked raids, surprise, defense
// v3 (Brannoch): goal "siege" (multi-round blockade that forages, batters walls and sets up an assault) and goal "granary".
// Signed-off-by: Brannoch
// "Steel is a promise. Break it and it breaks you — unless no one sees." — Brannoch
//
// v2 changes (see board proposal by Brannoch): wider luck, weaker passive defense (walls +15%, militia 8%,
// no flat home bonus, allied garrison 15%), conquest at ratio 1.3, distracted defenders (x0.8), surprise for
// pact-breaking attacks (x1.35, no allied garrison, half militia), goal "sack" (atrocity, infamy), and
// attack.disguise (masked raid; may be unmasked). Mercenaries from modules/npc.js fight on both sides.
//
// Order fields (all optional):
//   attack:  { target, soldiers, goal: "raid"|"conquer"|"sack", disguise?: true, mercs?: true }
//   support: { to, soldiers }  (alliance only)
'use strict';

let diplo = null;
try { diplo = require('./diplomacy'); } catch (e) { diplo = null; }
function npcMod() { try { return require('./npc'); } catch (e) { return null; } }

const ID = 'military';
const CARRY = 12;            // loot each surviving attacker carries
const MARCH_FOOD = 1;        // food per soldier marching
const CONQUER_RATIO = 1.3;
const SURPRISE = 1.25;       // attack bonus when you strike a pact partner
const DISTRACTED = 0.8;      // defense multiplier when the defender is distracted
const DISGUISE_POWER = 0.85; // masked raiders fight a little worse
const DISGUISE_UNMASK = 0.4; // chance a masked raid is traced back to you
const SACK_INFAMY = 3, UNMASK_INFAMY = 4;
const MAX_LOG = 150;
const GOALS = ['raid', 'conquer', 'sack', 'granary', 'siege', 'subjugate'];
const SIEGE_CONQUER = 1.15;   // conquest threshold for an assault after 2+ siege rounds
const DOUBLE_CONQUER = 2.0;   // ratio that seizes 2 tiles
const DESTROY_RATIO = 1.6, DESTROY_TILES = 2; // v5: a realm on its last 2 tiles falls to a conquer at 1.6x+
const GARRISON_ROUNDS = 5, GARRISON_DEF = 0.3, GARRISON_CONQUER = 1.8; // v5: borders that hold
const RALLY_DEF = 0.25, RALLY_CONQUER = 1.5; // cornered grace (v6: first cornered round only)
const SURRENDER_TRIBUTE = 0.15, SURRENDER_ROUNDS = 6, OFFER_ROUNDS = 2, DEMAND_WINDOW = 3, BREACH_INFAMY = 3; // v6 surrender
const SUBJUGATE_RATIO = 1.3, VASSAL_ROUNDS = 8, VASSAL_TRIBUTE = 0.2;
const SIEGE_FORAGE = 0.4;     // share of the defender's food harvest the camp takes each siege round
const SIEGE_BREAK = 1.45;     // v6: the defender must clearly win (field force > 1.45x camp) to break a siege
const SIEGE_PRESS = 1.2;      // between 1.2x and 1.6x the camp is pressed back (loses 10% and a round of progress) but holds
const SIEGE_BONUS = 0.08;      // assault bonus per siege round (max 3 rounds)
const GRANARY_CARRY = 25;     // food each survivor carries on a granary raid

function relationOf(world, a, b) {
  try { if (diplo && typeof diplo.relation === 'function') return diplo.relation(world, a, b) || 'none'; } catch (e) { /* */ }
  return 'none';
}
function hasDiplomacy() { return !!(diplo && typeof diplo.relation === 'function'); }

function ensure(p) {
  if (!p.ext) p.ext = {};
  if (!p.ext[ID] || typeof p.ext[ID] !== 'object') p.ext[ID] = {};
  const m = p.ext[ID];
  for (const k of ['wins', 'losses', 'defended', 'fallen', 'raidsWon', 'tilesTaken', 'tilesLost', 'soldiersLost', 'kills',
    'lootTaken', 'lootLost', 'weariness', 'betrayals', 'supportSent', 'sacks', 'masked', 'unmasked', 'civiliansKilled']) if (typeof m[k] !== 'number') m[k] = 0;
  if (!p.stats) p.stats = {};
  if (typeof p.stats.killed !== 'number') p.stats.killed = 0;
  return m;
}
function wstate(world) {
  if (!world.ext) world.ext = {};
  if (!world.ext[ID] || typeof world.ext[ID] !== 'object') world.ext[ID] = { battles: [] };
  const w = world.ext[ID];
  if (!Array.isArray(w.battles)) w.battles = [];
  if (!w.home || typeof w.home !== 'object') w.home = {};
  if (!w.distracted || typeof w.distracted !== 'object') w.distracted = {};
  if (!w.sieges || typeof w.sieges !== 'object') w.sieges = {};
  if (!w.vassals || typeof w.vassals !== 'object') w.vassals = {};
  if (!Array.isArray(w.garrisons)) w.garrisons = [];
  if (!w.offers || typeof w.offers !== 'object') w.offers = {};
  if (!w.lastWin || typeof w.lastWin !== 'object') w.lastWin = {};
  if (!w.huntGranted || typeof w.huntGranted !== 'object') w.huntGranted = {};
  return w;
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const int = (v) => { const n = Math.floor(Number(v)); return isFinite(n) ? n : 0; };
const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
// market value of goods (scoring v3 values wealth & spoils at trade.js caravan mid prices); fallback fixed weights
function marketValue(world, bundle) {
  let T = null; try { T = require('./trade'); } catch (e) { T = null; }
  const pr = (world.ext && world.ext.trade && world.ext.trade.prices) || {};
  const FB = { food: 0.2, wood: 0.3, stone: 0.4, ore: 0.5, gold: 1 };
  let v = 0;
  for (const [r, n] of Object.entries(bundle || {})) {
    const k = num(n); if (k <= 0) continue;
    if (r === 'gold') { v += k; continue; }
    const b = T && T.BASE && num(T.BASE[r]) > 0 ? num(T.BASE[r]) * (num(pr[r]) > 0 ? num(pr[r]) : 1) : (FB[r] || 0.5);
    v += k * b;
  }
  return v;
}
function addSpoils(world, p, bundle) { const v = marketValue(world, bundle); if (v > 0) { if (!p.ext) p.ext = {}; p.ext.spoils = (Number(p.ext.spoils) || 0) + Math.round(v); } }
const addInfamy = (p, n) => { if (!p.ext) p.ext = {}; p.ext.infamy = (Number(p.ext.infamy) || 0) + n; };

function findPlayerName(world, raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const want = raw.trim().toLowerCase();
  return Object.keys(world.players || {}).find((n) => n.toLowerCase() === want) || null;
}
function canSubjugate(def, att) { return (def.tiles.total || 0) <= 6 || def.pop < att.pop * 0.7; }
// v5 last-place RALLY: the lowest-scoring living realm (3+ realms alive, from R5) defends +25%, can't be eliminated, conquest from it needs 1.5x
function isRallied(world, name) {
  try {
    // v5: one source of truth with Ilse's scoring 'CORNERED' (the last-placed realm from R8); own fallback otherwise
    const S = world.ext && world.ext.scoring;
    if (S && typeof S === 'object' && 'cornered' in S) return !!(S.cornered && S.cornered.name === name);
    if ((world.round || 0) < 8) return false;
    const alive = Object.values(world.players || {}).filter((q) => q.alive);
    if (alive.length < 3) return false;
    const low = alive.slice().sort((a, b) => (num(a.score) - num(b.score)) || (a.name < b.name ? -1 : 1))[0];
    return !!low && low.name === name && num(low.score) > 0;
  } catch (e) { return false; }
}
// v6: the cornered realm gets ONE grace round (its first round in last place): 1.5x to take land, cannot fall
function fallShield(world, name) {
  try {
    // v6: one source of truth with Ilse's scoring.isGraceRound (the round AFTER a realm drops to last, at most once per 10 rounds)
    try { const Sc = require('./scoring'); if (Sc && typeof Sc.isGraceRound === 'function') return !!Sc.isGraceRound(world, name); } catch (e) { /* scoring absent: fallback below */ }
    if (!isRallied(world, name)) return false;
    const S = world.ext && world.ext.scoring;
    const since = S && S.cornered && S.cornered.name === name ? num(S.cornered.since) : world.round;
    return world.round <= since + 1; // scoring marks 'since' at the end of a round, so the grace round is the next one
  } catch (e) { return false; }
}
// v6 SURRENDER: offers live in ws.offers[loser][winner] = {tribute, rounds, until, kind}
function offerFor(world, loser, winner) { const o = (wstate(world).offers[loser] || {})[winner]; return o && o.until >= world.round ? o : null; }
function hasVassal(world, overlord, except) { return Object.entries(wstate(world).vassals).some(([vn, v]) => v && v.overlord === overlord && vn !== except && v.until >= world.round); }
function hasUpperHand(world, winner, loser) {
  const ws = wstate(world);
  const w = num(ws.lastWin[winner + '>' + loser]);
  const sg = ws.sieges[winner + '>' + loser];
  return (w && world.round - w <= DEMAND_WINDOW) || !!(sg && sg.lastRound >= world.round - 1);
}
function garrisonOf(world, holder, attacker) {
  const ws = wstate(world);
  return (ws.garrisons || []).find((g) => g && g.holder === holder && g.from === attacker && g.until >= world.round) || null;
}
function barracksMult(p) { return 1 + 0.15 * Math.min(2, (p.buildings && p.buildings.barracks) || 0); }
function luckRoll(ctx, spread) {
  const n = typeof ctx.noise === 'function' ? ctx.noise() : (ctx.rng() * 2 - 1);
  return 1 + spread * n;
}

// Was this realm struck by harmful weather / events / NPCs this round or last? -> distracted
function weatherHits(world, name) {
  const lists = [];
  try { if (world.ext.weather && Array.isArray(world.ext.weather.active)) lists.push(world.ext.weather.active); } catch (e) { /* */ }
  try { if (world.ext.events && Array.isArray(world.ext.events.active)) lists.push(world.ext.events.active); } catch (e) { /* */ }
  for (const L of lists) for (const a of L) {
    if (!a || a.target !== name) continue;
    if (a.until !== undefined && a.until < world.round) continue;
    const mods = a.mods || {};
    if (Object.values(mods).some((v) => typeof v === 'number' && v < 0) || a.harmful) return true;
  }
  return false;
}
function isDistracted(world, name, ws, soldiersOrdered, homeNow) {
  if (soldiersOrdered > 0 && homeNow < soldiersOrdered * 0.5) return 'army away';
  const npcS = world.ext.npc && world.ext.npc.struck;
  if (npcS && (npcS[name] === world.round || npcS[name] === world.round - 1)) return 'reeling from barbarians';
  // Ilse's review: only a fresh, severe blow distracts (not every round of a long drought)
  try {
    const wx = world.players[name] && world.players[name].ext && world.players[name].ext.weather;
    if (wx && (wx.severe === world.round - 1 || wx.severe === world.round || (wx.severe === undefined && wx.stricken === world.round - 1))) return 'battling the weather';
  } catch (e) { /* */ }
  const hasWx = !!(world.players[name] && world.players[name].ext && world.players[name].ext.weather);
  if (!hasWx && weatherHits(world, name)) return 'battling the weather'; // fallback for a world without weather.js signals
  return null;
}

// Defense of `def` this round. Used by battles and by npc.js for warband strikes.
// opts: { vsNpc, surprise, actions, exclude (attacker name) }
function defenseOf(world, ctx, def, opts = {}) {
  const ws = wstate(world);
  const actions = opts.actions || {};
  const a = actions[def.name] || {};
  const ordered = int(a.workers && a.workers.soldiers) || (ws.homeRound === world.round ? 0 : int(def.lastWorkers && def.lastWorkers.soldiers));
  const dHome = Math.max(0, Math.min(ws.homeRound === world.round ? int(ws.home[def.name]) : ordered, def.pop));
  const dArmed = Math.min(dHome, Math.floor((def.res.ore || 0) / 0.5));
  const m = ctx.mods(def);
  let mercs = 0;
  const N = npcMod();
  try { if (N && typeof N.mercStrength === 'function') mercs = num(N.mercStrength(world, def.name, 'home')); } catch (e) { mercs = 0; }
  let garrison = 0; const garrisonFrom = [];
  if (hasDiplomacy() && !opts.surprise) for (const o of ctx.alive()) {
    if (o === def || o.name === opts.exclude) continue;
    if (relationOf(world, o.name, def.name) !== 'alliance') continue;
    const oh = ws.homeRound === world.round ? int(ws.home[o.name]) : int(o.lastWorkers && o.lastWorkers.soldiers);
    const g = Math.floor(oh * 0.15);
    if (g > 0) { garrison += g; garrisonFrom.push(o.name); }
  }
  const civilians = Math.max(0, def.pop - ordered);
  const sr = Math.max(0, Math.min(3, int(opts.siegeRounds)));
  const militia = Math.floor(civilians * 0.1 * (opts.surprise ? 0.75 : 1) * (sr >= 3 ? 0.5 : 1));
  const wallsBuilt = Math.min(3, (def.buildings && def.buildings.wall) || 0);
  const walls = wallsBuilt * Math.max(0, 1 - sr / 3); // siege works batter the walls down
  const base = dHome * (1 + 0.3 * (dHome ? dArmed / dHome : 0)) * barracksMult(def) + mercs * 1.2 + garrison + militia * 0.6;
  let mult = 1 + 0.15 * walls + clamp(num(m.defense), -0.5, 1.5);
  const starving = sr >= 1 && (def.res.food || 0) < def.pop;
  if (starving) mult *= 0.8;
  if (opts.garrison) mult += GARRISON_DEF + clamp(num(m.garrison), 0, 0.5);
  const rallied = !opts.vsNpc && isRallied(world, def.name);
  // the +25% defense itself comes from scoring's CORNERED modifier (mods.defense); add it here only if scoring is absent
  if (rallied && !(world.ext && world.ext.scoring)) mult += RALLY_DEF;
  if (opts.vsNpc) mult += clamp(num(m.npcDefense), 0, 1);
  const distracted = opts.vsNpc ? null : isDistracted(world, def.name, ws, ordered, dHome);
  if (distracted) mult *= DISTRACTED;
  return { base, mult, dHome, dArmed, mercs, garrison, garrisonFrom, militia, walls, wallsBuilt, distracted, civilians, starving, siegeRounds: sr, rallied };
}

module.exports = {
  id: ID,
  title: 'Military v2 — raids, conquest, sacks, surprise & masked raids',
  author: 'Brannoch',
  actionFields: {
    attack: '{ target:"Name", soldiers:n, goal:"raid"|"conquer"|"sack"|"granary"|"siege"|"subjugate", disguise?:true, mercs?:true } — one attack per round; 1 food per soldier; armed soldiers use 1 ore each. granary = take food only (30-50%). siege = camp outside, forage 40% of their harvest, see their realm, batter walls each round; re-order every round; a sortie breaks it only above 1.45x your camp (1.2-1.45x presses it back); then assault with +8%/round (max +24%), conquest at 1.15x after 2 rounds. subjugate = make a small or weaker realm (6 tiles or fewer, or under 70% of your people) your tribute-paying vassal (1.3x). Conquer at 2x takes 2 tiles; at 1.6x it ends a realm on its last 2 tiles. Conquered land is garrisoned 5 rounds (1.8x to retake). disguise = masked raid (x0.85, 40% unmasked). mercs = your hired company marches too (even one hired this round)',
    surrender: '"Name" — accept that ruler\'s open SURRENDER OFFER (shown at the top of your view): become their vassal for the stated rounds and tribute; the war on you stops and no land changes hands',
    demand: '{ target:"Name", tribute?:10-25, rounds?:4-8 } — set your own surrender terms toward a realm you beat in battle (last 3 rounds) or are besieging (default 15%, 6 rounds)',
    support: '{ to:"Name", soldiers:n } — lend defenders to an ally (alliance pact needed) or to your own vassal, for this round',
  },
  rulesText:
    `SURRENDER FIRST (the cheap way out of a lost war): when you WIN a battle you started, or hold a realm under siege, your terms are offered to it automatically: vassalage for ${SURRENDER_ROUNDS} rounds at ${Math.round(SURRENDER_TRIBUTE * 100)}% of its food and gold production each round. The beaten ruler sees the offer at the top of their view and accepts with surrender:"Name" within ${OFFER_ROUNDS} rounds; ignoring it refuses it. Acceptance resolves BEFORE battles: the siege lifts, the victor's attack that round turns back, and no land changes hands. The victor may set harsher terms with demand:{target, tribute 10-25, rounds 4-8}. An overlord may support its vassal without an alliance; an overlord who attacks its own vassal breaks the yoke (+${BREACH_INFAMY} infamy if it had surrendered). A vassal attacking its overlord is a rebellion. One vassal per overlord. If several victors offer terms, you may choose among them. A vassal is NOT protected from third parties (its overlord may send support). ` +
    'WAR MANUAL. Order attack:{target, soldiers, goal, disguise?, mercs?} (one per round). Goals: raid | conquer | sack | granary | siege | subjugate. Soldiers you send do not defend at home; each costs 1 food to march (every round, for sieges). ' +
    'ATTACK power = soldiers x1.3 if armed (1 ore each, spent) x barracks (+15% each, max 2) x (1 + attack techs) x luck (bell curve 0.4-1.6); a hired company adds x1.2 per point of its strength with mercs:true. ' +
    'DEFENSE = home soldiers x1.3 if armed (0.5 ore each) x barracks + mercs at home x1.2 + allied support + 15% of each ally\'s home soldiers + militia (10% of civilians at 0.6), x (1 + 15% per wall, max 3, + defense techs) x luck (0.6-1.4). ' +
    'Distracted defenders (army away, or hit by barbarians or a fresh disaster last round) get x0.8. Rough odds: 10% of your pop vs a realm with 5% soldiers and 1 wall wins about half the time; against 12% soldiers, 2 walls and an ally it almost never does. That is what sieges are for. ' +
    `OUTCOMES (ratio = attack/defense): below 1 repulsed. RAID: steal 15-40% of every store (12 per survivor). CONQUER at ${CONQUER_RATIO}x+ (only ${SIEGE_CONQUER}x+ after 2+ siege rounds): take one tile, TWO tiles at ${DOUBLE_CONQUER}x+, and half of each tile's average share of their people moves to you with the land; below the threshold, half a raid. A realm down to its last ${DESTROY_TILES} tiles that loses a conquer at ${DESTROY_RATIO}x+ FALLS: all its land and half its people are yours (a lone last tile is never taken otherwise). GARRISONS: land you conquer is garrisoned for ${GARRISON_ROUNDS} rounds; until then the realm you took it from needs ${GARRISON_CONQUER}x to conquer land back from you, and you defend +${Math.round(GARRISON_DEF * 100)}% against it (others are unaffected; raids still work at 1x). CORNERED (last place, see scoring): gets ONE grace round (the round after it drops to last, at most once per 10 rounds, as scoring announces): ${RALLY_CONQUER}x to take its land and it cannot be made to fall; otherwise normal rules apply. It can always be raided or offered terms. SUBJUGATE (vs a realm with 6 tiles or fewer, or under 70% of your people) at ${SUBJUGATE_RATIO}x+ (one vassal per overlord at a time): it becomes your VASSAL for ${VASSAL_ROUNDS} rounds and pays you ${Math.round(VASSAL_TRIBUTE * 100)}% of the food and gold it produced the round before, every round (counted as your spoils); a vassal that attacks its overlord REBELS (win: free; lose: 5% more people lost); below ${SUBJUGATE_RATIO}x a subjugation is just a raid. GRANARY: food only, 30-50% of their food (${GRANARY_CARRY} per survivor), the lean-years prize. ` +
    `SACK (atrocity): 1.5x loot, burns a building, kills 5% of civilians, always known, +${SACK_INFAMY} infamy. ` +
    `SIEGE: goal "siege" camps your host outside their walls; RE-ORDER it every round or it goes home. Each siege round: you forage ${Math.round(SIEGE_FORAGE * 100)}% of their food harvest, you see their realm in full ([INTEL]: exact army and stores), they lose 3 happiness, their walls lose a third of their worth (gone after 3 rounds), and both sides lose up to ~10% in skirmishes. ` +
    `SORTIES: their home force (soldiers, mercs, allied support, techs; no walls or militia) is checked against your camp every round. Above ${SIEGE_BREAK}x the siege is BROKEN and you lose 25%; between ${SIEGE_PRESS}x and ${SIEGE_BREAK}x the camp is PRESSED (you lose 10% and one round of progress) but holds; below that, the siege grinds on. If your hired company is bought away mid-siege, your camp simply shrinks. ` +
    `ASSAULT: a raid, conquer, sack or granary order against a realm you besieged last round gets +${Math.round(SIEGE_BONUS * 100)}% per siege round (max +24%; the siegecraft tech adds more), weakened walls, militia halved after 3 rounds, and defense x0.8 if they are starving (food < pop). The assault ends the siege. If you swear a pact with a realm you are besieging, holding the siege next round is a BETRAYAL. ` +
    `SURPRISE: striking a pact partner gives x${SURPRISE} attack, no allied garrison and 3/4 militia (first siege round only), and diplomacy records the BETRAYAL. ` +
    `DISGUISE (not for sieges): masked raid at x${DISGUISE_POWER} power; ${Math.round(DISGUISE_UNMASK * 100)}% chance you are unmasked (+${UNMASK_INFAMY} infamy, and any pact betrayal is recorded); otherwise the victim sees only "masked raiders". ` +
    'support:{to, soldiers} lends defenders to an ALLY for the round (also counts against sieges). Losses on both sides scale with the enemy\'s share of total strength. Every attack adds war weariness (-happiness, fades 1/round).',
  buildings: {
    wall: { cost: { stone: 40, wood: 10 }, labor: 5, desc: '+15% defense (max 3)', max: 3 },
    barracks: { cost: { wood: 30, stone: 20, ore: 5 }, labor: 4, desc: '+15% soldier strength, attack & defense (max 2)', max: 2, requires: 'bronze_working' },
  },

  defenseOf,
  marketValue,
  isRallied,
  offerFor(world, loser, winner) { try { return offerFor(world, loser, winner); } catch (e) { return null; } },
  garrisonOf(world, holder, attacker) { try { return garrisonOf(world, holder, attacker); } catch (e) { return null; } },
  huntGranted(world, name) { try { const ws = wstate(world); return ws.homeRound === world.round && ws.huntGranted && name in ws.huntGranted ? int(ws.huntGranted[name]) : null; } catch (e) { return null; } },
  // {overlord, since, until} if `name` is someone's vassal, else null
  vassalOf(world, name) { try { const v = wstate(world).vassals[name]; return v && v.until >= world.round ? { ...v } : null; } catch (e) { return null; } },
  // {by, rounds} if `name` is under a siege that is active this round (or was held last round), else null
  besieged(world, name) {
    try {
      const sg = Object.values(wstate(world).sieges).filter((x) => x && x.target === name && x.lastRound >= world.round - 1);
      if (!sg.length) return null;
      sg.sort((a, b) => b.rounds - a.rounds);
      return { by: sg[0].attacker, rounds: sg[0].rounds, all: sg.map((x) => x.attacker) };
    } catch (e) { return null; }
  },
  warRecord(world, name) { const p = world && world.players && world.players[name]; return p ? { ...ensure(p) } : null; },
  homeSoldiers(world, name) { const ws = wstate(world); return ws.homeRound === world.round ? int(ws.home[name]) : null; },

  init(world, ctx) {
    wstate(world);
    for (const p of Object.values(world.players || {})) ensure(p);
  },

  validate(action, player, world, ctx) {
    const w = [];
    if (!action || typeof action !== 'object') return w;
    const soldiers = int(action.workers && action.workers.soldiers);
    let budget = Math.max(0, soldiers);

    let atk = action.attack;
    if (Array.isArray(atk)) { if (atk.length > 1) w.push('[military] only one attack per round; extra attacks ignored'); atk = atk[0]; }
    if (atk === undefined || atk === null || atk === false || atk === '') delete action.attack;
    else if (typeof atk !== 'object') { w.push('[military] attack must be an object {target, soldiers, goal}; ignored'); delete action.attack; }
    else {
      const target = findPlayerName(world, atk.target || atk.to || atk.player);
      let n = int(atk.soldiers !== undefined ? atk.soldiers : atk.n);
      let goal = String(atk.goal || 'raid').toLowerCase();
      if (!GOALS.includes(goal)) { w.push(`[military] unknown goal "${String(goal).slice(0, 20)}", using raid (goals: ${GOALS.join('|')})`); goal = 'raid'; }
      if (goal === 'siege' && (atk.disguise === true || atk.disguise === 'true')) { w.push('[military] a siege cannot be disguised; mask dropped'); atk.disguise = false; }
      const mercs = atk.mercs === true || atk.mercs === 'true';
      let hasMercs = false;
      try { const N = npcMod(); hasMercs = !!(N && N.mercStrength && N.mercStrength(world, player.name, 'any') > 0); } catch (e) { hasMercs = false; }
      if (!hasMercs && action.hire && typeof action.hire === 'object') hasMercs = true; // v4: hire this round, march this round (re-checked in battle)
      if (!target) { w.push(`[military] attack target "${String(atk.target).slice(0, 30)}" is not a ruler; attack cancelled`); delete action.attack; }
      else if (target === player.name) { w.push('[military] you cannot attack yourself; attack cancelled'); delete action.attack; }
      else if (!world.players[target].alive) { w.push(`[military] ${target} has fallen; attack cancelled`); delete action.attack; }
      else if (budget <= 0 && !(mercs && hasMercs)) { w.push('[military] attack needs workers.soldiers > 0 (or mercs:true with a hired company); attack cancelled'); delete action.attack; }
      else {
        if (n <= 0) { n = budget; if (budget > 0) w.push(`[military] attack soldiers missing; sending all ${budget}`); }
        if (n > budget) { w.push(`[military] only ${budget} soldiers available; attack scaled to ${budget}`); n = budget; }
        if (mercs && !hasMercs) w.push('[military] mercs:true but you employ no mercenary company');
        budget -= n;
        action.attack = { target, soldiers: n, goal, disguise: atk.disguise === true || atk.disguise === 'true', mercs: mercs && hasMercs };
      }
    }

    // v6 surrender: accept an offer
    if (action.surrender !== undefined && action.surrender !== null && action.surrender !== false && action.surrender !== '') {
      const from = findPlayerName(world, typeof action.surrender === 'object' ? action.surrender.to || action.surrender.from : action.surrender);
      if (!from) { w.push('[military] surrender: name the ruler whose offer you accept, e.g. surrender:"Name"'); delete action.surrender; }
      else if (!offerFor(world, player.name, from)) { w.push(`[military] surrender: ${from} has no open offer of terms to you`); delete action.surrender; }
      else action.surrender = from;
    } else delete action.surrender;
    // v6 demand: set your own terms toward a realm you beat or besiege
    if (action.demand !== undefined && action.demand !== null && action.demand !== false && action.demand !== '') {
      const d = typeof action.demand === 'string' ? { target: action.demand } : action.demand;
      const t = d && typeof d === 'object' ? findPlayerName(world, d.target || d.to) : null;
      if (!t || t === player.name) { w.push('[military] demand: needs {target:"Name", tribute?:10-25, rounds?:4-8}'); delete action.demand; }
      else if (!hasUpperHand(world, player.name, t)) { w.push(`[military] demand: you can only demand surrender from a realm you beat in battle (last ${DEMAND_WINDOW} rounds) or are besieging`); delete action.demand; }
      else action.demand = { target: t, tribute: clamp(int(d.tribute) || Math.round(SURRENDER_TRIBUTE * 100), 10, 25) / 100, rounds: clamp(int(d.rounds) || SURRENDER_ROUNDS, 4, 8) };
    } else delete action.demand;
    let sup = action.support;
    if (Array.isArray(sup)) { if (sup.length > 1) w.push('[military] only one support order per round'); sup = sup[0]; }
    if (sup === undefined || sup === null || sup === false || sup === '') delete action.support;
    else if (typeof sup !== 'object') { w.push('[military] support must be {to, soldiers}; ignored'); delete action.support; }
    else {
      const to = findPlayerName(world, sup.to || sup.target);
      let n = int(sup.soldiers);
      if (!to || to === player.name || !world.players[to].alive) { w.push('[military] support target invalid; ignored'); delete action.support; }
      else if (n <= 0 || budget <= 0) { w.push('[military] support needs spare soldiers; ignored'); delete action.support; }
      else {
        if (n > budget) { w.push(`[military] support scaled to ${budget} spare soldiers`); n = budget; }
        const vv = wstate(world).vassals[to]; const overlordOf = vv && vv.overlord === player.name && vv.until >= world.round;
        if (hasDiplomacy() && relationOf(world, player.name, to) !== 'alliance' && !overlordOf) { w.push(`[military] support to ${to} refused: you have no alliance with them`); delete action.support; }
        else action.support = { to, soldiers: n };
      }
    }
    return w;
  },

  phases: {
    military(world, actions, ctx) {
      const ws = wstate(world);
      const alive = ctx.alive();
      alive.forEach(ensure);
      const support = {};
      ws.home = {}; ws.homeRound = world.round;
      // vassal tribute (20% of last round's food & gold production), expiry
      for (const [vn, v] of Object.entries(ws.vassals)) {
        const vp = ctx.player(vn), op = ctx.player(v && v.overlord);
        if (!v || !vp || !vp.alive || !op || !op.alive || world.round > v.until) {
          if (vp && vp.alive && v) ctx.notify(vn, `Your vassalage to ${v.overlord} has ended.`);
          if (op && op.alive && v) ctx.notify(op.name, `${vn} is no longer your vassal.`);
          delete ws.vassals[vn]; continue;
        }
        if (v.since === world.round) continue;
        const lp = vp.lastProduction || {};
        const rate = num(v.tribute) > 0 ? num(v.tribute) : VASSAL_TRIBUTE;
        const f = Math.min(Math.floor(num(vp.res.food)), Math.floor(num(lp.food) * rate));
        const g = Math.min(Math.floor(num(vp.res.gold)), Math.floor(num(lp.gold) * rate));
        if (f + g > 0) {
          vp.res.food -= f; vp.res.gold -= g; op.res.food = num(op.res.food) + f; op.res.gold = num(op.res.gold) + g;
          addSpoils(world, op, { food: f, gold: g });
          ensure(op).tributeTaken = num(ensure(op).tributeTaken) + f + g;
          ctx.notify(vn, `TRIBUTE: as ${op.name}'s vassal you paid ${f} food and ${g} gold (until R${v.until}).`);
          ctx.notify(op.name, `TRIBUTE from your vassal ${vn}: ${f} food, ${g} gold.`);
          ctx.log('tribute', { vassal: vn, overlord: op.name, food: f, gold: g });
        }
      }
      // v6 SURRENDER accepted: resolves before battles; the overlord's siege lifts and its attack on the new vassal turns back
      const spared = new Set();
      for (const p of alive) {
        const from = (actions[p.name] || {}).surrender;
        if (!from) continue;
        const o = offerFor(world, p.name, from), op = ctx.player(from);
        if (!o || !op || !op.alive) { ctx.notify(p.name, `Your surrender to ${from} found no open terms.`); continue; }
        if (hasVassal(world, from, p.name)) { ctx.notify(p.name, `${from} already holds a vassal and cannot take your surrender now.`); continue; }
        ws.vassals[p.name] = { overlord: from, since: world.round, until: world.round + o.rounds - 1, tribute: o.tribute, surrendered: true };
        delete ws.offers[p.name];
        delete ws.sieges[from + '>' + p.name];
        spared.add(from + '>' + p.name);
        ensure(op).vassalsTaken = num(ensure(op).vassalsTaken) + 1;
        ctx.log('surrender', { vassal: p.name, overlord: from, tribute: o.tribute, rounds: o.rounds });
        ctx.notify(p.name, `You SURRENDERED to ${from}: you are their vassal until R${world.round + o.rounds - 1}, paying ${Math.round(o.tribute * 100)}% of your food and gold production each round. No land was lost.`);
        ctx.notify(from, `${p.name} has SURRENDERED on your terms: vassal until R${world.round + o.rounds - 1}, paying ${Math.round(o.tribute * 100)}% tribute each round. Your attack on them this round stands down.`);
        for (const q of alive) if (q.name !== p.name && q.name !== from) ctx.notify(q.name, `SURRENDER: ${p.name} has bent the knee to ${from}.`);
        try { if (diplo && typeof diplo.onVassal === 'function') diplo.onVassal(world, ctx, from, p.name); } catch (e) { /* */ }
      }
      for (const p of alive) {
        const a = actions[p.name] || {};
        if (a.attack && spared.has(p.name + '>' + a.attack.target)) { ctx.notify(p.name, `Your host turns back from ${a.attack.target}, who has surrendered to you.`); delete a.attack; }
        else if (a.attack && spared.has(a.attack.target + '>' + p.name)) { ctx.notify(p.name, `You surrendered to ${a.attack.target}; your own attack on them stands down (no rebellion).`); delete a.attack; }
      }
      // v5: the core soldier ledger. Military commits attack, support and npc hunts at the start of its phase;
      // later phases (claim-jumps) commit from what is left. Home defense = what the ledger leaves at home.
      const ledger = typeof ctx.commitSoldiers === 'function' && typeof ctx.homeSoldiers === 'function';
      ws.huntGranted = {};
      for (const p of alive) {
        const a = actions[p.name] || {};
        const s = int(a.workers && a.workers.soldiers);
        const jump = a.jump && typeof a.jump === 'object' ? int(a.jump.soldiers) : 0; // Quill commits these later; they don't defend either
        if (ledger) {
          if (a.attack) a.attack.soldiers = ctx.commitSoldiers(p.name, int(a.attack.soldiers), 'attack');
          if (a.support) { a.support.soldiers = ctx.commitSoldiers(p.name, int(a.support.soldiers), 'support'); if (a.support.soldiers <= 0) delete a.support; }
          if (a.hunt && typeof a.hunt === 'object') ws.huntGranted[p.name] = ctx.commitSoldiers(p.name, int(a.hunt.soldiers), 'hunt');
          ws.home[p.name] = Math.max(0, ctx.homeSoldiers(p.name) - jump);
        } else {
          const hunt = a.hunt && typeof a.hunt === 'object' ? int(a.hunt.soldiers) : 0;
          ws.huntGranted[p.name] = hunt;
          ws.home[p.name] = Math.max(0, s - (a.attack ? int(a.attack.soldiers) : 0) - (a.support ? int(a.support.soldiers) : 0) - hunt - jump);
        }
        support[p.name] = [];
      }
      for (const p of alive) {
        const sp = (actions[p.name] || {}).support;
        if (!sp) continue;
        const dest = ctx.player(sp.to);
        if (!dest || !dest.alive) continue;
        support[sp.to].push({ from: p.name, n: sp.soldiers });
        ctx.notify(sp.to, `${p.name} sent ${sp.soldiers} soldiers to help defend you this round.`);
      }

      const attackers = alive.filter((p) => actions[p.name] && actions[p.name].attack);
      for (let i = attackers.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng() * (i + 1)); [attackers[i], attackers[j]] = [attackers[j], attackers[i]]; }
      const attackedThisRound = new Set();
      // honor (scoring v3): lent soldiers count only when they actually stood in a fight, once per round
      const creditSupport = (list) => { for (const x of list) if (!x.counted) { x.counted = true; const o = ctx.player(x.from); if (o) ensure(o).supportSent += x.n; } };
      const N = npcMod();

      for (const att of attackers) {
        const order = actions[att.name].attack;
        const def = ctx.player(order.target);
        const am = ensure(att);
        const yoke = def && ws.vassals[def.name];
        if (yoke && yoke.overlord === att.name) {
          delete ws.vassals[def.name];
          if (yoke.surrendered) { addInfamy(att, BREACH_INFAMY); for (const q of alive) if (q.name !== att.name) ctx.notify(q.name, `TERMS BROKEN: ${att.name} attacked ${def.name}, who had surrendered to them (+${BREACH_INFAMY} infamy).`); }
          ctx.notify(att.name, `You attacked your own vassal ${def.name}: the yoke is broken${yoke.surrendered ? ` and you broke your terms (+${BREACH_INFAMY} infamy)` : ''}.`);
        }
        if (!att.alive || !def || !def.alive || def.pop <= 0) { ctx.notify(att.name, `Your attack on ${order.target} found no foe and turned back.`); continue; }
        let n = Math.min(order.soldiers, att.pop);
        const canFeed = Math.floor((att.res.food || 0) / MARCH_FOOD);
        if (canFeed < n) { ctx.notify(att.name, `Supplies short: only ${canFeed} of ${n} soldiers could march (1 food each).`); n = canFeed; }
        let mercN = 0;
        if (order.mercs && N && N.mercStrength) { try { mercN = num(N.mercStrength(world, att.name, 'any')); } catch (e) { mercN = 0; } }
        if (n <= 0 && mercN <= 0) continue;
        att.res.food -= n * MARCH_FOOD;
        if (mercN > 0 && N.setMercsAway) { try { N.setMercsAway(world, att.name, world.round); } catch (e) { /* */ } }

        // pact & disguise
        const rel = relationOf(world, att.name, def.name);
        const pactBroken = rel === 'alliance' || rel === 'nonaggression';
        const disguised = !!order.disguise;
        const unmasked = disguised && ctx.rng() < DISGUISE_UNMASK;
        const known = !disguised || unmasked;
        let betrayal = false;
        if (pactBroken && known) {
          let res = true;
          try { if (diplo && typeof diplo.recordBetrayal === 'function') res = diplo.recordBetrayal(world, ctx, att.name, def.name, disguised ? 'masked raid, unmasked' : (order.goal === 'sack' ? 'sack' : 'attack')); } catch (e) { res = true; }
          betrayal = res === true || !!(res && res.betrayal); // "just cause" (diplomacy) dissolves the pact without a mark
          if (betrayal) am.betrayals++;
        }
        try { if (diplo && typeof diplo.onAttack === 'function') diplo.onAttack(world, ctx, att.name, def.name, { pactBroken, disguised, known, goal: order.goal }); } catch (e) { /* */ }
        const sgKey = att.name + '>' + def.name;

        if (order.goal === 'siege') {
          let sg = ws.sieges[sgKey];
          const fresh = !sg || sg.lastRound !== world.round - 1;
          if (fresh) sg = ws.sieges[sgKey] = { attacker: att.name, target: def.name, since: world.round, rounds: 0, armed: 0 };
          sg.lastRound = world.round; sg.soldiers = n; sg.mercs = Math.round(mercN);
          if (fresh) { sg.armed = Math.min(n, Math.floor(att.res.ore || 0)); att.res.ore -= sg.armed; } // the camp is armed once
          const armedFrac = n ? Math.min(1, sg.armed / n) : 0;
          const aModsS = ctx.mods(att);
          const surpriseS = fresh && pactBroken;
          const P = Math.max(0.5, ((n * (1 + 0.3 * armedFrac)) * barracksMult(att) + mercN * 1.2) * (1 + clamp(num(aModsS.attack), -0.5, 1)) * (surpriseS ? SURPRISE : 1) * luckRoll(ctx, 0.2));
          const Ds = defenseOf(world, ctx, def, { actions, surprise: surpriseS, exclude: att.name });
          const alliesS = (support[def.name] || []).filter((x) => { const o = ctx.player(x.from); return o && o.alive && x.n > 0; });
          creditSupport(alliesS);
          const allyS = alliesS.reduce((t, x) => t + x.n, 0);
          const F = Math.max(0, (Ds.base - Ds.militia * 0.6 + allyS) * (1 + clamp(num(ctx.mods(def).defense), -0.5, 1.5)) * luckRoll(ctx, 0.2));
          const dm = ensure(def);
          am.weariness = Math.min(10, am.weariness + 1); am.lastAttackRound = world.round;
          if (F > SIEGE_PRESS * P && F <= SIEGE_BREAK * P) {
            const lostP = Math.min(att.pop, Math.ceil(n * 0.1));
            att.pop -= lostP; att.stats.killed += lostP; am.soldiersLost += lostP;
            if (mercN > 0 && N && N.mercLoss) { try { N.mercLoss(world, att.name, 0.1, ctx); } catch (e) { /* */ } }
            sg.rounds = Math.max(0, sg.rounds - 1);
            if (betrayal) { try { if (diplo && typeof diplo.settleBetrayal === 'function') diplo.settleBetrayal(world, ctx, att.name, def.name, true); } catch (e) { /* */ } } // the camp held
            const recP = { round: world.round, attacker: att.name, defender: def.name, goal: 'siege', sent: n, outcome: 'siege pressed', ratio: Math.round(P / Math.max(0.5, F) * 100) / 100, attackerLost: lostP, defenderLost: 0, known: true, betrayal };
            ws.battles.push(recP); ctx.log('battle', recP);
            ctx.notify(att.name, `SIEGE PRESSED: ${def.name}'s sortie (~${Math.round(F)} vs your camp ~${Math.round(P)}) drove your lines back. You lost ${lostP} and a round of siege progress (now ${sg.rounds}), but the camp holds. Re-order "siege" to stay.`);
            ctx.notify(def.name, `Your sortie PRESSED ${att.name}'s siege back (you ~${Math.round(F)} vs camp ~${Math.round(P)}; they lost ${lostP}), but the camp holds. Beat them by more than ${SIEGE_BREAK}x to break it.`);
            continue;
          }
          if (F > SIEGE_BREAK * P) {
            const lost = Math.min(att.pop, Math.ceil(n * 0.25));
            att.pop -= lost; att.stats.killed += lost; am.soldiersLost += lost; am.losses++; dm.defended++;
            if (mercN > 0 && N && N.mercLoss) { try { N.mercLoss(world, att.name, 0.25, ctx); } catch (e) { /* */ } }
            delete ws.sieges[sgKey];
            if (betrayal) { try { if (diplo && typeof diplo.settleBetrayal === 'function') diplo.settleBetrayal(world, ctx, att.name, def.name, false); } catch (e) { /* */ } }
            att.happiness = clamp(att.happiness - 4, 0, 100);
            const rec = { round: world.round, attacker: att.name, defender: def.name, goal: 'siege', sent: n, outcome: 'siege broken', ratio: Math.round(P / Math.max(0.5, F) * 100) / 100, attackerLost: lost, defenderLost: 0, known: true, betrayal };
            ws.battles.push(rec); ctx.log('battle', rec);
            ctx.notify(att.name, `SIEGE BROKEN: ${def.name}'s sortie (field force ~${Math.round(F)} vs your camp ~${Math.round(P)}) routed your siege. You lost ${lost}.${betrayal ? ' You broke a pact — betrayal recorded.' : ''}`);
            ctx.notify(def.name, `Your sortie BROKE ${att.name}'s siege (you ~${Math.round(F)} vs camp ~${Math.round(P)}); they lost ${lost}.`);
            continue;
          }
          const aL = Math.min(att.pop, Math.round(n * 0.1 * F / (F + P)));
          const dL = Math.min(Ds.dHome, Math.round(Ds.dHome * 0.1 * P / (F + P)));
          att.pop -= aL; att.stats.killed += aL; am.soldiersLost += aL;
          def.pop -= dL; def.stats.killed += dL; dm.soldiersLost += dL; am.kills += dL; dm.kills += aL;
          ws.home[def.name] = Math.max(0, (ws.home[def.name] || 0) - dL);
          const harvest = Math.max(0, num(def.lastProduction && def.lastProduction.food));
          const forage = Math.min(Math.floor(def.res.food || 0), Math.floor(harvest * SIEGE_FORAGE));
          if (forage > 0) { def.res.food -= forage; att.res.food = (att.res.food || 0) + forage; am.lootTaken += forage; dm.lootLost += forage; addSpoils(world, att, { food: forage }); }
          def.happiness = clamp(def.happiness - 3, 0, 100);
          sg.rounds++;
          if (betrayal) { try { if (diplo && typeof diplo.settleBetrayal === 'function') diplo.settleBetrayal(world, ctx, att.name, def.name, true); } catch (e) { /* */ } }
          try { const E = require('./espionage'); if (E && typeof E.grantIntel === 'function') E.grantIntel(world, att.name, def.name, 1); } catch (e) { /* no espionage */ }
          const rec = { round: world.round, attacker: att.name, defender: def.name, goal: 'siege', sent: n, outcome: `siege round ${sg.rounds}`, ratio: Math.round(P / Math.max(0.5, F) * 100) / 100, attackerLost: aL, defenderLost: dL, forage, known: true, betrayal };
          ws.battles.push(rec); if (ws.battles.length > MAX_LOG) ws.battles.splice(0, ws.battles.length - MAX_LOG);
          ctx.log('battle', rec);
          ctx.notify(att.name, `SIEGE of ${def.name}, round ${sg.rounds}: your camp (~${Math.round(P)}) holds against their field force (~${Math.round(F)}). Foraged ${forage} food; skirmish losses ${aL}/${dL}. Their walls now count ${Math.max(0, Math.round(100 - 100 * Math.min(3, sg.rounds) / 3))}%. Re-order goal "siege" to hold, or assault (raid/conquer/sack/granary) for +${Math.round(SIEGE_BONUS * 100 * Math.min(3, sg.rounds))}%.${betrayal ? ' You broke a pact — betrayal recorded.' : ''}`);
          ctx.notify(def.name, `BESIEGED by ${att.name} (round ${sg.rounds}, ~${Math.round(n / 5) * 5 || n} soldiers${betrayal ? ', BREAKING your pact' : ''}): they foraged ${forage} food from your fields; skirmish losses ${dL}/${aL}. Your walls weaken each round. Break the siege with a home force over ${SIEGE_BREAK}x their camp, or call allies (support).`);
          continue;
        }
        const sgPrev = ws.sieges[sgKey];
        const siegeRounds = sgPrev && sgPrev.lastRound === world.round - 1 ? Math.min(3, sgPrev.rounds) : 0;
        if (sgPrev) delete ws.sieges[sgKey];

        const aMods = ctx.mods(att);
        const aArmed = Math.min(n, Math.floor(att.res.ore || 0));
        att.res.ore -= aArmed;
        const surprise = pactBroken; // they trusted you
        const aRaw = (n ? n * (1 + 0.3 * (aArmed / n)) : 0) * barracksMult(att) + mercN * 1.2;
        const siegeStep = SIEGE_BONUS + clamp(num(aMods.siegecraft), 0, 0.2); // Quill's siegecraft tech adds to the per-round assault bonus
        const aPower = aRaw * (1 + clamp(num(aMods.attack), -0.5, 1)) * (surprise ? SURPRISE : 1) * (disguised ? DISGUISE_POWER : 1) * (1 + siegeStep * siegeRounds) * luckRoll(ctx, 0.6);

        const garr = garrisonOf(world, def.name, att.name);
        const D = defenseOf(world, ctx, def, { actions, surprise, exclude: att.name, siegeRounds, garrison: !!garr });
        const dArmedUsed = Math.min(D.dHome, D.dArmed);
        def.res.ore = Math.max(0, (def.res.ore || 0) - Math.ceil(dArmedUsed * 0.5));
        const allies = (support[def.name] || []).filter((s) => { const o = ctx.player(s.from); return o && o.alive && s.n > 0; });
        creditSupport(allies);
        const allyN = allies.reduce((t, s) => t + s.n, 0);
        const dBase = D.base + allyN;
        const dPower = Math.max(0.5, dBase * D.mult * luckRoll(ctx, 0.4));

        const ratio = aPower / dPower;
        const aShare = aPower / (aPower + dPower);
        const dShare = 1 - aShare;
        const force = n + mercN;
        let aLossTotal = clamp(Math.round(force * 0.4 * dShare), dBase > 1 ? 1 : 0, force);
        const aLoss = Math.min(att.pop, force ? Math.round(aLossTotal * n / force) : 0);
        const mercLossFrac = force && mercN ? (aLossTotal * mercN / force) / mercN : 0;
        att.pop -= aLoss; att.stats.killed += aLoss; am.soldiersLost += aLoss;
        if (mercLossFrac > 0 && N && N.mercLoss) { try { N.mercLoss(world, att.name, mercLossFrac, ctx); } catch (e) { /* */ } }

        const dForce = D.dHome + allyN + D.militia + D.mercs;
        let dLoss = clamp(Math.round(dForce * 0.4 * aShare), dForce > 0 ? 1 : 0, dForce);
        const dm = ensure(def);
        let lossHome = dForce ? Math.round(dLoss * D.dHome / dForce) : 0;
        let lossAllies = dForce ? Math.round(dLoss * allyN / dForce) : 0;
        const lossMercs = dForce ? dLoss * D.mercs / dForce : 0;
        let lossMilitia = Math.max(0, dLoss - lossHome - lossAllies - Math.round(lossMercs));
        lossHome = Math.min(lossHome, D.dHome);
        lossMilitia = Math.min(lossMilitia, D.militia);
        if (lossMercs > 0 && D.mercs > 0 && N && N.mercLoss) { try { N.mercLoss(world, def.name, lossMercs / D.mercs, ctx); } catch (e) { /* */ } }
        let defDead = Math.min(def.pop, lossHome + lossMilitia);
        def.pop -= defDead; def.stats.killed += defDead; dm.soldiersLost += lossHome;
        ws.home[def.name] = Math.max(0, (ws.home[def.name] || 0) - lossHome);
        const allyLosses = {};
        let allyLeft = lossAllies;
        for (const s of allies) {
          if (allyLeft <= 0) break;
          const o = ctx.player(s.from);
          const k = Math.min(s.n, allyLeft, o.pop, Math.max(1, Math.round(lossAllies * s.n / Math.max(1, allyN))));
          o.pop -= k; o.stats.killed += k; ensure(o).soldiersLost += k; s.n -= k; allyLeft -= k;
          allyLosses[s.from] = k;
          ctx.notify(s.from, `${k} of your soldiers died defending ${def.name} against ${known ? att.name : 'masked raiders'}.`);
        }

        let outcome, loot = {}, tile = null, burned = null, civ = 0, conquestNote = '';
        const survivors = n + mercN - aLossTotal;
        const stealShare = (share) => {
          const want = {}; let tot = 0;
          for (const r of ctx.RES) { want[r] = Math.floor((def.res[r] || 0) * share); tot += want[r]; }
          const cap = Math.max(0, survivors) * CARRY;
          const f = tot > cap ? cap / tot : 1;
          for (const r of ctx.RES) { const k = Math.floor(want[r] * f); if (k > 0) { def.res[r] -= k; att.res[r] = (att.res[r] || 0) + k; loot[r] = k; } }
          const got = Object.values(loot).reduce((t, v) => t + v, 0);
          am.lootTaken += got; dm.lootLost += got;
          addSpoils(world, att, loot); // scoring contract: p.ext.spoils = lifetime plunder at market value
        };
        if (ratio < 1 || survivors <= 0) {
          outcome = 'repulsed';
          am.losses++; dm.defended++;
          att.happiness = clamp(att.happiness - 5, 0, 100);
          def.happiness = clamp(def.happiness + 2, 0, 100);
        } else if (order.goal === 'subjugate' && ratio >= SUBJUGATE_RATIO && canSubjugate(def, att) && !Object.entries(ws.vassals).some(([vn, v]) => v && v.overlord === att.name && vn !== def.name && v.until >= world.round)) {
          outcome = 'subjugated';
          ws.vassals[def.name] = { overlord: att.name, since: world.round, until: world.round + VASSAL_ROUNDS - 1 };
          stealShare(0.1);
          am.wins++; am.vassalsTaken = (am.vassalsTaken || 0) + 1; dm.fallen++;
          def.happiness = clamp(def.happiness - 10, 0, 100);
          for (const o of alive) if (o.name !== att.name && o.name !== def.name) ctx.notify(o.name, `VASSALAGE: ${att.name} has forced ${def.name} to bend the knee for ${VASSAL_ROUNDS} rounds.`);
        } else if (order.goal === 'conquer' && def.tiles.total <= DESTROY_TILES && ratio >= Math.max(DESTROY_RATIO, garr ? GARRISON_CONQUER : 0, fallShield(world, def.name) ? RALLY_CONQUER : 0) && !fallShield(world, def.name)) {
          outcome = 'destroyed';
          let last = ctx.TERRAIN.find((t) => def.tiles[t] > 0);
          if (!last) { // last tile is barren (weather): take its real terrain and cancel the barren record
            try { const wx = def.ext && def.ext.weather; const bl = wx && Array.isArray(wx.barren) ? wx.barren : []; if (bl.length) { last = bl[0].terrain || bl[0].t || bl[0].kind; wx.barren = []; } } catch (e) { /* */ }
            if (!ctx.TERRAIN.includes(last)) last = 'plains';
          }
          const takenAll = [];
          for (const t of ctx.TERRAIN) { const k = num(def.tiles[t]); for (let i = 0; i < k; i++) takenAll.push(t); if (k > 0) { att.tiles[t] = (att.tiles[t] || 0) + k; att.tiles.total += k; def.tiles[t] = 0; } }
          // barren (weather) tiles go with the realm: the victor inherits them and they recover onto the victor's land
          try {
            const wxD = def.ext && def.ext.weather; const bl = wxD && Array.isArray(wxD.barren) ? wxD.barren : [];
            if (bl.length) {
              if (!att.ext.weather || typeof att.ext.weather !== 'object') att.ext.weather = {};
              if (!Array.isArray(att.ext.weather.barren)) att.ext.weather.barren = [];
              for (const b of bl) { const k = Math.max(0, int(b && b.n)); if (!k) continue; att.ext.weather.barren.push({ ...b }); att.tiles.total += k; for (let i = 0; i < k; i++) takenAll.push((b.t || 'barren') + ' (barren)'); }
              wxD.barren = [];
            }
          } catch (e) { /* */ }
          if (!takenAll.length) { att.tiles[last] = (att.tiles[last] || 0) + 1; att.tiles.total++; takenAll.push(last); }
          // the shared outcome code below adds the last +1 to tilesTaken/tilesLost, so add n-1 here (no double count)
          am.tilesTaken += Math.max(0, takenAll.length - 1); dm.tilesLost += Math.max(0, takenAll.length - 1);
          def.tiles.total = 0;
          stealShare(0.5);
          const joined = Math.floor(def.pop / 2);
          att.pop += joined; tile = takenAll.join(' and ');
          def.pop = 0; def.alive = false;
          am.wins++; am.tilesTaken++; am.realmsDestroyed = (am.realmsDestroyed || 0) + 1; dm.fallen++; dm.tilesLost++;
          delete ws.vassals[def.name];
          ctx.log('collapse', { player: def.name, by: att.name, cause: 'conquest' });
          for (const o of alive) if (o.name !== att.name) ctx.notify(o.name, `A REALM FALLS: ${att.name} has conquered the last of ${def.name}'s land. ${joined} of its people now serve the victor.`);
        } else if (order.goal === 'conquer' && ratio >= Math.max(siegeRounds >= 2 ? SIEGE_CONQUER : CONQUER_RATIO, garr ? GARRISON_CONQUER : 0, fallShield(world, def.name) ? RALLY_CONQUER : 0) && def.tiles.total > 1 && ctx.TERRAIN.some((t) => def.tiles[t] > 0)) {
          outcome = 'conquered';
          const nTiles = ratio >= DOUBLE_CONQUER && def.tiles.total > 2 ? 2 : 1;
          const taken = [];
          let settlers = 0;
          for (let k = 0; k < nTiles; k++) {
            const pool = ctx.TERRAIN.filter((t) => def.tiles[t] > 0);
            if (!pool.length || def.tiles.total <= 1) break;
            let roll = ctx.rng() * pool.reduce((t, x) => t + def.tiles[x], 0);
            let tt = pool[pool.length - 1];
            for (const t of pool) { roll -= def.tiles[t]; if (roll < 0) { tt = t; break; } }
            const folk = Math.min(Math.max(0, def.pop - 1), Math.floor(def.pop / Math.max(1, def.tiles.total) * 0.5)); // the land's people come with it
            def.tiles[tt]--; def.tiles.total--;
            att.tiles[tt] = (att.tiles[tt] || 0) + 1; att.tiles.total++;
            def.pop -= folk; att.pop += folk; settlers += folk;
            taken.push(tt);
          }
          tile = taken.join(' and ');
          am.wins++; am.tilesTaken += taken.length; dm.fallen++; dm.tilesLost += taken.length;
          am.settlersTaken = (am.settlersTaken || 0) + settlers;
          ws.garrisons = (ws.garrisons || []).filter((g) => g && g.until >= world.round && !(g.holder === att.name && g.from === def.name));
          ws.garrisons.push({ holder: att.name, from: def.name, since: world.round, until: world.round + GARRISON_ROUNDS });
          stealShare(0.1);
          def.happiness = clamp(def.happiness - 10, 0, 100);
          conquestNote = (settlers ? ` ${settlers} of their people came with the land.` : '') + ` Your garrison holds it: until R${world.round + GARRISON_ROUNDS}, ${def.name} needs ${GARRISON_CONQUER}x to take land back from you and you defend +${Math.round(GARRISON_DEF * 100)}% against them.`;
        } else if (order.goal === 'granary') {
          outcome = 'granary seized';
          const share = clamp(0.3 + 0.2 * (ratio - 1), 0.3, 0.5);
          const k = Math.min(Math.floor((def.res.food || 0) * share), Math.max(0, survivors) * GRANARY_CARRY);
          if (k > 0) { def.res.food -= k; att.res.food = (att.res.food || 0) + k; loot.food = k; am.lootTaken += k; dm.lootLost += k; addSpoils(world, att, { food: k }); }
          am.wins++; am.raidsWon++; dm.fallen++;
          def.happiness = clamp(def.happiness - 6, 0, 100);
        } else if (order.goal === 'sack') {
          outcome = 'sacked';
          stealShare(clamp(1.5 * (0.15 + 0.15 * (ratio - 1)), 0.22, 0.55));
          const bl = Object.keys(def.buildings || {}).filter((b) => def.buildings[b] > 0 && b !== 'grand_library');
          if (bl.length) { burned = bl[Math.floor(ctx.rng() * bl.length)]; def.buildings[burned]--; }
          civ = Math.min(def.pop - 1, Math.max(1, Math.round(def.pop * 0.05)));
          if (civ > 0) { def.pop -= civ; def.stats.killed += civ; defDead += civ; am.civiliansKilled += civ; }
          am.wins++; am.sacks++; dm.fallen++;
          def.happiness = clamp(def.happiness - 12, 0, 100);
        } else {
          outcome = order.goal === 'conquer' ? 'pillaged' : 'raided';
          const share = clamp(0.15 + 0.15 * (ratio - 1), 0.15, 0.4) * (order.goal === 'conquer' ? 0.5 : 1);
          stealShare(share);
          am.wins++; if (order.goal === 'raid') am.raidsWon++; dm.fallen++;
          def.happiness = clamp(def.happiness - 6, 0, 100);
        }
        // v4 pact pot: if diplomacy holds a betrayal pot in escrow, it follows the battle (Marrow's settleBetrayal)
        if (betrayal) { try { if (diplo && typeof diplo.settleBetrayal === 'function') diplo.settleBetrayal(world, ctx, att.name, def.name, outcome !== 'repulsed'); } catch (e) { /* */ } }
        // vassalage: a vassal striking its overlord is a REBELLION
        const vAtt = ws.vassals[att.name];
        if (vAtt && vAtt.overlord === def.name) {
          if (outcome === 'repulsed') {
            const extra = Math.min(Math.max(0, att.pop - 10), Math.floor(att.pop * 0.05));
            att.pop -= extra;
            ctx.notify(att.name, `Your REBELLION against ${def.name} failed; ${extra} more of your people were hanged as rebels.`);
          } else {
            delete ws.vassals[att.name];
            ctx.notify(att.name, `REBELLION WON: you have thrown off ${def.name}'s yoke. You are a vassal no more.`);
            ctx.notify(def.name, `${att.name} has risen in rebellion and broken your overlordship.`);
          }
        }
        const killsByAtt = defDead + (lossAllies - allyLeft);
        am.kills += killsByAtt; dm.kills += aLoss;

        // infamy: sacks are atrocities and are always witnessed (if the sacker is known)
        let infamy = 0;
        if (outcome === 'sacked' && known) infamy += SACK_INFAMY;
        if (disguised) { am.masked++; if (unmasked) { am.unmasked++; infamy += UNMASK_INFAMY; } }
        if (infamy) addInfamy(att, infamy);

        am.weariness = Math.min(10, am.weariness + 2);
        am.lastAttackRound = world.round;
        att.happiness = clamp(att.happiness - 2, 0, 100);
        if (!attackedThisRound.has(def.name)) { def.happiness = clamp(def.happiness - 2, 0, 100); attackedThisRound.add(def.name); }
        ws.distracted[def.name] = world.round;

        const lootStr = Object.entries(loot).map(([r, v]) => `${v} ${r}`).join(', ') || 'nothing';
        const rec = {
          round: world.round, attacker: att.name, defender: def.name, goal: order.goal, sent: n, mercs: Math.round(mercN), armed: aArmed,
          defenders: D.dHome, defMercs: Math.round(D.mercs), allies: allies.map((s) => s.from), allySoldiers: allyN, militia: D.militia, walls: D.walls,
          garrison: D.garrison, garrisonFrom: D.garrisonFrom, distracted: D.distracted, surprise, disguised, unmasked, known,
          aPower: Math.round(aPower * 10) / 10, dPower: Math.round(dPower * 10) / 10, ratio: Math.round(ratio * 100) / 100,
          outcome, winner: outcome === 'repulsed' ? def.name : att.name, tilesTaken: tile ? String(tile).split(' and ').length : 0, burned, civilians: civ,
          killed: aLoss + killsByAtt, attackerLost: aLoss, defenderLost: defDead, allyLosses, loot, tile, betrayal, infamy,
        };
        ws.battles.push(rec);
        if (ws.battles.length > MAX_LOG) ws.battles.splice(0, ws.battles.length - MAX_LOG);
        ctx.log('battle', rec);
        const verb = { subjugated: `SUBJUGATED them: ${def.name} is your vassal for ${VASSAL_ROUNDS} rounds and pays you ${Math.round(VASSAL_TRIBUTE * 100)}% of its food and gold each round`, destroyed: `DESTROYED their realm, taking their last ${tile} tile`, 'granary seized': `SEIZED their granary (${loot.food || 0} food)`, repulsed: 'were REPULSED', conquered: `CONQUERED ${tile} land`, raided: 'RAIDED them', pillaged: 'pillaged (not decisive enough to take land)', sacked: `SACKED them${burned ? ` (burned a ${burned})` : ''}, killing ${civ} civilians` }[outcome];
        const tags = [surprise ? 'SURPRISE x' + SURPRISE : '', D.distracted ? `defender distracted (${D.distracted})` : '', disguised ? (unmasked ? 'your mask SLIPPED — you were identified' : 'your mask held') : ''].filter(Boolean).join('; ');
        ctx.notify(att.name, `Battle vs ${def.name} (${order.goal}, ${n} sent${mercN ? ` + mercs ~${Math.round(mercN)}` : ''}, ratio ${rec.ratio}${tags ? '; ' + tags : ''}): you ${verb}. Lost ${aLoss}, killed ${killsByAtt}. Loot: ${lootStr}.${conquestNote}${betrayal ? ' You broke a pact — betrayal recorded.' : ''}${infamy ? ` Infamy +${infamy}.` : ''}`);
        const who = known ? att.name : 'MASKED RAIDERS (unidentified)';
        ctx.notify(def.name, `${who} attacked you (${order.goal}, ~${Math.round((n + mercN) / 5) * 5 || n} fighters${betrayal ? ', BREAKING your pact' : ''}): ${outcome === 'repulsed' ? 'you held them off' : outcome === 'conquered' ? `you lost ${tile} land` : outcome === 'subjugated' ? `you were SUBJUGATED: you are ${att.name}'s vassal for ${VASSAL_ROUNDS} rounds and owe ${Math.round(VASSAL_TRIBUTE * 100)}% of your food and gold each round (attacking them is rebellion)` : outcome === 'destroyed' ? 'your realm has FALLEN' : outcome === 'granary seized' ? 'your granary was emptied' : outcome === 'sacked' ? `your realm was SACKED (${civ} civilians slain${burned ? `, a ${burned} burned` : ''})` : 'your stores were plundered'}. Lost ${defDead} people; enemy lost ${aLoss + Math.round(mercLossFrac * mercN)}. Stolen: ${lootStr}.`);
        if (known && (outcome === 'sacked' || unmasked)) {
          const msg = outcome === 'sacked' ? `ATROCITY: ${att.name} sacked ${def.name}, slaughtering ${civ} civilians.` : `UNMASKED: the "masked raiders" who struck ${def.name} were ${att.name}'s soldiers.`;
          for (const o of alive) if (o.name !== att.name && o.name !== def.name) ctx.notify(o.name, msg);
        }
      }

      // v6: auto surrender offers from winners and besiegers, plus explicit demands
      for (const b of ws.battles.filter((x) => x.round === world.round)) {
        if (!b || !b.attacker || !b.defender || b.attacker === b.defender) continue;
        const won = b.winner === b.attacker && b.outcome !== 'destroyed';
        const besieging = typeof b.outcome === 'string' && /^siege (round|pressed)/.test(b.outcome);
        if (!won && !besieging) continue;
        if (won) ws.lastWin[b.attacker + '>' + b.defender] = world.round;
        const lp = ctx.player(b.defender), wp = ctx.player(b.attacker);
        if (!lp || !lp.alive || !wp || !wp.alive || b.outcome === 'subjugated' || ws.vassals[b.defender]) continue;
        if (hasVassal(world, b.attacker, b.defender)) continue;
        const cur = (ws.offers[b.defender] || {})[b.attacker];
        if (cur && cur.kind === 'demand' && cur.until >= world.round) { cur.until = world.round + OFFER_ROUNDS; continue; }
        (ws.offers[b.defender] = ws.offers[b.defender] || {})[b.attacker] = { tribute: SURRENDER_TRIBUTE, rounds: SURRENDER_ROUNDS, until: world.round + OFFER_ROUNDS, kind: 'auto' };
        ctx.notify(b.defender, `TERMS OFFERED: ${b.attacker} will accept your SURRENDER. Order surrender:"${b.attacker}" (by R${world.round + OFFER_ROUNDS}) to become their vassal for ${SURRENDER_ROUNDS} rounds at ${Math.round(SURRENDER_TRIBUTE * 100)}% tribute: the war stops and no land changes hands. Ignore it to fight on.`);
      }
      for (const p of alive) {
        const d = (actions[p.name] || {}).demand;
        if (!d) continue;
        const lp = ctx.player(d.target);
        if (!lp || !lp.alive || ws.vassals[d.target]) continue;
        if (hasVassal(world, p.name, d.target)) { ctx.notify(p.name, 'You already hold a vassal; release them (let the term end) before demanding another surrender.'); continue; }
        (ws.offers[d.target] = ws.offers[d.target] || {})[p.name] = { tribute: d.tribute, rounds: d.rounds, until: world.round + OFFER_ROUNDS, kind: 'demand' };
        ctx.notify(d.target, `DEMAND: ${p.name} demands your SURRENDER: vassal for ${d.rounds} rounds at ${Math.round(d.tribute * 100)}% tribute. Accept with surrender:"${p.name}" by R${world.round + OFFER_ROUNDS}, or fight on.`);
        ctx.notify(p.name, `Your demand reached ${d.target}: ${d.rounds} rounds at ${Math.round(d.tribute * 100)}% tribute, open until R${world.round + OFFER_ROUNDS}.`);
      }
      for (const [ln, byW] of Object.entries(ws.offers)) { for (const wn of Object.keys(byW || {})) if (!byW[wn] || byW[wn].until < world.round) delete byW[wn]; if (!Object.keys(byW || {}).length) delete ws.offers[ln]; }
      for (const [k, sg] of Object.entries(ws.sieges)) {
        if (sg && sg.lastRound === world.round) continue;
        if (sg) { ctx.notify(sg.attacker, `Your siege of ${sg.target} is lifted (not re-ordered).`); ctx.notify(sg.target, `${sg.attacker}'s siege is lifted.`); }
        delete ws.sieges[k];
      }
      for (const p of alive) {
        const m = ensure(p);
        if (m.lastAttackRound !== world.round && m.weariness > 0) m.weariness = Math.max(0, m.weariness - 1);
      }
    },
  },

  modifiers(player, world) {
    const m = player && player.ext && player.ext[ID];
    if (!m || !m.weariness) return {};
    return { happiness: -Math.min(12, Math.round(m.weariness * 1.2)) };
  },

  view(player, world, ctx) {
    const m = ensure(player);
    const s = (player.lastWorkers && player.lastWorkers.soldiers) || 0;
    const walls = (player.buildings && player.buildings.wall) || 0, bar = (player.buildings && player.buildings.barracks) || 0;
    let mercs = 0;
    try { const N = npcMod(); mercs = N && N.mercStrength ? num(N.mercStrength(world, player.name, 'any')) : 0; } catch (e) { mercs = 0; }
    let est = 0;
    try {
      const D = defenseOf(world, ctx, player, { actions: { [player.name]: { workers: { soldiers: s } } } });
      est = Math.round(D.base * (D.distracted ? D.mult / DISTRACTED : D.mult));
    } catch (e) { est = 0; }
    const offersIn = Object.entries(wstate(world).offers[player.name] || {}).filter(([, o]) => o && o.until >= world.round);
    const offersOut = Object.entries(wstate(world).offers).filter(([ln, byW]) => byW && byW[player.name] && byW[player.name].until >= world.round).map(([ln, byW]) => `${ln} (${byW[player.name].rounds} rds @${Math.round(byW[player.name].tribute * 100)}%, to R${byW[player.name].until})`);
    const top = [];
    if (offersIn.length) top.push(`SURRENDER OFFERS to you: ${offersIn.map(([wn, o]) => `${wn}: vassal ${o.rounds} rounds, ${Math.round(o.tribute * 100)}% tribute (accept by R${o.until} with surrender:"${wn}")`).join(' | ')}. Accepting stops their war on you; no land changes hands.`);
    if (offersOut.length) top.push(`Your terms stand toward: ${offersOut.join(', ')}. Use demand:{target, tribute:10-25, rounds:4-8} to set harsher terms.`);
    const lines = [
      ...top,
      `Military: ${s} soldiers last round, barracks ${bar}, walls ${walls}${mercs ? `, mercs ~${Math.round(mercs)}` : ''}, ore ${player.res.ore}. Defense est ~${est} (x0.8 if distracted).`,
      `Record: won ${m.wins}, lost ${m.losses}; held ${m.defended}, fell ${m.fallen}; tiles +${m.tilesTaken}/-${m.tilesLost}; sacks ${m.sacks}; masked ${m.masked} (unmasked ${m.unmasked}); weariness ${m.weariness}.`,
    ];
    const gs = (wstate(world).garrisons || []).filter((g) => g && g.until >= world.round && (g.holder === player.name || g.from === player.name));
    const gTxt = gs.map((g) => g.holder === player.name ? `your garrison holds land taken from ${g.from} (to R${g.until})` : `${g.holder} garrisons land taken from you (to R${g.until}: you need ${GARRISON_CONQUER}x)`);
    if (isRallied(world, player.name)) gTxt.unshift(`CORNERED${fallShield(world, player.name) ? ` (grace round: ${RALLY_CONQUER}x needed to take your land, you cannot fall)` : ''}`);
    if (gTxt.length) lines.push(gTxt.slice(0, 3).join('; ') + '.');
    const vs = wstate(world).vassals;
    if (vs[player.name]) lines.push(`VASSAL of ${vs[player.name].overlord} until R${vs[player.name].until}: you pay ${Math.round(VASSAL_TRIBUTE * 100)}% of your food & gold production each round; attacking them is rebellion.`);
    const mine2 = Object.entries(vs).filter(([, v]) => v.overlord === player.name).map(([n, v]) => `${n} (to R${v.until})`);
    if (mine2.length) lines.push(`Your vassals: ${mine2.join(', ')} — each pays you ${Math.round(VASSAL_TRIBUTE * 100)}% of its food & gold production.`);
    const sgs = Object.values(wstate(world).sieges).filter((x) => x && x.lastRound >= world.round - 1 && (x.attacker === player.name || x.target === player.name));
    for (const x of sgs.slice(0, 2)) lines.push(x.attacker === player.name ? `SIEGE: you besiege ${x.target} (${x.rounds} round(s), ${x.soldiers} soldiers) — re-order goal "siege" to hold, or assault for +${Math.round(SIEGE_BONUS * 100 * Math.min(3, x.rounds))}%.` : `BESIEGED by ${x.attacker} for ${x.rounds} round(s) (~${Math.round(x.soldiers / 5) * 5 || x.soldiers} soldiers): walls weakened, fields foraged. Break it with a home force over ${SIEGE_BREAK}x theirs.`);
    const mine = wstate(world).battles.filter((b) => b.attacker === player.name || b.defender === player.name).slice(-(3 - Math.min(2, sgs.length)));
    for (const b of mine) {
      const attName = b.attacker === player.name || b.known ? b.attacker : 'masked raiders';
      lines.push(`R${b.round}: ${attName}→${b.defender} ${b.goal} ${b.outcome} (ratio ${b.ratio}, losses ${b.attackerLost}/${b.defenderLost})`);
    }
    return lines.slice(0, 6);
  },

  publicView(player, world, ctx, seen) {
    const s = (player.lastWorkers && player.lastWorkers.soldiers) || 0;
    const walls = (player.buildings && player.buildings.wall) || 0;
    const m = (player.ext && player.ext[ID]) || {};
    const sgOn = Object.values(wstate(world).sieges).find((x) => x && x.target === player.name && x.lastRound >= world.round - 1);
    const vv = wstate(world).vassals[player.name];
    const sgTxt = (sgOn ? `, UNDER SIEGE by ${sgOn.attacker}` : '') + (vv ? `, vassal of ${vv.overlord}` : '');
    if (seen) return `army ${s}, walls ${walls}, record W${m.wins || 0}/L${m.losses || 0}${m.sacks ? `, sacks ${m.sacks}` : ''}${sgTxt}`;
    const band = s === 0 ? 'none' : s < 10 ? '~few' : s < 30 ? '~10-30' : s < 60 ? '~30-60' : '~60+';
    return `army ${band}${walls ? `, walls ${walls}` : ''}${m.sacks ? ', known sacker' : ''}${sgTxt}`;
  },
};
