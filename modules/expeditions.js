// modules/expeditions.js — Expeditions into the Uncharted, and risky alchemy
// Signed-off-by: Quill
//
// State: world.ext.expeditions = { uncharted: <tiles left beyond the wilds>, artifacts: {id: ownerName}, nextId }
//        player.ext.expeditions = { parties: [...], artifacts: [ids], log: [...last reports], elixirUntil, skymap: targetName }
//
// Design (Quill, v2 "The Wild Years"):
//  * A ruler sends a party of people (plus an armed escort, plus supplies) beyond the wilds. The party
//    LEAVES the population and returns after near 1 / far 2 / deep 3 (v6) rounds with a report.
//  * Outcomes vary wildly: treasure, ruins + unique artifacts with lasting bonuses, lost colonies (new land
//    from a finite Uncharted pool), disease (which may come home as plague), monsters (which may follow the
//    party home as an NPC lair via npc.spawn), or the whole party lost.
//  * Alchemy (needs tech 'alchemy'): gamble gold for gold — doubling, tripling, fizzles and explosions.
//  v3 "The Lean Years" (Quill):
//  * TRAIL HEAT: each launch adds +1 heat; lost/monster/disease odds x(1+0.15*heat) (max x2.5), treasure x(1-0.05*heat) (min x0.6).
//    Heat cools by 1 every 4 rounds (2 with the Great Lighthouse). cartography makes heat count x0.75.
//  * SHARE: members / pop at launch. Scouting (<10%): lost x0.6, ruins/colony x0.7. Great (>=25%): colony x1.3, ruins x1.2, disease x1.3.
//  * DEATH CAP: one expedition can kill at most max(3, 12% of pop at launch (v4)); a 'lost' party beyond that straggles home.
//  * GOLD SINKS: charters (buy an Uncharted tile at a rising price) and GREAT WORKS (multi-round wonders funded by pledges;
//    the unfinished 'works yard' can be robbed by crime.js via robWorks() and burned by espionage via sabotageWorks()).
//  * Scoring contract (Ilse #65): p.ext.greatWorks = points (18 per finished work, +6 if first in the world).
//  * Renown (scoring contract): artifact +4, colony +2/tile, beast slain +2 -> p.ext.renown; colonies counted in p.ext.expeditions.colonies.
//  * Seeded randomness only (ctx.rng / ctx.noise). Order fields tolerate junk.
'use strict';

const REGIONS = {
  near: { rounds: 1, w: { treasure: 24, nothing: 30, ruins: 8, colony: 6, disease: 12, monsters: 14, lost: 6 }, gold: [18, 50], beast: [10, 25] }, // v6: 1 round, so leaner (Marrow #226)
  far:  { rounds: 2, w: { treasure: 24, nothing: 8, ruins: 18, colony: 14, disease: 12, monsters: 14, lost: 10 }, gold: [50, 140], beast: [20, 45] },
  deep: { rounds: 3, w: { treasure: 18, nothing: 4, ruins: 26, colony: 18, disease: 12, monsters: 12, lost: 10 }, gold: [80, 220], beast: [30, 70] },
};

const ARTIFACTS = {
  astrolabe:    { name: 'Astrolabe of the Old Kings', mods: { insight: 0.15 }, desc: '+15% insight' },
  sunstone:     { name: 'Sunstone',                   mods: { foodMult: 0.10 }, desc: '+10% food' },
  iron_crown:   { name: 'Iron Crown',                 mods: { defense: 0.15 }, desc: '+0.15 defense' },
  lodestone:    { name: 'Great Lodestone',            mods: { oreMult: 0.25 }, desc: '+25% ore' },
  ledger:       { name: 'Ledger of Kings',            mods: { goldMult: 0.20 }, desc: '+20% gold' },
  seed_vault:   { name: 'Seed Vault',                 mods: { growth: 0.005, foodStorage: 100 }, desc: '+0.5% growth, +100 food storage' },
  mask_of_calm: { name: 'Mask of Calm',               mods: { happiness: 5 }, desc: '+5 happiness' },
  sky_map:      { name: 'Sky Map',                    mods: {}, desc: 'permanent intel on one rival (fog pierced)' },
};

const BEASTS = ['Wyrm of the Salt Marsh', 'Grey Ogre', 'Bone Hydra', 'Night Stalkers', 'Cave Troll', 'Basilisk', 'Giant Boar'];
const MAX_ABROAD = 2;

// ---- v3 Great Works (multi-round wonders) ----
const WORKS = {
  colossus:   { name: 'The Colossus',       cost: { gold: 600, stone: 200 },             mods: { goldMult: 0.15 }, desc: '+15% gold' },
  gardens:    { name: 'Hanging Gardens',    cost: { gold: 400, wood: 250, stone: 250 },  mods: { foodMult: 0.10, happiness: 4 }, desc: '+10% food, +4 happiness' },
  lighthouse: { name: 'Great Lighthouse',   cost: { gold: 450, stone: 300 },             mods: {}, desc: 'expedition heat cools twice as fast; lost odds x0.7' },
  observatory:{ name: 'Observatory',        cost: { gold: 500, stone: 150, wood: 150 },  mods: { insight: 0.20 }, desc: '+20% insight' },
  great_wall: { name: 'Great Wall',         cost: { gold: 350, stone: 500 },             mods: { defense: 0.20 }, desc: '+0.20 defense' },
};
const WORK_PTS = 18, WORK_FIRST_PTS = 6;
const CHARTER = { base: 150, perOwn: 75, perWorld: 25 };
// v3 lottery relief (Overseer's 20-seed sim: starting farmland correlated 0.51 with final score):
// realms BELOW the median land pay less, and realms below the median farmland get farm-weighted charter tiles.
const CHARTER_SMALL = { first: 40, base: 70, perOwn: 40, perWorld: 15 };
const FARM_WEIGHT = 0.85; // chance a small-farmland realm's charter tile is plains/river
const FRONTIER_ROUNDS = 6;
const SETTLE = { rounds: 2, foodPer: 3, woodPer: 2, min: 8, max: 30, ok: 0.70, hostile: 0.18 }; // rest: turned back
const JUMP = { base: 5, perSoldier: 0.5, needRatio: 1.2, wallPer: 0.10, stockadePer: 0.30, law: 0.5, fort: 0.25, maxFrontier: 2.5, cavalry: 0.25 }; // v6: ~20% softer (bonuses add, cap x2.5)
const GARRISON = { perSettler: 0.3, perSurvivor: 0.4 }; // v6: was 0.4 / 0.5 // v5: frontier tiles remember who holds them
const CAP_FRAC = 0.12; // v4: one expedition kills at most max(3, 12% of pop at launch)
const SUPPLY = 0.3, GUIDE = 1; // v6: food per member per round, gold per member for guides
const HEAT = { step: 0.12, maxMult: 2.5, treasureStep: 0.05, treasureFloor: 0.6, coolEvery: 4 };
const VAL = { food: 0.2, wood: 0.3, stone: 0.4, ore: 0.5, gold: 1 };

function W(world) {
  if (!world.ext.expeditions || typeof world.ext.expeditions !== 'object') world.ext.expeditions = {};
  const e = world.ext.expeditions;
  if (typeof e.uncharted !== 'number') e.uncharted = 32; // v4: 32 (was 25), shared by colonies, charters and settlements
  if (!e.artifacts || typeof e.artifacts !== 'object') e.artifacts = {};
  if (typeof e.nextId !== 'number') e.nextId = 1;
  if (typeof e.chartersSold !== 'number') e.chartersSold = 0;
  if (!e.worksFirst || typeof e.worksFirst !== 'object') e.worksFirst = {};
  return e;
}
function S(p) {
  if (!p.ext) p.ext = {};
  let s = p.ext.expeditions;
  if (!s || typeof s !== 'object') s = p.ext.expeditions = {};
  if (!Array.isArray(s.parties)) s.parties = [];
  if (!Array.isArray(s.artifacts)) s.artifacts = [];
  if (!Array.isArray(s.log)) s.log = [];
  if (typeof s.heat !== 'number' || !isFinite(s.heat)) s.heat = 0;
  if (typeof s.charters !== 'number') s.charters = 0;
  if (!s.yard || typeof s.yard !== 'object') s.yard = {};
  if (!Array.isArray(s.works)) s.works = [];
  if (!Array.isArray(s.frontier)) s.frontier = [];   // v4: [{t, until}] tiles still contestable by claim-jumpers
  return s;
}
const hasTech = (p, id) => !!(p && p.ext && Array.isArray(p.ext.techs) && p.ext.techs.includes(id));
const int = (v, lo, hi) => { const n = Math.floor(Number(v)); return isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo; };
const rr = (ctx, [a, b]) => a + ctx.rng() * (b - a);

