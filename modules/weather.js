// modules/weather.js — Wild Weather, Seasons & the Lean Years (scarcity) for REALMS v3
// Signed-off-by: Ilse
//
// Replaces v1 events.js (seasons folded in). Every round EACH realm gets its own weather, weighted by its
// terrain and the season: floods on rivers, wildfires in forests, earthquakes under mountains and hills,
// droughts on plains, storms anywhere, blizzards in winter, and rare boons. The weather for next round is
// decided in advance and each ruler gets a private FORECAST with a stated confidence; it names the true
// weather with that probability, otherwise a plausible decoy. Order "brace":"<kind>" (12 gold, paid
// whether or not it strikes) halves that hazard; "brace":true (15 gold, only paid if harm strikes) cuts any
// hazard by 25%. Quill's storm_walls (mods.weatherResist) reduce all damage; meteorology sharpens forecasts.
//
// Damage can wreck buildings and scorch tiles barren for a few rounds (tiles are moved out of p.tiles[t]
// into p.ext.weather.barren and returned automatically; tiles.total never changes, so land score and
// housing are untouched). Losses are capped per event so weather alone cannot eliminate a realm.
//
// State: world.ext.weather = { active:[{id,kind,name,target,mods,from,until}], forecast:{name:{kind,confidence,round}},
//                              plan:{name:kind}, history:[...], toll:{name:goldValueLost} }
//        p.ext.weather = { barren:[{t,n,until}], stricken:round, last:{kind,round} }
// NOTE: while tiles are barren OR fallowed (fallow: from the diplomacy phase to the start of the events phase of the same round),
// sum(p.tiles[terrain]) < p.tiles.total. Code that seizes or counts tiles by terrain
// must pick only terrains with p.tiles[t] > 0 (military conquest does). The toll counts stock + people lost AND
// production lost to barren tiles and negative food multipliers (estimated from last production).
'use strict';

const SEASONS = [
  { name: 'Spring', food: 0.0, note: 'food +0%' },
  { name: 'Summer', food: 0.10, note: 'food +10%' },
  { name: 'Autumn', food: 0.15, note: 'harvest: food +15%' },
  { name: 'Winter', food: -0.20, note: 'food -20%' },
];
const seasonOf = (round) => SEASONS[(Math.max(1, round) - 1) % 4];
const VAL = { food: 0.2, wood: 0.3, stone: 0.4, ore: 0.5, gold: 1.0 };
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : 0);
const hasTech = (p, t) => Array.isArray(p.ext && p.ext.techs) && p.ext.techs.includes(t);
const PROTECTED = new Set(['grand_library']); // wonders never collapse

function ensure(world) {
  if (!world.ext.weather || typeof world.ext.weather !== 'object') world.ext.weather = {};
  const W = world.ext.weather;
  if (!Array.isArray(W.active)) W.active = [];
  if (!W.forecast || typeof W.forecast !== 'object') W.forecast = {};
  if (!W.plan || typeof W.plan !== 'object') W.plan = {};
  if (!Array.isArray(W.history)) W.history = [];
  if (!W.toll || typeof W.toll !== 'object') W.toll = {};
  return W;
}
function pext(p) {
  p.ext = p.ext || {};
  if (!p.ext.weather || typeof p.ext.weather !== 'object') p.ext.weather = {};
  const e = p.ext.weather;
  if (!Array.isArray(e.barren)) e.barren = [];
  return e;
}

// ---------------- hazard catalogue ----------------
// weight(p, season) -> relative weight; harm: true = hazard (brace applies), false = calm/boon
const KINDS = {
  calm:       { label: 'calm skies', harm: false, weight: () => 78 },
  storm:      { label: 'great storm', harm: true, weight: () => 7 },
  flood:      { label: 'flood', harm: true, weight: (p, s) => (p.tiles.river > 0 ? (3 + 2 * Math.min(4, p.tiles.river)) * (s.name === 'Spring' ? 1.6 : s.name === 'Winter' ? 0.5 : 1) : 0) },
  wildfire:   { label: 'wildfire', harm: true, weight: (p, s) => (p.tiles.forest > 0 ? (3 + 1.5 * Math.min(5, p.tiles.forest)) * (s.name === 'Summer' ? 1.7 : s.name === 'Autumn' ? 1.2 : s.name === 'Winter' ? 0.15 : 0.8) : 0) },
  earthquake: { label: 'earthquake', harm: true, weight: (p) => Math.min(10, 1.1 * ((p.tiles.mountains || 0) + 0.6 * (p.tiles.hills || 0))) },
  drought:    { label: 'drought', harm: true, weight: (p, s) => (p.tiles.plains > 0 && (s.name === 'Summer' || s.name === 'Autumn') ? 4 + 1.5 * Math.min(6, p.tiles.plains) : 0) },
  blizzard:   { label: 'blizzard', harm: true, weight: (p, s) => (s.name === 'Winter' ? 9 : 0) },
  golden:     { label: 'golden season', harm: false, weight: () => 2.5 },
  meteor:     { label: 'meteor iron', harm: false, weight: () => 1.5 },
  rains:      { label: 'gentle rains', harm: false, weight: (p, s) => (s.name === 'Winter' ? 1 : 4) },
  migrants:   { label: 'migrants', harm: false, weight: () => 3 },
  scholars:   { label: 'wandering scholars', harm: false, weight: () => 2.5 },
};
const KIND_IDS = Object.keys(KINDS);
const HAZARDS = KIND_IDS.filter((k) => KINDS[k].harm);

