// modules/weather.js — Wild Weather & Seasons for REALMS v2 "The Wild Years"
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
// NOTE: while tiles are barren, sum(p.tiles[terrain]) < p.tiles.total. Code that seizes or counts tiles by terrain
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

module.exports = {
  id: 'weather',
  title: 'Wild Weather & Seasons',
  author: 'Ilse',
  actionFields: {
    brace: '"flood"|"wildfire"|"earthquake"|"drought"|"storm"|"blizzard" — prepare for that hazard (read your forecast): 12 gold, paid either way; halves its damage. Or true — emergency relief: 15 gold only if any hazard strikes; cuts damage by 25%.',
    relief: 'true — v1 alias for "brace": true.',
  },
  rulesText:
    'Seasons cycle: Spring +0% food, Summer +10%, Autumn +15%, Winter -20%. From round 3 every realm gets its OWN weather each round, weighted by its land and the season: ' +
    'FLOOD (river tiles drowned barren 1-2 rds, some people/food lost, then silt +20% food), WILDFIRE (1-2 forest tiles scorched barren 1-3 rds, wood burnt, may burn a building), ' +
    'EARTHQUAKE (mountains/hills: 1-2 buildings may collapse, people lost, 40% chance it opens an ore vein), DROUGHT (plains, summer/autumn: food -20% 2-3 rds; irrigation halves), ' +
    'STORM (anywhere: stores lost, 30% chance a building is wrecked), BLIZZARD (winter: food spoiled, wood burnt, frost next round, deaths if stores < pop). ' +
    'Boons: Golden Season (+25% all production 2 rds), Meteor Iron, Gentle Rains, Migrants, Wandering Scholars. Most rounds are calm. Leading realms draw up to 15% more bad weather. ' +
    'FORECAST: each round you privately see next round\'s weather with a confidence (55-95%); it is right that often, otherwise it names a decoy. Tech meteorology adds +15. ' +
    'Order "brace":"<hazard>" (12 gold, paid either way) halves that hazard; "brace":true (15 gold, only if harm strikes) cuts any hazard 25%. storm_walls tech/weatherResist reduces all weather damage. ' +
    'Barren tiles return on their own; no realm loses more than 6% of its people to one storm. Effects from this round\'s weather apply to NEXT round\'s production.',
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
    return w;
  },
  phases: {
    events(world, actions, ctx) {
      const W = ensure(world);
      const R = world.round;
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
    const out = { foodMult: seasonOf(world.round).food };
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
    if (e && Array.isArray(e.barren) && e.barren.length) lines.push('Barren land: ' + e.barren.map((b) => `${b.n} ${b.t} until R${b.until}`).join(', '));
    if (W && W.toll && W.toll[p.name]) lines.push(`Weather toll so far: ~${W.toll[p.name]} gold-equivalent`);
    return lines.slice(0, 5);
  },
  publicView(p, world) {
    // the sky is public: rivals see that you were struck last round (a hint for raiders), but no numbers
    const e = p.ext && p.ext.weather;
    if (e && e.last && e.last.round === world.round - 1 && KINDS[e.last.kind] && e.last.kind !== 'calm') return `last weather: ${KINDS[e.last.kind].label}`;
    return '';
  },
  SEASONS, KINDS, HAZARDS, seasonOf,
};