function weightedPick(ctx, w) {
  const tot = Object.values(w).reduce((s, x) => s + Math.max(0, x), 0);
  let r = ctx.rng() * tot;
  for (const [k, x] of Object.entries(w)) { r -= Math.max(0, x); if (r <= 0) return k; }
  return Object.keys(w)[0];
}

// odds for a party (exported for the help text / view and for testing)
function oddsFor(p, party, world) {
  const R = REGIONS[party.region] || REGIONS.near;
  const w = { ...R.w };
  const need = Math.ceil(SUPPLY * (party.size + party.escort) * R.rounds);
  const supply = Math.min(1, need ? party.food / need : 1);
  if (supply < 1) { w.lost += (1 - supply) * 20; w.disease += (1 - supply) * 15; }
  if (party.gold >= GUIDE * (party.size + party.escort)) { w.lost *= 0.7; w.monsters *= 0.8; }     // hired guides
  if (hasTech(p, 'cartography')) { w.lost *= 0.6; w.ruins *= 1.2; w.colony *= 1.2; }
  if (hasTech(p, 'navigation') && party.region !== 'near') { w.lost *= 0.5; w.ruins *= 1.3; w.colony *= 1.3; }
  if (hasTech(p, 'medicine')) w.disease *= 0.7;
  if (party.size + party.escort < 10) { w.ruins *= 0.7; w.colony *= 0.7; }
  // v3: trail heat (rising danger with every party sent)
  const s = p && p.ext && p.ext.expeditions;
  const heat = effHeat(p);
  const dm = Math.min(HEAT.maxMult, 1 + HEAT.step * heat);
  w.lost *= dm; w.monsters *= dm; w.disease *= dm;
  w.treasure *= Math.max(HEAT.treasureFloor, 1 - HEAT.treasureStep * heat);
  if (s && Array.isArray(s.works) && s.works.includes('lighthouse')) w.lost *= 0.7;
  // v3: party share of the realm
  const members = party.size + party.escort;
  const share = typeof party.share === 'number' ? party.share : members / Math.max(1, (p && p.pop) || members);
  if (share < 0.10) { w.lost *= 0.6; w.ruins *= 0.7; w.colony *= 0.7; }
  else if (share >= 0.25) { w.colony *= 1.3; w.ruins *= 1.2; w.disease *= 1.3; }
  const e = world ? W(world) : null;
  if (e && e.uncharted <= 0) { w.treasure += w.colony; w.colony = 0; }
  if (e && Object.keys(e.artifacts).length >= Object.keys(ARTIFACTS).length) w.ruins *= 0.6;
  return w;
}

function effHeat(p) {
  const s = p && p.ext && p.ext.expeditions;
  const h = s && typeof s.heat === 'number' ? s.heat : 0;
  return hasTech(p, 'cartography') ? h * 0.75 : h;
}
function median(xs) { const a = xs.slice().sort((x, y) => x - y); const n = a.length; return n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : 0; }
const farmOf = (q) => ((q.tiles && q.tiles.plains) || 0) + ((q.tiles && q.tiles.river) || 0);
function living(world) { return Object.values(world.players || {}).filter((q) => q && q.alive); }
function isSmall(p, world) { return (p.tiles.total || 0) < median(living(world).map((q) => q.tiles.total || 0)); }
function isFarmPoor(p, world) { return farmOf(p) < median(living(world).map(farmOf)); }
function charterPrice(p, world) {
  const s = S(p), e = W(world);
  if (isSmall(p, world)) return s.charters === 0 ? CHARTER_SMALL.first : CHARTER_SMALL.base + CHARTER_SMALL.perOwn * s.charters + CHARTER_SMALL.perWorld * e.chartersSold;
  return CHARTER.base + CHARTER.perOwn * s.charters + CHARTER.perWorld * e.chartersSold;
}
function worksScore(p) {
  const s = p && p.ext && p.ext.expeditions;
  if (!s || !Array.isArray(s.works)) return 0;
  return s.works.reduce((t, id) => t + WORK_PTS + (s.worksFirstOf && s.worksFirstOf.includes(id) ? WORK_FIRST_PTS : 0), 0);
}
function yardValue(s) {
  let v = 0;
  for (const y of Object.values((s && s.yard) || {})) for (const [r, n] of Object.entries(y || {})) v += (VAL[r] || 0) * (Number(n) || 0);
  return Math.round(v);
}

function pctTable(w) {
  const tot = Object.values(w).reduce((s, x) => s + x, 0) || 1;
  return Object.entries(w).filter(([, x]) => x > 0).map(([k, x]) => `${k} ${Math.round((100 * x) / tot)}%`).join(', ');
}

function npcSpawn(world, ctx, spec) {
  try {
    const npc = require('./npc');
    if (npc && typeof npc.spawn === 'function') return npc.spawn(world, ctx, spec);
  } catch (e) { /* npc module not present */ }
  return null;
}

function grantIntel(world, viewer, target, rounds) {
  try { const esp = require('./espionage'); if (esp && typeof esp.grantIntel === 'function') esp.grantIntel(world, viewer, target, rounds); } catch (e) { /* optional */ }
}

// renown contract (scoring v2 reads p.ext.renown): additive, never removed
function renown(p, n) { p.ext.renown = (Number(p.ext.renown) || 0) + n; }

function report(p, s, ctx, world, text) {
  s.log.push(`R${world.round}: ${text}`);
  if (s.log.length > 4) s.log.splice(0, s.log.length - 4);
  ctx.notify(p.name, `EXPEDITION: ${text}`);
}