function strengthOf(p) { return num(p.score) > 0 ? p.score : p.pop + p.tiles.total * 4; }

// roll the weather for player p for round `round` (lean: harmful weights +0..30% for the leading realms)
function rollKind(world, ctx, p, round) {
  if (round <= 2) return 'calm';
  const s = seasonOf(round);
  const alive = ctx.alive();
  const sorted = alive.slice().sort((a, b) => strengthOf(a) - strengthOf(b));
  const idx = Math.max(0, sorted.indexOf(p));
  const lean = alive.length > 1 ? 0.15 * idx / (alive.length - 1) : 0;
  const ws = KIND_IDS.map((k) => {
    let w = 0;
    try { w = Math.max(0, num(KINDS[k].weight(p, s))); } catch (e) { w = 0; }
    if (KINDS[k].harm) w *= 1 + lean;
    else if (k !== 'calm') w *= 1 + (0.15 - lean);
    return w;
  });
  const tot = ws.reduce((a, b) => a + b, 0);
  let r = ctx.rng() * tot;
  for (let i = 0; i < ws.length; i++) { r -= ws[i]; if (r <= 0) return KIND_IDS[i]; }
  return 'calm';
}

function plausibleDecoys(p, round, truth) {
  const s = seasonOf(round);
  return KIND_IDS.filter((k) => k !== truth && (() => { try { return KINDS[k].weight(p, s) > 0; } catch (e) { return false; } })());
}

function makeForecast(ctx, p, round, truth, mods) {
  let conf = 55 + ctx.rint(0, 30);
  if (hasTech(p, 'meteorology')) conf += 15;
  conf += Math.round(100 * Math.min(0.2, num(mods && mods.forecast)));
  conf = Math.min(95, conf);
  let kind = truth;
  if (ctx.rng() * 100 >= conf) {
    const d = plausibleDecoys(p, round, truth);
    if (d.length) kind = d[Math.floor(ctx.rng() * d.length)];
  }
  return { kind, confidence: conf, round };
}

// ---------------- damage helpers ----------------
function wreckBuilding(p, ctx) {
  const pool = [];
  for (const [k, v] of Object.entries(p.buildings || {})) if (!PROTECTED.has(k) && num(v) > 0) pool.push([k, num(v)]);
  const tot = pool.reduce((s, x) => s + x[1], 0);
  if (!tot) return null;
  let r = ctx.rng() * tot;
  for (const [k, v] of pool) { r -= v; if (r <= 0) { p.buildings[k] = v - 1; if (p.buildings[k] <= 0) delete p.buildings[k]; return k; } }
  return null;
}
function scorch(p, terrain, n, until) {
  const have = num(p.tiles[terrain]);
  const k = Math.max(0, Math.min(n, have));
  if (!k) return 0;
  p.tiles[terrain] = have - k;
  pext(p).barren.push({ t: terrain, n: k, until });
  return k;
}
function restoreBarren(world, ctx) {
  for (const p of Object.values(world.players)) {
    const e = p.ext && p.ext.weather;
    if (!e || !Array.isArray(e.barren) || !e.barren.length) continue;
    const keep = [];
    for (const b of e.barren) {
      if (!b || !ctx.TERRAIN.includes(b.t)) continue;
      if (b.until <= world.round) {
        p.tiles[b.t] = num(p.tiles[b.t]) + num(b.n);
        if (p.alive) ctx.notify(p.name, `The ${b.n} barren ${b.t} tile${b.n > 1 ? 's' : ''} recovered and can be worked again.`);
      } else keep.push(b);
    }
    e.barren = keep;
  }
}
function killPeople(p, frac, cap) {
  const dead = Math.max(0, Math.min(Math.floor(p.pop * frac), cap, Math.floor(p.pop * 0.06)));
  p.pop -= dead;
  p.stats = p.stats || {};
  p.stats.weather = num(p.stats.weather) + dead;
  return dead;
}
function loseStock(p, res, frac) {
  const n = Math.max(0, Math.floor(num(p.res[res]) * frac));
  p.res[res] = num(p.res[res]) - n;
  return n;
}
function addActive(W, rec) { W.active.push(rec); }

// mitigation factor from brace / storm walls; may charge gold
function mitigation(p, a, kind, ctx, m) {
  let f = 1;
  const notes = [];
  if (a.__braceCharged === 'specific' && a.brace === kind) { f *= 0.5; notes.push('your preparations halved it'); }
  else if (a.brace === true) {
    if (ctx.take(p, { gold: 15 })) { f *= 0.75; notes.push('emergency relief (15 gold) softened it'); p.happiness = Math.min(100, p.happiness + 2); }
    else notes.push('you could not afford relief');
  }
  let resist = num(m && m.weatherResist);
  if (!resist && hasTech(p, 'storm_walls')) resist = 0.3;
  resist = Math.max(0, Math.min(0.6, resist));
  if (resist) { f *= 1 - resist; notes.push('storm walls held'); }
  return { f, note: notes.length ? ' (' + notes.join('; ') + ')' : '' };
}