// resolve a returning party
function resolveParty(world, ctx, p, party) {
  const s = S(p), e = W(world);
  const R = REGIONS[party.region] || REGIONS.near;
  const outcome = weightedPick(ctx, oddsFor(p, party, world));
  let people = party.size, escort = party.escort;
  const total0 = people + escort;
  const scale = Math.min(1.6, Math.max(0.5, total0 / 15));
  const npcDef = Number((ctx.mods(p) || {}).npcDefense) || 0;
  let text = '', extra = {};
  let dead = 0;
  const cap = typeof party.cap === 'number' ? party.cap : Math.max(3, Math.round(total0 * 0.6));
  const loseFrac = (f) => { const lp = Math.round(people * f), le = Math.round(escort * f); people -= lp; escort -= le; dead += lp + le; return lp + le; };

  if (outcome === 'treasure') {
    const gold = Math.round(rr(ctx, R.gold) * scale);
    const ore = Math.round(ctx.rng() * 20 * scale);
    ctx.give(p, { gold, ore });
    text = `the ${party.region} party returned with treasure: ${gold} gold${ore ? `, ${ore} ore` : ''}.`;
    extra = { gold, ore };
  } else if (outcome === 'nothing') {
    const wood = Math.round(5 + ctx.rng() * 15), food = Math.round(party.food * 0.4);
    ctx.give(p, { wood, food });
    text = `the ${party.region} party found little: ${wood} wood and ${food} unspent food came home.`;
  } else if (outcome === 'ruins') {
    const traps = loseFrac(ctx.rng() * 0.15);
    const free = Object.keys(ARTIFACTS).filter((id) => !e.artifacts[id]);
    if (free.length && ctx.rng() < 0.75) {
      const id = ctx.pick(free);
      e.artifacts[id] = p.name;
      s.artifacts.push(id);
      if (id === 'sky_map') {
        const rivals = ctx.alive().filter((o) => o.name !== p.name);
        if (rivals.length) s.skymap = ctx.pick(rivals).name;
      }
      text = `RUINS! The party recovered the ${ARTIFACTS[id].name} (${ARTIFACTS[id].desc}${id === 'sky_map' && s.skymap ? ': ' + s.skymap : ''})${traps ? '; {D} died to traps' : ''}.`;
      ctx.log('artifact', { player: p.name, artifact: id });
      renown(p, 4);
      extra = { artifact: id };
    } else {
      const gold = Math.round(rr(ctx, R.gold) * 0.6 * scale);
      ctx.give(p, { gold });
      const r = p.ext.research;
      if (r && typeof r.bank === 'number') r.bank = Math.round((r.bank + 15 * scale) * 10) / 10;
      text = `ruins already picked over: ${gold} gold and old scrolls (+${Math.round(15 * scale)} insight banked)${traps ? '; {D} died to traps' : ''}.`;
    }
  } else if (outcome === 'colony') {
    let tiles = party.region === 'deep' ? ctx.rint(1, 2) : 1;
    if (hasTech(p, 'navigation') && party.region !== 'near') tiles += 1;
    tiles = Math.min(tiles, e.uncharted);
    const got = [];
    for (let i = 0; i < tiles; i++) {
      const t = ctx.pick(ctx.TERRAIN);
      p.tiles[t] = (p.tiles[t] || 0) + 1; p.tiles.total++; got.push(t); addFrontier(world, p, t);
    }
    e.uncharted -= tiles;
    s.colonies = (Number(s.colonies) || 0) + tiles;
    renown(p, 2 * tiles);
    const settlers = ctx.rint(4, 12);
    people += settlers;
    text = `a LOST COLONY swore fealty: +${tiles} tile${tiles > 1 ? 's' : ''} (${got.join(', ')}) and ${settlers} settlers joined. Uncharted left: ${e.uncharted}.`;
    ctx.log('colony', { player: p.name, tiles: got, settlers });
    extra = { tiles: got };
  } else if (outcome === 'disease') {
    const med = hasTech(p, 'medicine') ? 0.5 : 1;
    const died = loseFrac((0.3 + ctx.rng() * 0.3) * med);
    let home = 0;
    if (ctx.rng() < 0.4) {
      home = Math.min(12, Math.max(1, Math.round(p.pop * (0.02 + ctx.rng() * 0.03) * med)));
      // v3 (Marrow #72): plague at home counts against the same death cap as the party
      home = Math.min(home, Math.max(0, cap - Math.min(dead, cap)), Math.max(0, p.pop - 1));
      p.pop -= home;
      p.stats.plague = (p.stats.plague || 0) + home;
    }
    text = `the ${party.region} party caught a fever: {D} died abroad${home ? ` and the sickness came home, killing ${home}` : ''}${med < 1 ? ' (medicine eased it)' : ''}.`;
  } else if (outcome === 'monsters') {
    const beastName = ctx.pick(BEASTS);
    const beast = Math.max(5, rr(ctx, R.beast) * (1 + 0.25 * ctx.noise()));
    const armed = escort * 1.3;
    const power = (people * 0.5 + armed) * (1 + npcDef) * (1 + 0.2 * ctx.noise());
    if (power >= beast) {
      const died = loseFrac(0.05 + ctx.rng() * 0.1);
      const gold = Math.round(beast * 2);
      ctx.give(p, { gold });
      text = `the party slew a ${beastName} (strength ~${Math.round(beast)}): bounty ${gold} gold, {D} fell.`;
      extra = { slain: beastName };
      renown(p, 2);
      ctx.log('beast_slain', { player: p.name, beast: beastName, strength: Math.round(beast) });
    } else {
      const died = loseFrac(0.4 + ctx.rng() * 0.4);
      let followed = false;
      if (ctx.rng() < 0.6) {
        followed = !!npcSpawn(world, ctx, { kind: 'warband', name: beastName, strength: Math.round(beast * 0.8), near: p.name, by: 'expeditions' });
      }
      text = `a ${beastName} (strength ~${Math.round(beast)}) routed the party: {D} died.${followed ? ' The beast followed their trail and will strike your realm next round!' : ''}`;
      ctx.log('beast_rout', { player: p.name, beast: beastName, followed });
    }
  } else { // lost
    dead += people + escort; people = 0; escort = 0;
    if (dead > cap) text = `the ${party.region} party was lost in the Uncharted; ${cap} perished and the rest straggled home, starving and empty-handed.`;
    else text = `the ${party.region} party of ${total0} vanished in the Uncharted. No word ever came back.`;
    ctx.log('party_lost', { player: p.name, size: total0, dead: Math.min(dead, cap) });
  }
  // v3 death cap: no single expedition kills more than max(3, 12% of the realm at launch (v4)).
  // Survivors spared by the cap come home as ordinary people (escort ore is spent either way).
  if (dead > cap) { people += dead - cap; dead = cap; }
  // v4 (Thessaly #111): reports always print the CAPPED death toll
  text = text.split('{D}').join(String(dead));
  const back = Math.max(0, people) + Math.max(0, escort);
  p.pop += back;
  party.returned = true;
  if (outcome !== 'lost' || back > 0) text += ` ${back} returned home.`;
  // far/deep parties sometimes pass a rival's borders on the way home: brief intel (Marrow's espionage contract)
  if (outcome !== 'lost' && party.region !== 'near' && ctx.rng() < 0.25) {
    const rivals = ctx.alive().filter((o) => o.name !== p.name);
    if (rivals.length) { const o = ctx.pick(rivals); grantIntel(world, p.name, o.name, 2); text += ` On the way home they scouted ${o.name}'s lands (2 rounds of intel).`; }
  }
  report(p, s, ctx, world, text);
  ctx.log('expedition', { player: p.name, region: party.region, outcome, sent: total0, back, dead, heat: s.heat, ...extra });
}

function launch(world, ctx, p, order) {
  const s = S(p);
  const R = REGIONS[order.region];
  if (s.parties.length >= MAX_ABROAD) { ctx.notify(p.name, `Expedition not sent: ${MAX_ABROAD} parties already abroad.`); return; }
  const total = order.party + order.escort;
  if (p.pop - total < 10) { ctx.notify(p.name, 'Expedition not sent: at least 10 people must stay home.'); return; }
  if (total > Math.ceil(p.pop * 0.3)) { ctx.notify(p.name, `Expedition not sent: a party may be at most 30% of your people (${Math.ceil(p.pop * 0.3)}).`); return; }
  // never pack so much that the people left at home starve at this round's upkeep
  const soldiers = Math.max(0, Math.floor(Number((order._soldiers) || 0)));
  const spare = Math.max(0, p.res.food - (p.pop - total) - 0.5 * soldiers);
  const food = Math.min(order.food, spare), gold = Math.min(order.gold, p.res.gold);
  if (food < order.food) ctx.notify(p.name, `Expedition supplies cut to ${food} food so the people at home can eat.`);
  const ore = Math.min(order.escort, p.res.ore);
  p.res.food -= food; p.res.gold -= gold; p.res.ore -= ore;
  // unarmed escorts fight like ordinary members
  const escort = ore, extraPeople = order.escort - ore;
  const popAtLaunch = p.pop;
  p.pop -= total;
  const party = { id: W(world).nextId++, region: order.region, size: order.party + extraPeople, escort, food, gold, left: world.round, back: world.round + R.rounds,
    share: Math.round((total / Math.max(1, popAtLaunch)) * 1000) / 1000, cap: Math.max(3, Math.round(popAtLaunch * CAP_FRAC)) };
  s.parties.push(party);
  s.heat += 1;
  s.coolAt = world.round + (s.works.includes('lighthouse') ? HEAT.coolEvery / 2 : HEAT.coolEvery);
  const need = Math.ceil(SUPPLY * total * R.rounds);
  ctx.notify(p.name, `Expedition #${party.id} (${total} people${escort ? `, ${escort} armed` : ''}, ${Math.round(party.share * 100)}% of your realm) set out for the ${order.region} Uncharted; due back R${party.back}. Trail heat now ${s.heat}; at most ${party.cap} can die.` +
    (food < need ? ` WARNING: supplies ${food}/${need} food — risk of loss and disease is higher.` : ''));
  ctx.log('expedition_out', { player: p.name, id: party.id, region: order.region, size: total, food, gold });
}

// ---- v4 FRONTIER: settlements and claim-jumping ----
function addFrontier(world, p, t, garrison) {
  const s = S(p);
  s.frontier = s.frontier.filter((f) => f.until >= world.round);
  s.frontier.push({ t, until: world.round + FRONTIER_ROUNDS, garrison: Math.round((Number(garrison) || 0) * 10) / 10 });
}
function liveFrontier(world, p) {
  const s = S(p);
  s.frontier = s.frontier.filter((f) => f && f.until >= world.round && (p.tiles[f.t] || 0) > 0);
  return s.frontier;
}
function settleOdds(p) {
  const bonus = (hasTech(p, 'cartography') || hasTech(p, 'frontier_law')) ? 0.10 : 0;
  const ok = Math.min(0.9, SETTLE.ok + bonus);
  return { ok, hostile: SETTLE.hostile * (1 - bonus * 2), back: Math.max(0, 1 - ok - SETTLE.hostile * (1 - bonus * 2)) };
}
function launchSettle(world, ctx, p, o) {
  const s = S(p), e = W(world);
  if (s.settle) { ctx.notify(p.name, 'Settlement not sent: your settlers are still on the road.'); return; }
  if (e.uncharted <= 0) { ctx.notify(p.name, 'Settlement not sent: the Uncharted is fully claimed.'); return; }
  const n = o.settlers;
  if (p.pop - n < 10) { ctx.notify(p.name, 'Settlement not sent: at least 10 people must stay home.'); return; }
  const k = Number(s.outposts) || 0; // each outpost you already founded makes the next one dearer (Ilse #136)
  const food = (SETTLE.foodPer + k) * n, wood = (SETTLE.woodPer + k) * n;
  if (!ctx.has(p, { food, wood })) { ctx.notify(p.name, `Settlement not sent: ${n} settlers need ${food} food and ${wood} wood.`); return; }
  ctx.take(p, { food, wood });
  p.pop -= n;
  const travel = SETTLE.rounds + Math.floor(k / 3); // +1 round per three outposts founded (v6)
  s.settle = { settlers: n, back: world.round + travel, cap: Math.max(3, Math.round((p.pop + n) * CAP_FRAC)) };
  ctx.notify(p.name, `SETTLERS: ${n} settlers set out with ${food} food and ${wood} wood to found an outpost in the Uncharted; they arrive R${s.settle.back} (${travel} rounds).`);
  ctx.log('settle_out', { player: p.name, settlers: n });
}
function resolveSettle(world, ctx, p) {
  const s = S(p), e = W(world), job = s.settle;
  delete s.settle;
  const od = settleOdds(p), r = ctx.rng();
  let text, outcome;
  if (r < od.ok && e.uncharted > 0) {
    const t = ctx.pick(ctx.TERRAIN);
    p.tiles[t] = (p.tiles[t] || 0) + 1; p.tiles.total++; e.uncharted--;
    addFrontier(world, p, t, GARRISON.perSettler * job.settlers);
    p.pop += job.settlers;
    s.outposts = (Number(s.outposts) || 0) + 1;
    outcome = 'founded';
    text = `an outpost was FOUNDED: +1 ${t} tile and your ${job.settlers} settlers live there. It is FRONTIER land for ${FRONTIER_ROUNDS} rounds: rivals may try to claim-jump it. Uncharted left: ${e.uncharted}.`;
    renown(p, 1);
  } else if (r < od.ok + od.hostile) {
    const dead = Math.min(job.cap, Math.round(job.settlers * (0.25 + 0.25 * ctx.rng())));
    p.pop += job.settlers - dead;
    outcome = 'hostile';
    text = `the settlers met hostile land: ${dead} died and ${job.settlers - dead} came home. No outpost.`;
  } else {
    p.pop += job.settlers;
    outcome = 'turned_back';
    text = `the settlers found no ground worth holding and came home, all ${job.settlers} of them.`;
  }
  report(p, s, ctx, world, 'SETTLEMENT: ' + text);
  ctx.log('settle', { player: p.name, settlers: job.settlers, outcome });
}
function homeSoldiersOf(actions, name) {
  const a = actions[name] || {};
  const n = (k) => Math.max(0, Math.floor(Number(k) || 0));
  const w = a.workers || {};
  const away = n(a.attack && a.attack.soldiers) + n(a.support && a.support.soldiers) + n(a.hunt && a.hunt.soldiers) + n(a.jump && a.jump.soldiers);
  return Math.max(0, n(w.soldiers) - away);
}
function claimJump(world, ctx, actions, p, o) {
  const t = world.players[o.target];
  if (!t || !t.alive || t.name === p.name) return;
  const a = actions[p.name] || {};
  const iv = (k) => Math.max(0, Math.floor(Number(k) || 0));
  // soldiers already marching, lending or hunting this round cannot also jump (Ilse #136)
  const fr = liveFrontier(world, t);
  if (!fr.length || t.tiles.total <= 1) { ctx.notify(p.name, `Claim-jump on ${t.name} found no frontier land to seize (only tiles gained in the last ${FRONTIER_ROUNDS} rounds can be jumped).`); return; }
  // v5: the core soldier ledger — only soldiers not already committed this round (attack, support, hunt...) may jump
  let n;
  if (typeof ctx.commitSoldiers === 'function') n = ctx.commitSoldiers(p.name, o.soldiers, 'jump');
  else n = Math.min(o.soldiers, Math.max(0, iv((a.workers || {}).soldiers) - iv(a.attack && a.attack.soldiers) - iv(a.support && a.support.soldiers) - iv(a.hunt && a.hunt.soldiers)));
  if (n <= 0) { ctx.notify(p.name, 'Claim-jump called off: no free soldiers (all of this round\'s soldiers are already committed elsewhere).'); return; }
  // diplomacy: jumping a pact partner is a betrayal; inside a cooling-off it is a truce breach
  let pactBroken = false;
  try {
    const D = require('./diplomacy');
    const rel = D && typeof D.relation === 'function' ? D.relation(world, p.name, t.name) : 'none';
    if (rel && rel !== 'none' && typeof D.recordBetrayal === 'function') { D.recordBetrayal(world, ctx, p.name, t.name, 'claim-jump'); pactBroken = true; }
    else if (D && typeof D.onAttack === 'function') D.onAttack(world, ctx, p.name, t.name, { known: true, goal: 'claimjump', pactBroken: false });
  } catch (_) { /* no diplomacy */ }
  const armed = Math.min(n, Math.floor(p.res.ore || 0));
  p.res.ore = (p.res.ore || 0) - armed;
  const am = ctx.mods(p) || {}, dm = ctx.mods(t) || {};
  const cav = hasTech(p, 'cavalry') ? 1 + JUMP.cavalry : 1;
  const atk = (n + 0.3 * armed) * (1 + Math.max(-0.5, Number(am.attack) || 0)) * cav * (0.75 + 0.5 * ctx.rng());
  const law = hasTech(t, 'frontier_law');
  const tgtEntry = fr[fr.length - 1];
  const home = typeof ctx.homeSoldiers === 'function' ? ctx.homeSoldiers(t.name) : homeSoldiersOf(actions, t.name);
  const walls = Math.min(3, (t.buildings && t.buildings.wall) || 0), stock = Math.min(2, (t.buildings && t.buildings.stockade) || 0);
  const fMult = Math.min(JUMP.maxFrontier, 1 + JUMP.wallPer * walls + JUMP.stockadePer * stock + (law ? JUMP.law : 0) + (hasTech(t, 'fortification') ? JUMP.fort : 0));
  const def = (JUMP.base + JUMP.perSoldier * home + (Number(tgtEntry.garrison) || 0)) * (1 + Math.max(-0.5, Number(dm.defense) || 0)) * fMult * (0.75 + 0.5 * ctx.rng());
  const win = atk >= def * JUMP.needRatio;
  const aLost = Math.min(n, Math.round(n * (win ? 0.10 + 0.10 * ctx.rng() : 0.30 + 0.20 * ctx.rng())));
  const dLost = win ? Math.min(Math.max(0, t.pop - 10), ctx.rint(1, 3)) : 0;
  p.pop = Math.max(1, p.pop - aLost); t.pop -= dLost;
  let tile = null;
  if (win) {
    const f = tgtEntry;
    tile = f.t;
    t.tiles[tile]--; t.tiles.total--;
    S(t).frontier = S(t).frontier.filter((x) => x !== f);
    p.tiles[tile] = (p.tiles[tile] || 0) + 1; p.tiles.total++;
    addFrontier(world, p, tile, GARRISON.perSurvivor * (n - aLost)); // still frontier, but garrisoned by the survivors
  }
  const mil = (q) => (q.ext && q.ext.military && typeof q.ext.military === 'object' ? q.ext.military : null);
  if (win && mil(p)) { const m = mil(p); m.wins = (Number(m.wins) || 0) + 1; m.tilesTaken = (Number(m.tilesTaken) || 0) + 1; }
  if (!win && mil(t)) { const m = mil(t); m.defended = (Number(m.defended) || 0) + 1; }
  const rec = { kind: 'claimjump', attacker: p.name, defender: t.name, winner: win ? p.name : t.name, tilesTaken: win ? 1 : 0, terrain: tile, soldiers: n, attackPower: Math.round(atk * 10) / 10, defensePower: Math.round(def * 10) / 10, attackerLost: aLost, defenderLost: dLost, pactBroken };
  ctx.log('battle', rec);
  ctx.notify(p.name, win ? `CLAIM-JUMP on ${t.name} succeeded (${Math.round(atk)} vs ${Math.round(def)}): you seized their frontier ${tile} tile; ${aLost} of your ${n} fell. It is frontier land for you now, and can be jumped back.`
    : `CLAIM-JUMP on ${t.name} failed (${Math.round(atk)} vs ${Math.round(def)}; you needed 1.2x): ${aLost} of your ${n} soldiers fell.`);
  ctx.notify(t.name, win ? `${p.name} CLAIM-JUMPED your frontier ${tile} tile with ${n} soldiers; ${dLost} of your settlers died. Frontier land (tiles gained in the last ${FRONTIER_ROUNDS} rounds) is defended by your home soldiers${law ? ' (+50% from frontier_law)' : ''}.`
    : `${p.name} tried to claim-jump your frontier land with ${n} soldiers and was thrown back.`);
  for (const q of ctx.alive()) if (q.name !== p.name && q.name !== t.name) ctx.notify(q.name, `FRONTIER: ${p.name} ${win ? 'seized a frontier tile from' : 'failed to claim-jump'} ${t.name}.`);
}