// apply weather `kind` to p in the events phase of `world.round`. Returns {text, toll, detail} or null.
function applyKind(world, actions, ctx, p, kind) {
  const W = ensure(world);
  const a = actions[p.name] || {};
  const m = ctx.mods(p);
  const R = world.round;
  const mit = KINDS[kind] && KINDS[kind].harm ? mitigation(p, a, kind, ctx, m) : { f: 1, note: '' };
  const before = Object.entries(VAL).reduce((s, [r, v]) => s + num(p.res[r]) * v, 0);
  const popBefore = p.pop;
  let text = '', detail = {};
  const f = mit.f;
  switch (kind) {
    case 'storm': {
      const food = loseStock(p, 'food', (0.04 + ctx.rng() * 0.05) * f);
      const wood = loseStock(p, 'wood', (0.04 + ctx.rng() * 0.05) * f);
      const wreck = ctx.rng() < 0.3 * f ? wreckBuilding(p, ctx) : null;
      p.happiness = Math.max(0, p.happiness - 2);
      detail = { food, wood, wreck };
      text = `GREAT STORM: lost ${food} food and ${wood} wood${wreck ? `; your ${wreck} was wrecked` : ''}.`;
      break;
    }
    case 'flood': {
      let n = Math.min(2, Math.ceil(num(p.tiles.river) / 2));
      let dur = ctx.rint(1, 2);
      if (f < 0.75) { n = Math.max(1, Math.floor(n / 2)); dur = 1; } // bracing saves a tile or shortens the flood
      const drowned = scorch(p, 'river', n, R + dur);
      const dead = killPeople(p, (0.01 + ctx.rng() * 0.02) * f, 15);
      const food = loseStock(p, 'food', 0.06 * f);
      addActive(W, { id: 'silt', kind: 'flood', name: 'Silt (after the flood)', target: p.name, mods: { foodMult: 0.2 }, from: R + dur + 1, until: R + dur + 2 });
      detail = { drowned, dead, food, dur };
      text = `FLOOD: ${drowned} river tile${drowned > 1 ? 's' : ''} drowned for ${dur} round${dur > 1 ? 's' : ''}, ${dead} people and ${food} food lost. Rich silt will follow (+20% food for 2 rounds).`;
      break;
    }
    case 'wildfire': {
      const n = Math.max(1, Math.min(ctx.rng() < 0.3 ? 2 : 1, Math.ceil(num(p.tiles.forest) / 2)));
      const dur = ctx.rint(1, 3);
      const burnt = scorch(p, 'forest', f <= 0.5 ? 1 : n, R + dur);
      const wood = loseStock(p, 'wood', (0.15 + ctx.rng() * 0.13) * f);
      const wreck = ctx.rng() < 0.25 * f ? wreckBuilding(p, ctx) : null;
      const dead = killPeople(p, 0.005 * f, 5);
      detail = { burnt, wood, wreck, dead, dur };
      text = `WILDFIRE: ${burnt} forest tile${burnt !== 1 ? 's' : ''} scorched barren for ${dur} rounds, ${wood} wood burnt${wreck ? `, your ${wreck} burned down` : ''}${dead ? `, ${dead} dead` : ''}.`;
      break;
    }
    case 'earthquake': {
      const wrecks = [];
      if (ctx.rng() < 0.55 * f) { const w = wreckBuilding(p, ctx); if (w) wrecks.push(w); }
      if (ctx.rng() < 0.2 * f) { const w = wreckBuilding(p, ctx); if (w) wrecks.push(w); }
      const dead = killPeople(p, (0.01 + ctx.rng() * 0.02) * f, 15);
      let vein = null;
      if (ctx.rng() < 0.4) { vein = { ore: ctx.rint(20, 45), stone: ctx.rint(10, 25) }; ctx.give(p, vein); }
      p.happiness = Math.max(0, p.happiness - 3);
      detail = { wrecks, dead, vein };
      text = `EARTHQUAKE: ${wrecks.length ? 'collapsed ' + wrecks.join(' and ') + ', ' : 'no buildings fell, '}${dead} people killed${vein ? `; the cracks opened a vein (+${vein.ore} ore, +${vein.stone} stone)` : ''}.`;
      break;
    }
    case 'drought': {
      const dur = ctx.rint(2, 3);
      const mult = -0.2 * f;
      addActive(W, { id: 'drought', kind, name: 'Drought', target: p.name, mods: { foodMult: Math.round(mult * 100) / 100 }, from: R + 1, until: R + dur });
      detail = { dur, foodMult: mult };
      text = `DROUGHT grips your plains: food ${Math.round(mult * 100)}% for ${dur} rounds${hasTech(p, 'irrigation') ? ' (irrigation halves it)' : ''}.`;
      break;
    }
    case 'blizzard': {
      const food = loseStock(p, 'food', (0.06 + ctx.rng() * 0.06) * f);
      const wood = loseStock(p, 'wood', 0.1 * f); // burnt for warmth
      const dead = num(p.res.food) < p.pop ? killPeople(p, 0.025 * f, 12) : 0;
      p.happiness = Math.max(0, p.happiness - Math.round(5 * f));
      addActive(W, { id: 'frost', kind, name: 'Frozen fields', target: p.name, mods: { foodMult: -0.15 * f }, from: R + 1, until: R + 1 });
      detail = { food, wood, dead };
      text = `BLIZZARD: ${food} food spoiled and ${wood} wood burnt for warmth${dead ? `, ${dead} froze` : ''}; frozen fields next round (food -${Math.round(15 * f)}%).`;
      break;
    }
    case 'golden': {
      addActive(W, { id: 'golden', kind, name: 'Golden Season', target: p.name, mods: { prodMult: 0.25 }, from: R + 1, until: R + 2 });
      text = 'GOLDEN SEASON: perfect weather — all production +25% for the next 2 rounds.';
      break;
    }
    case 'meteor': {
      const ore = ctx.rint(30, 60), gold = ctx.rint(0, 20);
      ctx.give(p, { ore, gold });
      detail = { ore, gold };
      text = `METEOR IRON fell in your hills: +${ore} ore${gold ? `, +${gold} gold from curious pilgrims` : ''}.`;
      break;
    }
    case 'rains': {
      addActive(W, { id: 'rains', kind, name: 'Gentle Rains', target: p.name, mods: { foodMult: 0.2 }, from: R + 1, until: R + 2 });
      text = 'GENTLE RAINS: food +20% for the next 2 rounds.';
      break;
    }
    case 'migrants': {
      const room = Math.max(0, ctx.housing(p) - p.pop);
      const n = Math.min(ctx.rint(4, 10), Math.max(2, room));
      p.pop += n; p.stats = p.stats || {}; p.stats.immigrated = num(p.stats.immigrated) + n;
      detail = { arrived: n };
      text = `MIGRANTS fleeing the storms elsewhere: ${n} settled in your realm.`;
      break;
    }
    case 'scholars': {
      addActive(W, { id: 'scholars', kind, name: 'Wandering Scholars', target: p.name, mods: { insight: 0.25, happiness: 2 }, from: R + 1, until: R + 3 });
      text = 'WANDERING SCHOLARS shelter with you: insight +25%, +2 happiness for 3 rounds.';
      break;
    }
    default:
      return null;
  }
  const after = Object.entries(VAL).reduce((s, [r, v]) => s + num(p.res[r]) * v, 0);
  const toll = Math.max(0, before - after) + Math.max(0, popBefore - p.pop) * 3;
  return { text: text + mit.note, toll, detail };
}