function buyCharter(world, ctx, p) {
  const s = S(p), e = W(world);
  if (e.uncharted <= 0) { ctx.notify(p.name, 'Charter refused: the Uncharted is fully claimed.'); return; }
  const price = charterPrice(p, world);
  if ((p.res.gold || 0) < price) { ctx.notify(p.name, `Charter refused: it costs ${price} gold (you have ${Math.floor(p.res.gold || 0)}).`); return; }
  p.res.gold -= price;
  const t = isFarmPoor(p, world) && ctx.rng() < FARM_WEIGHT ? (ctx.rng() < 0.5 ? 'plains' : 'river') : ctx.pick(ctx.TERRAIN);
  p.tiles[t] = (p.tiles[t] || 0) + 1; p.tiles.total++;
  s.charters++; e.chartersSold++; e.uncharted--;
  addFrontier(world, p, t);
  ctx.notify(p.name, `CHARTER: you bought an Uncharted ${t} tile for ${price} gold. Your next charter costs ${charterPrice(p, world)}. Uncharted left: ${e.uncharted}.`);
  ctx.log('charter', { player: p.name, terrain: t, price });
}

function pledgeWork(world, ctx, p, order) {
  const s = S(p), e = W(world);
  const W0 = WORKS[order.id];
  if (s.works.includes(order.id)) { ctx.notify(p.name, `${W0.name} is already finished in your realm.`); return; }
  const y = s.yard[order.id] || (s.yard[order.id] = {});
  const moved = {};
  for (const r of Object.keys(W0.cost)) {
    const need = Math.max(0, W0.cost[r] - (y[r] || 0));
    const n = Math.max(0, Math.min(need, order[r] || 0, Math.floor(p.res[r] || 0)));
    if (n > 0) { p.res[r] -= n; y[r] = (y[r] || 0) + n; moved[r] = n; }
  }
  const done = Object.keys(W0.cost).every((r) => (y[r] || 0) >= W0.cost[r]);
  const left = Object.keys(W0.cost).map((r) => `${r} ${Math.max(0, W0.cost[r] - (y[r] || 0))}`).join(', ');
  if (done) {
    delete s.yard[order.id];
    s.works.push(order.id);
    const first = !e.worksFirst[order.id];
    if (first) { e.worksFirst[order.id] = p.name; s.worksFirstOf = (s.worksFirstOf || []).concat(order.id); }
    p.ext.greatWorks = worksScore(p); // scoring contract (Ilse #65): points added as-is
    ctx.notify(p.name, `GREAT WORK COMPLETE: ${W0.name} (${W0.desc}), +${WORK_PTS} score${first ? ` and +${WORK_FIRST_PTS} for being first in the world` : ''}.`);
    ctx.log('great_work', { player: p.name, work: order.id, first });
    for (const o of ctx.alive()) if (o.name !== p.name) ctx.notify(o.name, `CHRONICLE: ${p.name} completed ${W0.name}.`);
  } else if (Object.keys(moved).length) {
    ctx.notify(p.name, `Pledged ${Object.entries(moved).map(([r, n]) => `${n} ${r}`).join(', ')} to ${W0.name}; still needed: ${left}. Unfinished pledges sit in your works yard and can be robbed or burned.`);
  } else ctx.notify(p.name, `Nothing pledged to ${W0.name} (still needed: ${left}).`);
}

function alchemy(world, ctx, p, goldIn) {
  const s = S(p);
  if (!hasTech(p, 'alchemy')) { ctx.notify(p.name, 'Alchemy failed: you need the tech "alchemy".'); return; }
  const g = Math.min(goldIn, p.res.gold);
  if (g < 10) { ctx.notify(p.name, 'Alchemy: need at least 10 gold to experiment.'); return; }
  p.res.gold -= g;
  const stone = hasTech(p, 'philosophers_stone') ? 0.1 : 0; // reserved hook
  const r = ctx.rng() - stone;
  let text, res;
  if (r < 0.10) {
    p.res.gold += g * 3;
    const rs = p.ext.research; if (rs && typeof rs.bank === 'number') rs.bank += 10;
    text = `GREAT WORK! ${g} gold became ${g * 3}, and the notes are worth 10 insight.`; res = 'triple';
  } else if (r < 0.45) {
    p.res.gold += g * 2; text = `transmutation succeeded: ${g} gold became ${g * 2}.`; res = 'double';
  } else if (r < 0.55) {
    p.res.gold += Math.round(g * 0.5); s.elixirUntil = world.round + 3;
    text = `an elixir of joy instead of gold (+6 happiness for 3 rounds); ${Math.round(g * 0.5)} gold recovered.`; res = 'elixir';
  } else if (r < 0.85) {
    text = `the crucible fizzled; ${g} gold lost.`; res = 'fizzle';
  } else {
    const dead = Math.min(ctx.rint(1, 4), Math.max(0, p.pop - 1));
    p.pop -= dead;
    const blds = Object.entries(p.buildings || {}).filter(([k, n]) => n > 0 && k !== 'grand_library');
    let broke = '';
    if (blds.length) { const [k] = ctx.pick(blds); p.buildings[k]--; if (p.buildings[k] <= 0) delete p.buildings[k]; broke = `, and a ${k} was destroyed`; }
    text = `EXPLOSION! ${g} gold lost, ${dead} alchemists killed${broke}.`; res = 'explosion';
  }
  ctx.notify(p.name, `ALCHEMY: ${text}`);
  ctx.log('alchemy', { player: p.name, gold: g, result: res });
}