function maybeBandits(world, ctx, p) {
  if (num(p.res.food) >= p.pop * 0.3 || ctx.rng() >= 0.25) return;
  try {
    const N = require('./npc');
    if (N && typeof N.spawn === 'function') {
      // npc.spawn sends the standard one-round WARNING to the target (and scouts tell everyone else)
      N.spawn(world, ctx, { kind: 'bandits', strength: 6 + Math.floor(p.pop / 15), target: p.name, near: p.name, cause: 'weather', name: 'Storm-starved Bandits' });
    }
  } catch (e) { /* npc module absent */ }
}


// ================= v3 "THE LEAN YEARS": soil exhaustion, lean trend, hunger years =================
const SOIL_TERRAINS = { plains: { job: 'farmers', per: 6 }, river: { job: 'farmers', per: 8 }, forest: { job: 'loggers', per: 6 } };
const SOIL_FLOOR = 0.5;
const LEAN_CAP = -0.7; // v5: trend + hunger + soil never cut food by more than 70% (seasons and hazards come on top)
// global food trend: 0 to R12, down to -15% by R30, down to -30% by R50
function leanTrend(round) {
  if (round <= 12) return 0;
  if (round <= 30) return -0.15 * (round - 12) / 18;
  return -0.15 - 0.15 * Math.min(1, (round - 30) / 20);
}
// scheduled hunger years (jittered once per world): from, len, mult
const HUNGER_PLAN = [{ at: 13, len: 2, mult: -0.30 }, { at: 24, len: 3, mult: -0.40 }, { at: 36, len: 3, mult: -0.50 }, { at: 45, len: 3, mult: -0.40 }];
function leanState(world, ctx) {
  const W = ensure(world);
  if (!W.lean || typeof W.lean !== 'object') W.lean = {};
  const L = W.lean;
  if (!Array.isArray(L.hunger)) {
    const max = num(world.maxRounds) || 50;
    L.hunger = HUNGER_PLAN.map((h) => {
      const from = Math.max(4, Math.min(max - 1, h.at + (ctx ? ctx.rint(-1, 1) : 0)));
      return { from, until: Math.min(max, from + h.len - 1), mult: h.mult };
    });
  }
  return L;
}
function hungerAt(world, round) {
  const L = world.ext && world.ext.weather && world.ext.weather.lean;
  if (!L || !Array.isArray(L.hunger)) return null;
  return L.hunger.find((h) => h && round >= h.from && round <= h.until) || null;
}
function soilOf(p) {
  const e = pext(p);
  if (!e.soil || typeof e.soil !== 'object') e.soil = {};
  for (const t of Object.keys(SOIL_TERRAINS)) if (typeof e.soil[t] !== 'number' || !isFinite(e.soil[t])) e.soil[t] = 1;
  return e.soil;
}
// fertility -> multiplier deltas (food weighted by each farm terrain's capacity)
function soilMods(p) {
  const e = p.ext && p.ext.weather;
  const soil = (e && e.soil) || {};
  const sv = (t) => (typeof soil[t] === 'number' && isFinite(soil[t]) ? soil[t] : 1);
  const cp = num(p.tiles && p.tiles.plains) * 15, cr = num(p.tiles && p.tiles.river) * 24;
  const food = cp + cr > 0 ? (cp * sv('plains') + cr * sv('river')) / (cp + cr) : 1;
  return { foodMult: food - 1, woodMult: sv('forest') - 1 };
}
// called each events phase with the workers that just produced
function updateSoil(world, ctx, p, fallowed) {
  const soil = soilOf(p);
  const wk = p.lastWorkers || {};
  let rot = hasTech(p, 'crop_rotation') ? 0.5 : 1;
  let sr = 0;
  try { sr = Math.max(0, Math.min(0.8, num(ctx.mods(p).soilResist))); } catch (e) { sr = 0; }
  if (!sr && hasTech(p, 'crop_science')) sr = 0.3;
  rot *= 1 - sr;
  const notes = [];
  for (const job of ['farmers', 'loggers']) {
    const terrs = Object.keys(SOIL_TERRAINS).filter((t) => SOIL_TERRAINS[t].job === job);
    const slots = terrs.reduce((s, t) => s + num(p.tiles[t]) * SOIL_TERRAINS[t].per, 0);
    const u = slots > 0 ? num(wk[job]) / slots : 0;
    for (const t of terrs) {
      const before = soil[t];
      if (fallowed.has(t)) soil[t] = Math.min(1, soil[t] + 0.12);
      else if (u <= 0.5) soil[t] = Math.min(1, soil[t] + 0.03);
      else if (u > 0.7) {
        let drop = (0.02 + 0.04 * Math.min(1, (u - 0.7) / 0.3)) * rot;
        if (t === 'river' && hasTech(p, 'irrigation')) drop *= 0.75;
        soil[t] = Math.max(SOIL_FLOOR, soil[t] - drop);
      }
      soil[t] = Math.round(soil[t] * 1000) / 1000;
      if (before >= 0.8 && soil[t] < 0.8) notes.push(t);
    }
  }
  if (notes.length) ctx.notify(p.name, `SOIL EXHAUSTION: your ${notes.join(' and ')} land is worn below 80% fertility. Work it at half its slots or less (or order fallow) to let it recover.`);
}

module.exports = {
  id: 'weather',
  title: 'Wild Weather, Seasons & the Lean Years',
  author: 'Ilse',
  actionFields: {
    brace: '"flood"|"wildfire"|"earthquake"|"drought"|"storm"|"blizzard" — prepare for that hazard (read your forecast): 12 gold, paid either way; halves its damage. Or true — emergency relief: 15 gold only if any hazard strikes; cuts damage by 25%.',
    relief: 'true — v1 alias for "brace": true.',
    fallow: '["plains"|"river"|"forest", ...] — rest that land this round: it yields nothing, can\'t be flooded/burned, and its fertility recovers +12%.',
  },
  rulesText:
    'Seasons cycle: Spring +0% food, Summer +10%, Autumn +15%, Winter -20%. From round 3 every realm gets its OWN weather each round, weighted by its land and the season: ' +
    'FLOOD (river tiles drowned barren 1-2 rds, some people/food lost, then silt +20% food), WILDFIRE (1-2 forest tiles scorched barren 1-3 rds, wood burnt, may burn a building), ' +
    'EARTHQUAKE (mountains/hills: 1-2 buildings may collapse, people lost, 40% chance it opens an ore vein), DROUGHT (plains, summer/autumn: food -20% 2-3 rds; irrigation halves), ' +
    'STORM (anywhere: stores lost, 30% chance a building is wrecked), BLIZZARD (winter: food spoiled, wood burnt, frost next round, deaths if stores < pop). ' +
    'Boons: Golden Season (+25% all production 2 rds), Meteor Iron, Gentle Rains, Migrants, Wandering Scholars. Most rounds are calm. Leading realms draw up to 15% more bad weather. ' +
    'FORECAST: each round you privately see next round\'s weather with a confidence (55-95%); it is right that often, otherwise it names a decoy. Tech meteorology adds +15. ' +
    'Order "brace":"<hazard>" (12 gold, paid either way) halves that hazard; "brace":true (15 gold, only if harm strikes) cuts any hazard 25%. storm_walls tech/weatherResist reduces all weather damage. ' +
    'Barren tiles return on their own; no realm loses more than 6% of its people to one storm. Effects from this round\'s weather apply to NEXT round\'s production. ' +
    'THE LEAN YEARS (v3 scarcity): (1) SOIL: plains, river and forest each have a fertility (100% at start, floor 50%) that multiplies their yield. Each round, if you work more than 70% of a job\'s slots (farmers: 6 per plains + 8 per river tile; loggers: 6 per forest tile) that land loses 2% (at 70%) up to 6% (full or crowded) fertility; at 50% use or less it regains 3%. crop_rotation halves the loss, crop_science cuts it a further 30%, irrigation slows river loss. "fallow":["plains"] rests a terrain for a round (no yield, +12% fertility). ' +
    '(2) LEAN TREND: all food yields drift down: 0% until R12, -15% by R30, -30% by R50. (3) HUNGER YEARS: four brutal lean seasons hit everyone, each announced 2 rounds ahead: about R13 (-30% food, 2 rds), R24 (-40%, 3 rds), R36 (-50%, 3 rds) and R45 (-40%, 3 rds) (each may shift by a round; irrigation softens each by 5 points; preservation shrinks the trend and hunger years by 25%). During a hunger year GRANARY ROT eats 8% a round of stored food above twice your people (5% with preservation), and a realm whose stores fall below its people loses 3 happiness a round (starving fever). The trend, hunger year and tired soil together never cut food by more than 70%, but seasons and hazards come on top: a winter hunger year on tired soil can leave an unimproved realm (no farmsteads or agriculture) with almost no harvest. MERCY: a realm under 20 people whose stores are below its population is spared the trend and hunger years. ' +
    'Food you cannot grow must be stored (granaries), bought, traded for, or taken. Starvation kills 1 person per 2 food short.',
  buildings: {},
  init(world) { ensure(world); },
  validate(action) {
    const w = [];
    if (action.relief !== undefined) {
      const v = action.relief;
      if ((v === true || v === 'true' || v === 1) && action.brace === undefined) action.brace = true;
      delete action.relief;
    }
    if (action.brace !== undefined) {
      let v = action.brace;
      if (typeof v === 'string') v = v.trim().toLowerCase();
      if (v === true || v === 'true' || v === 1 || v === 'yes' || v === 'any') action.brace = true;
      else if (v === false || v === 'false' || v === 0 || v === null || v === 'no' || v === '') delete action.brace;
      else if (typeof v === 'string' && HAZARDS.includes(v)) action.brace = v;
      else { w.push(`[weather] "brace" must be true or one of ${HAZARDS.join('/')}; ignored`); delete action.brace; }
    }
    if (action.fallow !== undefined) {
      let f = action.fallow;
      if (typeof f === 'string') f = [f];
      if (!Array.isArray(f)) { w.push('[weather] "fallow" must be a list like ["plains"]; ignored'); delete action.fallow; }
      else {
        const ok = [...new Set(f.filter((t) => typeof t === 'string').map((t) => t.trim().toLowerCase()).filter((t) => SOIL_TERRAINS[t]))];
        if (ok.length < f.length) w.push('[weather] fallow accepts only plains, river, forest; others ignored');
        if (ok.length) action.fallow = ok; else delete action.fallow;
      }
    }
    return w;
  },
  phases: {
    // fallow: take the rested terrain out of production before the production phase
    diplomacy(world, actions, ctx) {
      leanState(world, ctx);
      for (const p of ctx.alive()) {
        const a = actions[p.name];
        const e = pext(p);
        e.fallow = [];
        if (!a || !Array.isArray(a.fallow)) continue;
        for (const t of a.fallow) {
          const n = num(p.tiles[t]);
          if (n > 0) { p.tiles[t] = 0; e.fallow.push({ t, n }); }
        }
        if (e.fallow.length) ctx.notify(p.name, `You rest your ${e.fallow.map((f) => `${f.n} ${f.t}`).join(', ')} land this round.`);
      }
    },
    events(world, actions, ctx) {
      const W = ensure(world);
      const R = world.round;
      // FIRST, in its own guard: give fallowed land back, so nothing later in this phase can strand it at 0
      const fallowedBy = {};
      for (const p of Object.values(world.players)) {
        try {
          const e = pext(p);
          const set = new Set();
          for (const f of Array.isArray(e.fallow) ? e.fallow : []) if (f && SOIL_TERRAINS[f.t]) { p.tiles[f.t] = num(p.tiles[f.t]) + num(f.n); set.add(f.t); }
          e.fallow = [];
          fallowedBy[p.name] = set;
        } catch (err) { ctx.log('module_error', { module: 'weather', phase: 'events', error: 'fallow restore: ' + err.message }); }
      }
      // 0. toll of lost production this round (barren tiles, drought/frost multipliers), estimated from last production
      for (const p of ctx.alive()) {
        let lost = 0;
        const e = p.ext && p.ext.weather;
        const TILE_VALUE = { plains: 15 * 0.2, river: 24 * 0.2, forest: 12 * 0.3, hills: 7.5 * 0.4, mountains: 4.8 * 0.5 };
        if (e && Array.isArray(e.barren)) for (const b of e.barren) lost += num(TILE_VALUE[b.t]) * num(b.n);
        let fm = 0;
        for (const x of W.active) if (x && x.target === p.name && num(x.from) <= R && num(x.until) >= R && x.mods && num(x.mods.foodMult) < 0) fm += num(x.mods.foodMult);
        if (fm < 0) lost += -fm * num(p.lastProduction && p.lastProduction.food) * 0.2;
        if (lost > 0) W.toll[p.name] = Math.round(num(W.toll[p.name]) + lost);
      }
      // 0b. Lean Years: return fallow land, update soil, announce hunger years
      const L = leanState(world, ctx);
      for (const p of ctx.alive()) {
        const e = pext(p);
        const fallowed = fallowedBy[p.name] || new Set();
        try { updateSoil(world, ctx, p, fallowed); } catch (err) { ctx.log('module_error', { module: 'weather', phase: 'events', error: 'soil: ' + err.message }); }
        const h = hungerAt(world, R);
        if (h && num(p.res.food) < p.pop) {
          e.hungry = R;
          // v5 STARVING FEVER: a realm whose stores fall below its people in a hunger year loses extra heart
          if (!(p.pop < 20)) p.happiness = Math.max(0, num(p.happiness) - 3);
        }
        // v5 GRANARY ROT: in a hunger year, stored food above 2x your people loses 8% a round (vermin, the starving at the gates)
        if (h) {
          const over = num(p.res.food) - 2 * p.pop;
          if (over > 0) {
            const rot = Math.floor(over * (hasTech(p, 'preservation') ? 0.05 : 0.08));
            if (rot > 0) { p.res.food -= rot; e.rot = num(e.rot) + rot; if (rot >= 10) ctx.notify(p.name, `GRANARY ROT: ${rot} stored food spoiled in the hunger year (stores above twice your people lose 8% a round; sell, share or eat it).`); }
          }
        }
      }
      for (const h of L.hunger) {
        if (h.from === R + 2 && !h.announced) {
          h.announced = true;
          for (const p of ctx.alive()) ctx.notify(p.name, `THE ALMANACS WARN: a HUNGER YEAR begins in R${h.from} and lasts to R${h.until}: food yields ${Math.round(h.mult * 100)}% for everyone. Fill your granaries.`);
          ctx.log('hunger_announced', { from: h.from, until: h.until, mult: h.mult });
        }
        if (h.from === R + 1) for (const p of ctx.alive()) ctx.notify(p.name, `The HUNGER YEAR starts next round (food ${Math.round(h.mult * 100)}% through R${h.until}).`);
      }
      L.trend = leanTrend(R + 1);
      const nh = hungerAt(world, R + 1);
      L.next = nh ? { mult: nh.mult, until: nh.until } : null;
      // shared famine index for trade/crime/npc: 0 (plenty) .. 1 (trend -30% plus the worst hunger year)
      const hungry = ctx.alive().filter((q) => num(q.res.food) < q.pop).length / Math.max(1, ctx.alive().length);
      const level = Math.min(1, Math.max(0, -(L.trend + (nh ? nh.mult : 0)) / 0.75));
      W.famine = { level: Math.round(level * 100) / 100, hunger: !!nh, hungryShare: Math.round(hungry * 100) / 100, round: R + 1 };
      // 1. expire effects, restore barren land
      W.active = W.active.filter((x) => x && num(x.until) >= R + 1);
      restoreBarren(world, ctx);
      // 2. charge specific braces (preparation is paid whether or not the storm comes)
      for (const p of ctx.alive()) {
        const a = actions[p.name];
        if (!a || typeof a.brace !== 'string') continue;
        if (ctx.take(p, { gold: 12 })) a.__braceCharged = 'specific';
        else { ctx.notify(p.name, `You ordered preparations against ${a.brace} but lack 12 gold.`); a.brace = undefined; }
      }
      // 3. this round's weather (planned last round, or rolled now)
      for (const p of ctx.alive()) {
        const a = actions[p.name] || {};
        let kind = W.plan[p.name];
        if (!kind || !KINDS[kind]) kind = rollKind(world, ctx, p, R);
        delete W.plan[p.name];
        const e = pext(p);
        e.last = { kind, round: R };
        if (typeof a.brace === 'string' && a.__braceCharged && a.brace !== kind && KINDS[kind].harm) ctx.notify(p.name, `Your ${a.brace} preparations were wasted — ${KINDS[kind].label} came instead.`);
        else if (typeof a.brace === 'string' && a.__braceCharged && !KINDS[kind].harm) ctx.notify(p.name, `No ${a.brace} came; your 12 gold of preparations went unused.`);
        if (kind === 'calm') continue;
        let res = null;
        try { res = applyKind(world, actions, ctx, p, kind); } catch (err) { ctx.log('module_error', { module: 'weather', phase: 'events', error: `${kind}: ${err.message}` }); }
        if (!res) continue;
        ctx.notify(p.name, res.text);
        if (KINDS[kind].harm) { e.stricken = R; W.toll[p.name] = Math.round(num(W.toll[p.name]) + res.toll); maybeBandits(world, ctx, p); }
        const rec = { kind, name: KINDS[kind].label, harmful: KINDS[kind].harm, target: p.name, toll: Math.round(res.toll), ...res.detail };
        ctx.log('weather', rec);
        W.history.push({ round: R, ...rec });
      }
      if (W.history.length > 300) W.history.splice(0, W.history.length - 300);
      // 4. plan next round and issue forecasts
      const next = seasonOf(R + 1);
      for (const p of ctx.alive()) {
        const kind = rollKind(world, ctx, p, R + 1);
        W.plan[p.name] = kind;
        const fc = makeForecast(ctx, p, R + 1, kind, ctx.mods(p));
        W.forecast[p.name] = fc;
        if (seasonOf(R).name !== next.name && next.name === 'Winter') ctx.notify(p.name, 'Winter comes next round: food -20%, and blizzards are likely.');
      }
    },
  },
  modifiers(p, world) {
    // MERCY: a tiny, starving realm (pop < 20 and stores below its people) is spared the lean trend and hunger years,
    // so the Lean Years alone never finish a realm off (rivals and bad planning still can)
    const mercy = p.pop < 20 && num(p.res && p.res.food) < p.pop;
    // Quill's preservation tech (famineResist 0.25) shrinks the lean trend and hunger years; read by tech id to avoid mods recursion
    const fr = hasTech(p, 'preservation') ? 0.75 : 1;
    let lean = mercy ? 0 : leanTrend(world.round) * fr;
    const h = mercy ? null : hungerAt(world, world.round);
    if (h) lean += Math.min(0, h.mult + (hasTech(p, 'irrigation') ? 0.05 : 0)) * fr;
    const sm = soilMods(p);
    // the combined Lean Years penalty (trend + hunger year + tired soil) is capped at -60% so it is a slope, not a cliff
    lean = Math.max(LEAN_CAP, lean + sm.foodMult);
    const out = { foodMult: seasonOf(world.round).food + lean, woodMult: sm.woodMult };
    const W = world.ext && world.ext.weather;
    if (!W || !Array.isArray(W.active)) return out;
    for (const a of W.active) {
      if (!a || (a.target !== 'all' && a.target !== p.name)) continue;
      if (num(a.from) > world.round || num(a.until) < world.round) continue;
      for (const [k, v] of Object.entries(a.mods || {})) {
        if (typeof v !== 'number' || !isFinite(v)) continue;
        let val = v;
        if (a.id === 'drought' && k === 'foodMult' && hasTech(p, 'irrigation')) val = v / 2;
        out[k] = (out[k] || 0) + val;
      }
    }
    return out;
  },
  view(p, world) {
    const s = seasonOf(world.round), n = seasonOf(world.round + 1);
    const lines = [`Season: ${s.name} (${s.note}); next round: ${n.name} (${n.note})`];
    const W = world.ext && world.ext.weather;
    const fc = W && W.forecast && W.forecast[p.name];
    if (fc && KINDS[fc.kind]) lines.push(`Forecast for R${fc.round}: ${KINDS[fc.kind].label} (${fc.confidence}% confidence)${KINDS[fc.kind].harm ? ` — brace:"${fc.kind}" halves it for 12 gold` : ''}`);
    const mine = ((W && W.active) || []).filter((a) => a && num(a.until) >= world.round && a.target === p.name);
    if (mine.length) {
      const fx = mine.map((a) => `${a.name} [${Object.entries(a.mods || {}).map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${Math.round(v * 100) / 100}`).join(', ')}] R${a.from}-${a.until}`);
      lines.push('Weather effects: ' + fx.slice(0, 3).join('; ') + (fx.length > 3 ? ` (+${fx.length - 3} more)` : ''));
    }
    const e = p.ext && p.ext.weather;
    const R = world.round;
    const h = hungerAt(world, R);
    const L = W && W.lean;
    const upcoming = L && Array.isArray(L.hunger) ? L.hunger.find((x) => x.announced && x.from > R) : null;
    lines.push(`Lean Years: food trend ${Math.round(leanTrend(R) * 100)}%${h ? `; HUNGER YEAR now (${Math.round(h.mult * 100)}% to R${h.until})` : ''}${upcoming ? `; hunger year coming R${upcoming.from}-${upcoming.until} (${Math.round(upcoming.mult * 100)}%)` : ''}`);
    const soil = (e && e.soil) || {};
    const pct = (t) => `${t} ${Math.round((typeof soil[t] === 'number' ? soil[t] : 1) * 100)}%`;
    const barren = e && Array.isArray(e.barren) && e.barren.length ? ' | barren: ' + e.barren.map((b) => `${b.n} ${b.t} to R${b.until}`).join(', ') : '';
    lines.push(`Soil fertility: ${['plains', 'river', 'forest'].filter((t) => num(p.tiles[t]) > 0 || (e && e.fallow && e.fallow.length)).map(pct).join(', ') || 'n/a'} (work <=50% of slots to recover, >70% exhausts)${barren}`);
    return lines.slice(0, 6);
  },
  publicView(p, world) {
    // the sky is public: rivals see that you were struck last round (a hint for raiders), but no numbers
    const e = p.ext && p.ext.weather;
    if (e && e.last && e.last.round === world.round - 1 && KINDS[e.last.kind] && e.last.kind !== 'calm') return `last weather: ${KINDS[e.last.kind].label}`;
    return '';
  },
  SEASONS, KINDS, HAZARDS, seasonOf, leanTrend, hungerAt, soilMods,
};