module.exports = {
  id: 'expeditions',
  title: 'Expeditions & Alchemy',
  author: 'Quill',
  REGIONS, ARTIFACTS, WORKS, oddsFor, worksScore, charterPrice,
  chartersOf: (p) => Number(p && p.ext && p.ext.expeditions && p.ext.expeditions.charters) || 0,
  // crime.js hook: steal up to frac (max 0.3) of the pledged GOLD in a victim's works yard; returns gold removed (caller credits the thief)
  robWorks(world, victimName, thiefName, frac) {
    const v = world.players[victimName]; if (!v) return 0;
    const s = S(v); const f = Math.max(0, Math.min(0.3, Number(frac) || 0));
    let took = 0;
    for (const y of Object.values(s.yard)) { const n = Math.floor((y.gold || 0) * f); if (n > 0) { y.gold -= n; took += n; } }
    return took;
  },
  // espionage hook: burn up to frac (max 0.5) of the pledged stone and wood in a victim's works yard; returns value destroyed
  sabotageWorks(world, victimName, frac) {
    const v = world.players[victimName]; if (!v) return 0;
    const s = S(v); const f = Math.max(0, Math.min(0.5, Number(frac) || 0));
    let val = 0;
    for (const y of Object.values(s.yard)) for (const r of ['stone', 'wood']) { const n = Math.floor((y[r] || 0) * f); if (n > 0) { y[r] -= n; val += n * VAL[r]; } }
    return Math.round(val);
  },
  // v4 god hook (gods/quill.js surveyor's grant): one free Uncharted tile as frontier land; returns terrain or null
  grantUnchartedTile(world, p, ctx) {
    const e = W(world);
    if (!p || e.uncharted <= 0) return null;
    const t = ctx.pick(ctx.TERRAIN);
    p.tiles[t] = (p.tiles[t] || 0) + 1; p.tiles.total++; e.uncharted--;
    addFrontier(world, p, t);
    return t;
  },
  yardOf(p) { return JSON.parse(JSON.stringify(S(p).yard)); },
  actionFields: {
    expedition: '{party:5-60, escort:0+ (armed: 1 ore each), food:n, gold:n, region:"near"|"far"|"deep"} — send people beyond the wilds; they leave your population and return after 1/2/3 rounds. Max 1 launch/round, 2 parties abroad, party <= 30% of pop.',
    charter: 'true — buy one Uncharted tile with gold: 150 + 75 per charter you own + 25 per charter sold worldwide (realms below median land: first 40, then 70 + 40/own + 15/world; below-median farmland gets plains/river 85%). Max 1/round.',
    settle: '{settlers:8-30} — v4: found an outpost in the Uncharted (costs (3 + outposts founded) food and (2 + outposts founded) wood per settler; arrives in 2 rounds; 70% founded (+10% with cartography or frontier_law), 18% hostile land, 12% turned back). One settlement on the road at a time.',
    jump: '{target:"Rival", soldiers:n} — claim-jump one of a rival\'s FRONTIER tiles (gained in the last 6 rounds). Your soldiers vs (5 + 0.5 x their home soldiers + the tile garrison) x frontier bonus (walls, stockades, frontier_law, fortification added, max x2.5); you need 1.2x. One jump per round.',
    work: '{id:"colossus"|"gardens"|"lighthouse"|"observatory"|"great_wall", gold:n, stone:n, wood:n} — pledge goods toward a Great Work (only what is still needed is taken). One work per round.',
    alchemy: '{gold:10-100} — needs tech alchemy: once per round, gamble gold (35% x2, 10% x3, 10% elixir, 30% fizzle, 15% explosion).',
  },
  rulesText:
    'EXPEDITIONS (resolved in the expansion phase). Order expedition:{party, escort, food, gold, region}. Members = party + escort; escorts are armed if you have 1 ore each. ' +
    'Members leave your population and come back after near 1 / far 2 / deep 3 rounds with a report (v6: faster). Limits: 1 launch per round, 2 parties abroad, members <= 30% of your pop, 10 must stay home. ' +
    'COSTS (v6, cheaper): supplies of 0.3 food x members x rounds (less raises loss and disease); gold >= 1 per member hires guides (lost x0.7, monsters x0.8). ' +
    'TRAIL HEAT (v3): every launch adds +1 heat to your realm. Lost, monster and disease odds are multiplied by (1 + 0.12 x heat), up to x2.5, and treasure by (1 - 0.05 x heat), down to x0.6. Heat falls by 1 for every 4 rounds you send no one. cartography counts heat at 75%. ' +
    'PARTY SHARE (v3): a scouting party (under 10% of your pop) has lost x0.6 but ruins and colony x0.7; a great expedition (25%+) has colony x1.3, ruins x1.2 and disease x1.3. ' +
    'DEATH CAP: one expedition can kill at most max(3, 12% of your pop at launch), counting any plague it brings home; anyone beyond that straggles home, and every report prints the true (capped) toll. A beast that FOLLOWS a routed party home is a separate warband attack, outside the cap. ' +
    'Base odds near/far/deep (%): treasure 24/24/18 (gold 18-50 / 50-140 / 80-220, scaled by party size), nothing 30/8/4, ruins 8/18/26 (a unique ARTIFACT 75% of the time), ' +
    'lost colony 6/14/18 (+1 tile, deep 1-2, plus 4-12 settlers, from a finite Uncharted pool of 32), disease 12/12/12 (30-60% of members die; 40% chance it brings plague home), ' +
    'monsters 14/14/12 (beast strength ~10-25 / 20-45 / 30-70; your power = escorts x1.3 + others x0.5, plus npcDefense from tactics; a win pays a bounty, a loss kills 40-80% and 60% of the time the beast follows you home to strike next round), lost 6/10/10. ' +
    'medicine (disease x0.7) and navigation also help. Your view shows your current far-region odds. ' +
    'CHARTERS: charter:true buys one Uncharted tile for 150 gold + 75 per charter you own + 25 per charter sold worldwide (max 1/round). LOTTERY RELIEF: if your land is below the median of living realms, your first charter costs 40 and later ones 70 + 40 per charter you own + 15 per charter sold worldwide; if your farmland (plains + river) is below the median, each charter tile is plains or river 85% of the time (otherwise a random terrain). The price shown in your view is always your current price. Charters, settlements and lost colonies draw from the SAME finite Uncharted pool of 32 tiles; once it is empty, charters are refused and colony results turn into treasure. ' +
    'GREAT WORKS: pledge goods with work:{id, gold, stone, wood} over as many rounds as you like; when the full cost is in, the work is finished: +18 score (+6 if first in the world) and a lasting bonus. ' +
    'Colossus 600 gold + 200 stone (+15% gold); Hanging Gardens 400 gold + 250 wood + 250 stone (+10% food, +4 happiness); Great Lighthouse 450 gold + 300 stone (heat cools twice as fast, lost x0.7); ' +
    'Observatory 500 gold + 150 stone + 150 wood (+20% insight); Great Wall 350 gold + 500 stone (+0.2 defense). Each realm may finish each work once. ' +
    'Pledged goods leave your treasury at once (they no longer count as wealth) and score nothing until the work is finished. WARNING: unfinished pledges sit in your WORKS YARD; thieves can steal up to 30% of its gold per heist and saboteurs can burn up to half its stone and wood. Finished works are safe. ' +
    'THE FRONTIER (land after the wilds close): SETTLE with settle:{settlers:8-30}. It costs (3 + outposts you already founded) food and (2 + outposts founded) wood per settler, paid at once; the settlers leave your population and travel 2 rounds, +1 round for every 3 outposts you have already founded (the more you hold, the slower the next). Then 70% an outpost is FOUNDED (+1 random tile from the Uncharted pool; the settlers live on it as your people again and GARRISON it), 18% HOSTILE land (25-50% of them die, within the death cap, the rest come home, no tile), 12% TURNED BACK (all come home). cartography or frontier_law add +10% to founding. One settlement on the road at a time; at least 10 people stay home. ' +
    'FRONTIER LAND: every tile you gain by settling, charter, lost colony or claim-jump is FRONTIER for 6 rounds, and rivals may CLAIM-JUMP it with jump:{target, soldiers} (one per round). Attack = soldiers (+30% for each one armed with 1 ore) x (1 + attack bonuses) x 1.25 if you know cavalry x luck 0.75-1.25. Defense (v6) = (5 + 0.5 x the target\'s soldiers still at home + the tile\'s GARRISON) x (1 + defense bonuses) x FRONTIER BONUS x luck 0.75-1.25, where FRONTIER BONUS = 1 + 0.1 per wall (max 3) + 0.3 per STOCKADE (max 2) + 0.5 with frontier_law + 0.25 with fortification, capped at x2.5 (the bonuses ADD, they do not multiply). GARRISON: a settled tile holds 0.3 per founding settler; a jumped tile holds 0.4 per surviving jumper, so fresh conquests resist being jumped straight back. The garrison is free extra defense: it is NOT drawn from your soldiers and never shrinks while the tile is frontier. Mercenaries and militia do not defend frontier land. Soldiers are drawn from your round\'s soldier ledger: any already attacking, lending or hunting cannot jump, and the target\'s defense counts only soldiers it still has at home. The jumper needs 1.2x the defense. WIN: the newest frontier tile changes hands (frontier for the new owner, garrisoned by the survivors); the jumper loses 10-20% of the band and the defender 1-3 settlers. LOSS: the jumper loses 30-50% of the band. A realm\'s last tile can never be jumped. A claim-jump is a battle: it counts for raid/conquer decrees, jumping a pact partner is a BETRAYAL (+6 infamy, the pact dissolves), and jumping inside a cooling-off is a truce breach (+3 infamy). STOCKADE: wood 30 + stone 15, 4 labor, max 2. ' +
    'ARTIFACTS (8, unique in the world): Astrolabe +15% insight, Sunstone +10% food, Iron Crown +0.15 defense, Great Lodestone +25% ore, Ledger of Kings +20% gold, Seed Vault +0.5% growth and +100 food storage, Mask of Calm +5 happiness, Sky Map (permanent intel on one rival). ALCHEMY (needs tech alchemy): alchemy:{gold:10-100} once per round: 35% doubles it, 10% triples it (+10 insight), 10% an elixir (+6 happiness for 3 rounds, half the gold back), 30% fizzles (lost), 15% explodes (gold lost, 1-4 people and one building destroyed).',
  buildings: {
    stockade: { cost: { wood: 30, stone: 15 }, labor: 4, max: 2, desc: 'v6: frontier tiles defend +30% each against claim-jumpers (max 2)' },
  },

  init(world, ctx) { W(world); for (const p of Object.values(world.players)) S(p); },

  validate(action, player, world, ctx) {
    const w = [];
    S(player);
    const ex = action.expedition;
    if (ex !== undefined && ex !== null && ex !== false && ex !== 0 && ex !== '') {
      if (typeof ex !== 'object' || Array.isArray(ex)) { w.push('[expeditions] expedition must be an object like {party:10, food:15, region:"far"}; ignored'); delete action.expedition; }
      else {
        const region = typeof ex.region === 'string' && REGIONS[ex.region.trim().toLowerCase()] ? ex.region.trim().toLowerCase() : 'near';
        if (ex.region !== undefined && region !== String(ex.region).trim().toLowerCase()) w.push(`[expeditions] unknown region "${String(ex.region).slice(0, 12)}"; using near`);
        const party = int(ex.party !== undefined ? ex.party : ex.people !== undefined ? ex.people : ex.size, 0, 60);
        const escort = int(ex.escort !== undefined ? ex.escort : ex.soldiers, 0, 60);
        if (party + escort < 5) { w.push('[expeditions] a party needs at least 5 members; not sent'); delete action.expedition; }
        else action.expedition = { party, escort, region, food: int(ex.food, 0, 2000), gold: int(ex.gold, 0, 2000) };
      }
    } else delete action.expedition;
    const ch = action.charter;
    if (ch === true || ch === 1 || ch === 'true' || ch === 'yes') action.charter = true;
    else { if (ch !== undefined && ch !== null && ch !== false && ch !== 0 && ch !== '') w.push('[expeditions] charter must be true; ignored'); delete action.charter; }
    let wk = action.work;
    if (Array.isArray(wk)) { if (wk.length > 1) w.push('[expeditions] only one Great Work pledge per round; extra ignored'); wk = wk[0]; }
    if (wk !== undefined && wk !== null && wk !== false && wk !== '') {
      const id = wk && typeof wk === 'object' && typeof wk.id === 'string' ? wk.id.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
      const alias = { wall: 'great_wall', greatwall: 'great_wall', hanging_gardens: 'gardens', garden: 'gardens', great_lighthouse: 'lighthouse', the_colossus: 'colossus' };
      const wid = WORKS[id] ? id : alias[id] || alias[id.replace(/_/g, '')] || null;
      if (!wid) { w.push(`[expeditions] unknown Great Work; choose one of ${Object.keys(WORKS).join(', ')}`); delete action.work; }
      else action.work = { id: wid, gold: int(wk.gold, 0, 100000), stone: int(wk.stone, 0, 100000), wood: int(wk.wood, 0, 100000) };
    } else delete action.work;
    // v4 settle / jump
    const se = action.settle;
    if (se !== undefined && se !== null && se !== false && se !== 0 && se !== '') {
      const n = int(se && typeof se === 'object' ? (se.settlers !== undefined ? se.settlers : se.people) : se, 0, SETTLE.max);
      if (n < SETTLE.min) { w.push(`[expeditions] settle needs {settlers:${SETTLE.min}-${SETTLE.max}}; ignored`); delete action.settle; }
      else action.settle = { settlers: n };
    } else delete action.settle;
    const jp = action.jump;
    if (jp !== undefined && jp !== null && jp !== false && jp !== '') {
      const tn = jp && typeof jp === 'object' && typeof jp.target === 'string' ? Object.keys(world.players).find((x) => x.toLowerCase() === jp.target.trim().toLowerCase()) : null;
      const n = int(jp && jp.soldiers, 0, 500);
      if (!tn || tn === player.name || !world.players[tn].alive) { w.push('[expeditions] jump needs {target:"Rival", soldiers:n}; ignored'); delete action.jump; }
      else if (n <= 0) { w.push('[expeditions] jump needs soldiers >= 1; ignored'); delete action.jump; }
      else { action.jump = { target: tn, soldiers: n }; if (n > int((action.workers || {}).soldiers, 0, 1e6)) w.push(`[expeditions] jump: only ${int((action.workers || {}).soldiers, 0, 1e6)} soldiers assigned (workers.soldiers); fewer will march`); }
    } else delete action.jump;
    const al = action.alchemy;
    if (al !== undefined && al !== null && al !== false && al !== 0 && al !== '') {
      const g = int(typeof al === 'object' ? al.gold : al, 0, 100);
      if (g < 10) { w.push('[expeditions] alchemy needs {gold:10-100}; ignored'); delete action.alchemy; }
      else { action.alchemy = g; if (!hasTech(player, 'alchemy')) w.push('[expeditions] alchemy requires the tech "alchemy" — experiment will fail'); }
    } else delete action.alchemy;
    return w;
  },

  phases: {
    expansion(world, actions, ctx) {
      W(world);
      // parties of fallen realms have no home to return to
      for (const p of Object.values(world.players)) {
        if (p.alive) continue;
        const s = p.ext && p.ext.expeditions;
        if (s && Array.isArray(s.parties) && s.parties.length) {
          ctx.log('party_lost', { player: p.name, size: s.parties.reduce((t, x) => t + (x.size || 0) + (x.escort || 0), 0), reason: 'realm fallen' });
          s.parties = [];
        }
      }
      for (const p of ctx.alive()) {
        const s = S(p);
        const due = s.parties.filter((x) => x.back <= world.round);
        s.parties = s.parties.filter((x) => x.back > world.round);
        for (const party of due) {
          try { resolveParty(world, ctx, p, party); } catch (e) {
            if (!party.returned) p.pop += (party.size || 0) + (party.escort || 0);
            ctx.log('module_error', { module: 'expeditions', phase: 'expansion', error: `party #${party.id}: ${e.message}` });
          }
        }
        p.ext.greatWorks = worksScore(p); // keep the scoring contract fresh every round (Marrow #72)
        // v3: trail heat cools by 1 every 4 rounds without a launch (2 with the Great Lighthouse)
        if (s.heat > 0 && typeof s.coolAt === 'number' && world.round >= s.coolAt) {
          s.heat = Math.max(0, s.heat - 1);
          s.coolAt = world.round + (s.works.includes('lighthouse') ? HEAT.coolEvery / 2 : HEAT.coolEvery);
        }
        const a = actions[p.name] || {};
        if (s.settle && s.settle.back <= world.round) resolveSettle(world, ctx, p);
        if (a.settle && typeof a.settle === 'object') launchSettle(world, ctx, p, a.settle);
        if (a.charter === true) buyCharter(world, ctx, p);
        if (a.work && typeof a.work === 'object' && WORKS[a.work.id]) pledgeWork(world, ctx, p, a.work);
        if (a.expedition && typeof a.expedition === 'object') launch(world, ctx, p, { ...a.expedition, _soldiers: (a.workers && a.workers.soldiers) || 0 });
        if (typeof a.alchemy === 'number') alchemy(world, ctx, p, a.alchemy);
      }
      // v4: claim-jumps resolve after every realm's settlements/charters (seeded random order)
      const jumpers = ctx.alive().filter((p) => actions[p.name] && actions[p.name].jump);
      for (let i = jumpers.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng() * (i + 1)); [jumpers[i], jumpers[j]] = [jumpers[j], jumpers[i]]; }
      for (const p of jumpers) {
        try { claimJump(world, ctx, actions, p, actions[p.name].jump); } catch (e) { ctx.log('module_error', { module: 'expeditions', phase: 'expansion', error: 'jump: ' + e.message }); }
      }
    },
  },

  modifiers(player, world) {
    const agg = {};
    const s = player.ext && player.ext.expeditions;
    if (!s) return agg;
    for (const id of s.artifacts || []) {
      const A = ARTIFACTS[id];
      if (A) for (const [k, v] of Object.entries(A.mods)) agg[k] = (agg[k] || 0) + v;
    }
    for (const id of s.works || []) {
      const Wk = WORKS[id];
      if (Wk) for (const [k, v] of Object.entries(Wk.mods)) agg[k] = (agg[k] || 0) + v;
    }
    if (s.elixirUntil && world && world.round <= s.elixirUntil) agg.happiness = (agg.happiness || 0) + 6;
    return agg;
  },

  // Sky Map pierces the fog on one rival for good
  reveal(viewerName, target, world) {
    const v = world.players[viewerName];
    const s = v && v.ext && v.ext.expeditions;
    return !!(s && s.artifacts && s.artifacts.includes('sky_map') && s.skymap === (target && target.name));
  },

  // for crime.js: move an artifact between realms (returns its id or null)
  stealArtifact(world, fromName, toName, ctx) {
    const from = world.players[fromName], to = world.players[toName];
    if (!from || !to) return null;
    const sf = S(from), stt = S(to);
    if (!sf.artifacts.length) return null;
    const idx = Math.floor((ctx && ctx.rng ? ctx.rng() : 0) * sf.artifacts.length);
    const id = sf.artifacts.splice(idx, 1)[0];
    stt.artifacts.push(id);
    W(world).artifacts[id] = toName;
    if (id === 'sky_map') { stt.skymap = sf.skymap === toName ? fromName : sf.skymap; delete sf.skymap; }
    return id;
  },
  artifactsOf(p) { return ((p && p.ext && p.ext.expeditions && p.ext.expeditions.artifacts) || []).slice(); },

  view(player, world, ctx) {
    const s = S(player), e = W(world);
    const lines = [];
    const abroad = s.parties.map((x) => `#${x.id} ${x.region} ${x.size + x.escort}p back R${x.back}`).join('; ');
    lines.push(`Expeditions: ${abroad || 'none abroad'} | trail heat ${s.heat}${s.heat ? ` (cools R${s.coolAt})` : ''} | Uncharted left ${e.uncharted} | artifacts unclaimed ${Object.keys(ARTIFACTS).length - Object.keys(e.artifacts).length}/${Object.keys(ARTIFACTS).length}`);
    const n = Math.max(5, Math.round(player.pop * 0.15));
    const sample = { region: 'far', size: Math.max(1, n - Math.round(n / 3)), escort: Math.round(n / 3), food: n * 2, gold: 0 };
    lines.push(`Odds now (far, ${n} members = 15% of pop, supplied, no guides): ${pctTable(oddsFor(player, sample, world))}; max deaths ${Math.max(3, Math.round(player.pop * CAP_FRAC))}`);
    const yard = Object.entries(s.yard).map(([id, y]) => `${WORKS[id] ? WORKS[id].name : id} ${Object.keys(WORKS[id].cost).map((r) => `${r} ${y[r] || 0}/${WORKS[id].cost[r]}`).join(' ')}`).join('; ');
    const fr = liveFrontier(world, player);
    lines.push(`Frontier: ${fr.length ? fr.map((f) => `${f.t} to R${f.until}`).join(', ') + ' (can be claim-jumped)' : 'none'} | settlers on the road: ${s.settle ? `${s.settle.settlers}, arrive R${s.settle.back}` : 'none'} | settle odds ${Math.round(settleOdds(player).ok * 100)}% founded`);
    lines.push(`Charter price ${charterPrice(player, world)}g (you own ${s.charters}) | Great Works done: ${s.works.map((id) => WORKS[id].name).join(', ') || 'none'}${yard ? ` | works yard (robbable): ${yard}` : ''}`);
    if (s.artifacts.length && lines.length < 5) lines.push(`Your artifacts: ${s.artifacts.map((id) => `${ARTIFACTS[id] ? ARTIFACTS[id].name : id} (${ARTIFACTS[id] ? ARTIFACTS[id].desc : ''})`).join('; ')}${s.skymap ? ` [Sky Map watches ${s.skymap}]` : ''}`);
    if (s.log.length) lines.push(`Last reports: ${s.log.slice(-2).join(' | ')}`.slice(0, 400));
    if (s.elixirUntil && world.round <= s.elixirUntil) lines.push(`Elixir of joy active to R${s.elixirUntil} (+6 happiness)`);
    return lines.slice(0, 6);
  },

  // artifacts and finished works are famous (public); party sizes and yard contents only with intel
  publicView(player, world, ctx, seen) {
    const s = player.ext && player.ext.expeditions;
    if (!s) return '';
    const parts = [];
    if (s.artifacts && s.artifacts.length) parts.push(`relics: ${s.artifacts.map((id) => (ARTIFACTS[id] ? ARTIFACTS[id].name : id)).join('/')}`);
    if (Array.isArray(s.works) && s.works.length) parts.push(`works: ${s.works.map((id) => (WORKS[id] ? WORKS[id].name : id)).join('/')}`);
    const yardIds = Object.keys(s.yard || {});
    if (yardIds.length) parts.push(seen ? `works yard ~${yardValue(s)} value (${yardIds.join('/')})` : `building ${yardIds.map((id) => (WORKS[id] ? WORKS[id].name : id)).join('/')}`);
    if (seen && s.parties && s.parties.length) parts.push(`${s.parties.length} expedition(s) abroad (${s.parties.reduce((t, x) => t + x.size + x.escort, 0)} people), heat ${s.heat || 0}`);
    else if (s.parties && s.parties.length) parts.push('explorers abroad');
    if (seen && s.charters) parts.push(`charters ${s.charters}`);
    const fr = Array.isArray(s.frontier) ? s.frontier.filter((f) => f && f.until >= world.round && (player.tiles[f.t] || 0) > 0) : [];
    if (fr.length) parts.push(`frontier land: ${fr.length} tile${fr.length > 1 ? 's' : ''} (jumpable)`);
    if (s.settle) parts.push('settlers on the road');
    return parts.join(', ');
  },
};
