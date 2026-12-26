// engine/core.js — core rules for REALMS OF THE LOTTERY LANDS
// Signed-off-by: Overseer (orchestrator)
//
// The core owns: world creation, land allotment, workers & production,
// construction, expansion, food upkeep, population and happiness.
// Everything else (diplomacy, trade, research, military, events, scoring)
// is plugged in by signed modules in /modules. See docs/DESIGN.md.

'use strict';
const fs = require('fs');
const path = require('path');

const RES = ['food', 'wood', 'stone', 'ore', 'gold'];
const JOBS = ['farmers', 'loggers', 'quarriers', 'miners', 'merchants', 'scholars', 'builders', 'soldiers', 'rogues'];
const TERRAIN = ['plains', 'river', 'forest', 'hills', 'mountains'];
const PHASES = ['diplomacy', 'trade', 'research', 'production', 'construction', 'military', 'expansion', 'events', 'upkeep', 'score'];

// ---------- RNG (seeded, state persisted in world) ----------
function mulberry(world) {
  return function () {
    let t = (world.rngState = (world.rngState + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- building catalog (modules may extend) ----------
const CORE_BUILDINGS = {
  house:       { cost: { wood: 20, stone: 5 },            labor: 3, desc: '+15 housing' },
  granary:     { cost: { wood: 25, stone: 15 },           labor: 4, desc: '+150 food storage' },
  farmstead:   { cost: { wood: 15 },                      labor: 3, desc: '+15% food (max 4)', max: 4 },
  sawmill:     { cost: { wood: 10, stone: 10 },           labor: 3, desc: '+20% wood (max 3)', max: 3 },
  quarryworks: { cost: { wood: 15 },                      labor: 3, desc: '+20% stone (max 3)', max: 3 },
  forge:       { cost: { stone: 20, ore: 10 },            labor: 5, desc: '+20% ore (max 3)', max: 3 },
  market:      { cost: { wood: 20, stone: 20, gold: 10 }, labor: 5, desc: '+30% gold (max 2)', max: 2 },
  shrine:      { cost: { stone: 30, gold: 15 },           labor: 5, desc: '+4 happiness/turn baseline (max 3)', max: 3 },
};

// terrain -> job it supports, workers per tile at full yield, base yield
const TERRAIN_JOB = {
  plains:    { job: 'farmers',   per: 6, res: 'food',  yield: 2.5 },
  river:     { job: 'farmers',   per: 8, res: 'food',  yield: 3.0 },
  forest:    { job: 'loggers',   per: 6, res: 'wood',  yield: 2.0 },
  hills:     { job: 'quarriers', per: 5, res: 'stone', yield: 1.5 },
  mountains: { job: 'miners',    per: 4, res: 'ore',   yield: 1.2 },
};

function loadModules(dir) {
  const mods = [];
  if (!fs.existsSync(dir)) return mods;
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith('.js') || f.startsWith('_')) continue;
    const full = path.join(dir, f);
    const src = fs.readFileSync(full, 'utf8');
    const m = require(full);
    // signature rule: module must declare author, and the source must carry a matching Signed-off-by line
    if (!m.author || !src.includes('Signed-off-by: ' + m.author)) {
      throw new Error(`Module ${f} is unsigned or signature does not match author field — refusing to load.`);
    }
    m.__file = f;
    mods.push(m);
  }
  return mods;
}

function buildCatalog(mods) {
  const cat = JSON.parse(JSON.stringify(CORE_BUILDINGS));
  for (const m of mods) if (m.buildings) for (const [k, v] of Object.entries(m.buildings)) cat[k] = { ...v, by: m.author };
  return cat;
}

// ---------- context handed to modules ----------
function makeCtx(world, mods, catalog) {
  const rng = mulberry(world);
  const ctx = {
    RES, JOBS, TERRAIN, PHASES, catalog, mods,
    rng,
    rint: (a, b) => a + Math.floor(rng() * (b - a + 1)),
    pick: (arr) => arr[Math.floor(rng() * arr.length)],
    alive: () => Object.values(world.players).filter((p) => p.alive),
    player: (name) => world.players[name],
    log(type, data) {
      const ev = { round: world.round, type, ...data };
      world.pendingEvents.push(ev);
      return ev;
    },
    // tell a specific player something (shows up in their next state view)
    // v2: shared rogue budget. crime/espionage/etc. call claimRogues(name, n) to take rogues for an operation;
    // returns how many were actually available (rogues = actions[name].workers.rogues, set by core each round).
    _rogues: {},
    claimRogues(name, n) {
      const left = ctx._rogues[name] || 0;
      const got = Math.max(0, Math.min(left, Math.floor(Number(n) || 0)));
      ctx._rogues[name] = left - got;
      return got;
    },
    roguesLeft(name) { return ctx._rogues[name] || 0; },
    // v4 (Quill, lounge #144): one shared soldier ledger so no soldier fights in two places in one round.
    // commitSoldiers(name, n, purpose) takes up to n of this round's soldiers away from home and returns how many were granted;
    // homeSoldiers(name) is what is still at home to defend.
    _soldiers: {}, _committed: {},
    commitSoldiers(name, n, purpose) {
      const left = (ctx._soldiers[name] || 0) - (ctx._committed[name] || 0);
      const got = Math.max(0, Math.min(left, Math.floor(Number(n) || 0)));
      ctx._committed[name] = (ctx._committed[name] || 0) + got;
      return got;
    },
    homeSoldiers(name) { return Math.max(0, (ctx._soldiers[name] || 0) - (ctx._committed[name] || 0)); },
    // v2: gaussian-ish noise in [-1,1] (sum of 3 uniforms), for luck rolls
    noise() { return (rng() + rng() + rng()) / 1.5 - 1; },
    notify(name, text) {
      const p = world.players[name];
      if (p) p.inbox.push(`[R${world.round}] ${text}`);
    },
    has(p, bundle) { return Object.entries(bundle || {}).every(([r, n]) => (p.res[r] || 0) >= n); },
    take(p, bundle) {
      if (!ctx.has(p, bundle)) return false;
      for (const [r, n] of Object.entries(bundle)) p.res[r] -= n;
      return true;
    },
    give(p, bundle) { for (const [r, n] of Object.entries(bundle || {})) p.res[r] = (p.res[r] || 0) + n; },
    // aggregated passive modifiers from all modules (+ core buildings)
    mods(p) { return aggregateMods(p, world, mods); },
    housing(p) { return housingOf(p, world, mods); },
  };
  return ctx;
}

function aggregateMods(p, world, mods) {
  const b = p.buildings;
  const agg = {
    foodMult: 0.15 * (b.farmstead || 0),
    woodMult: 0.2 * (b.sawmill || 0),
    stoneMult: 0.2 * (b.quarryworks || 0),
    oreMult: 0.2 * (b.forge || 0),
    goldMult: 0.3 * (b.market || 0),
    prodMult: 0,          // applies to all production
    housing: 0,
    happiness: 4 * (b.shrine || 0) > 12 ? 12 : 4 * (b.shrine || 0),
    foodStorage: 150 * (b.granary || 0),
    defense: 0,
    growth: 0,
  };
  for (const m of mods) {
    if (typeof m.modifiers !== 'function') continue;
    const r = m.modifiers(p, world) || {};
    for (const [k, v] of Object.entries(r)) if (typeof v === 'number' && isFinite(v)) agg[k] = (agg[k] || 0) + v;
  }
  return agg;
}

function housingOf(p, world, mods) {
  // v3: houses only count up to 2 per tile of land, so growth is tied to land (Quill/Brannoch v2 notes)
  const houses = Math.min(p.buildings.house || 0, p.tiles.total * 2);
  return p.tiles.total * 6 + 15 * houses + aggregateMods(p, world, mods).housing;
}

// ---------- world creation ----------
const SPECIALS = [
  { id: 'fertile_delta', desc: 'Fertile delta: +25% food', mods: { foodMult: 0.25 } },
  { id: 'gold_seam', desc: 'Gold seam: +2 gold/turn flat', flat: { gold: 2 } },
  { id: 'ancient_grove', desc: 'Ancient grove: +30% wood', mods: { woodMult: 0.3 } },
  { id: 'iron_hills', desc: 'Iron hills: +30% ore', mods: { oreMult: 0.3 } },
  { id: 'marble_cliffs', desc: 'Marble cliffs: +30% stone', mods: { stoneMult: 0.3 } },
  { id: 'hearty_folk', desc: 'Hearty folk: +10 happiness baseline', mods: { happiness: 10 } },
  { id: 'crossroads', desc: 'Crossroads: +20% gold, trades cost no fee', mods: { goldMult: 0.2 } },
  { id: 'none', desc: 'No special feature' },
];

function newWorld({ seed, players, personas = {}, maxRounds = 50 }) {
  const world = {
    game: 'Realms of the Lottery Lands',
    seed, rngState: seed >>> 0, round: 1, maxRounds, over: false,
    players: {}, wilds: [], pendingEvents: [], history: [], ext: {},
    idle: {}, createdAt: new Date().toISOString(),
  };
  const rng = mulberry(world);
  const rint = (a, b) => a + Math.floor(rng() * (b - a + 1));
  for (const name of players) {
    const total = rint(8, 16);
    const tiles = { total };
    TERRAIN.forEach((t) => (tiles[t] = 0));
    for (let i = 0; i < total; i++) tiles[TERRAIN[Math.floor(rng() * TERRAIN.length)]]++;
    // v3: farmland floor — every realm starts with at least 3 plains/river tiles (land lottery note, Ilse #77 / Quill #95)
    while (tiles.plains + tiles.river < 3) {
      const donors = ['forest', 'hills', 'mountains'].filter((t) => tiles[t] > 0);
      const d = donors[Math.floor(rng() * donors.length)];
      tiles[d]--; tiles[rng() < 0.5 ? 'plains' : 'river']++;
    }
    const special = SPECIALS[Math.floor(rng() * SPECIALS.length)];
    world.players[name] = {
      name, persona: personas[name] || '', alive: true,
      pop: rint(20, 60),
      res: { food: rint(60, 200), wood: rint(20, 120), stone: rint(10, 90), ore: rint(0, 50), gold: rint(5, 60) },
      tiles, special: special.id, specialDesc: special.desc,
      buildings: {}, happiness: rint(45, 70),
      lastWorkers: {}, inbox: [], score: 0, scoreBreakdown: {}, ext: {},
      stats: { born: 0, starved: 0, emigrated: 0, immigrated: 0, killed: 0 },
    };
  }
  const wildCount = players.length * 8;
  for (let i = 0; i < wildCount; i++) world.wilds.push(TERRAIN[Math.floor(rng() * TERRAIN.length)]);
  return world;
}

// ---------- core validation ----------
function coreValidate(a, p, catalog) {
  const w = [];
  if (!a.reason || typeof a.reason !== 'string') w.push('missing "reason" — every move must be explained');
  const workers = {};
  let sum = 0;
  for (const j of JOBS) {
    const n = Math.max(0, Math.floor(Number((a.workers || {})[j]) || 0));
    workers[j] = n; sum += n;
  }
  for (const k of Object.keys(a.workers || {})) if (!JOBS.includes(k)) w.push(`unknown job "${k}" ignored`);
  if (sum > p.pop) {
    w.push(`assigned ${sum} workers but pop is ${p.pop}; scaled down`);
    const f = p.pop / sum; sum = 0;
    for (const j of JOBS) { workers[j] = Math.floor(workers[j] * f); sum += workers[j]; }
  }
  a.workers = workers;
  a.build = Array.isArray(a.build) ? a.build.filter((b) => {
    if (!catalog[b]) { w.push(`unknown building "${b}" ignored`); return false; }
    return true;
  }) : [];
  a.expand = Math.max(0, Math.min(2, Math.floor(Number(a.expand) || 0)));
  return w;
}

// ---------- core phases ----------
const corePhases = {
  production(world, actions, ctx) {
    for (const p of ctx.alive()) {
      const a = actions[p.name];
      const wk = a.workers;
      const m = ctx.mods(p);
      const sp = SPECIALS.find((s) => s.id === p.special) || {};
      const spm = sp.mods || {};
      const unrest = p.happiness < 25 ? -0.25 : p.happiness > 80 ? 0.1 : 0;
      // v2: harvest luck — every realm rolls each round, roughly -30%..+30% on all production
      const luck = Math.round(ctx.noise() * 30) / 100;
      p.lastLuck = luck;
      const out = { food: 0, wood: 0, stone: 0, ore: 0, gold: 0 };
      // tile-based jobs
      const capacity = { farmers: [], loggers: [], quarriers: [], miners: [] };
      for (const t of TERRAIN) {
        const tj = TERRAIN_JOB[t];
        capacity[tj.job].push({ slots: p.tiles[t] * tj.per, yield: tj.yield, res: tj.res });
      }
      for (const job of ['farmers', 'loggers', 'quarriers', 'miners']) {
        let n = wk[job];
        const caps = capacity[job].sort((x, y) => y.yield - x.yield);
        const res = caps[0].res;
        let made = 0;
        for (const c of caps) { const k = Math.min(n, c.slots); made += k * c.yield; n -= k; }
        made += n * 0.3; // overflow workers on crowded land (v2: 0.3, and overflow is not boosted by multipliers below)
        p.__overflow = (p.__overflow || {}); p.__overflow[res] = n * 0.3;
        out[res] += made;
      }
      out.gold += wk.miners * 0.15 + wk.merchants * 0.8;
      const mult = (r) => 1 + (m[r + 'Mult'] || 0) + (spm[r + 'Mult'] || 0) + m.prodMult + unrest;
      for (const r of RES) {
        const ov = (p.__overflow || {})[r] || 0;
        out[r] = Math.max(0, Math.round(((out[r] - ov) * mult(r) + ov * (1 + unrest)) * (1 + luck)));
      }
      delete p.__overflow;
      if (sp.flat) for (const [r, n] of Object.entries(sp.flat)) out[r] += n;
      ctx.give(p, out);
      p.lastProduction = out; p.lastProduction.luck = luck;
      p.lastWorkers = wk;
    }
  },

  construction(world, actions, ctx) {
    for (const p of ctx.alive()) {
      const a = actions[p.name];
      let labor = a.workers.builders;
      const built = [], failed = [];
      for (const b of a.build) {
        const spec = ctx.catalog[b];
        if (spec.max && (p.buildings[b] || 0) >= spec.max) { failed.push(`${b}(max)`); continue; }
        if (spec.requires && !(p.ext.techs || []).includes(spec.requires)) { failed.push(`${b}(needs tech ${spec.requires})`); continue; }
        if (labor < spec.labor) { failed.push(`${b}(labor)`); continue; }
        if (!ctx.take(p, spec.cost)) { failed.push(`${b}(cost)`); continue; }
        labor -= spec.labor;
        p.buildings[b] = (p.buildings[b] || 0) + 1;
        built.push(b);
      }
      if (built.length || failed.length) ctx.log('construction', { player: p.name, built, failed });
      p.lastBuild = { built, failed };
    }
  },

  expansion(world, actions, ctx) {
    const wants = [];
    for (const p of ctx.alive()) {
      const n = actions[p.name].expand;
      for (let i = 0; i < n; i++) wants.push(p);
    }
    // shuffle claimants for fairness when wilds run out
    for (let i = wants.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng() * (i + 1)); [wants[i], wants[j]] = [wants[j], wants[i]]; }
    const cost = { food: 30, gold: 10 };
    for (const p of wants) {
      if (!world.wilds.length) { ctx.notify(p.name, 'Expansion failed: no wild land remains.'); continue; }
      if (p.pop < 10) { ctx.notify(p.name, 'Expansion failed: need at least 10 people.'); continue; }
      if (!ctx.take(p, cost)) { ctx.notify(p.name, 'Expansion failed: need 30 food + 10 gold per tile.'); continue; }
      const t = world.wilds.splice(Math.floor(ctx.rng() * world.wilds.length), 1)[0];
      p.tiles[t]++; p.tiles.total++;
      ctx.log('expansion', { player: p.name, terrain: t, wildsLeft: world.wilds.length });
    }
  },

  upkeep(world, actions, ctx) {
    for (const p of ctx.alive()) {
      const a = actions[p.name];
      const m = ctx.mods(p);
      const soldiers = a.workers.soldiers || 0;
      const need = Math.ceil((p.pop - soldiers) * 1 + soldiers * 1.5);
      let mood = 0;
      if (p.res.food >= need) {
        p.res.food -= need;
      } else {
        const deficit = need - p.res.food;
        p.res.food = 0;
        const dead = Math.min(p.pop, Math.ceil(deficit / 2));
        p.pop -= dead; p.stats.starved += dead;
        mood -= 12;
        ctx.log('famine', { player: p.name, dead });
        ctx.notify(p.name, `FAMINE: ${dead} people starved.`);
      }
      // v3: hoard upkeep — gold above 400 loses 3% a round (guards, graft, idle coin) (Brannoch v2 note)
      // v6 (Ilse): gold protected by a module (mods.hoardExempt, e.g. the war chest) is spared the hoard tax
      const taxable = p.res.gold - Math.max(0, Math.min(p.res.gold, m.hoardExempt || 0));
      if (taxable > 400) { const lost = Math.ceil((taxable - 400) * 0.03); p.res.gold -= lost; p.lastHoardLoss = lost; } else p.lastHoardLoss = 0;
      // spoilage
      const store = 200 + m.foodStorage;
      if (p.res.food > store) { const lost = p.res.food - store; p.res.food = store; if (lost > 20) ctx.notify(p.name, `${lost} food spoiled (storage ${store}). Build granaries.`); }
      // happiness drift toward a target
      const idle = p.pop - Object.values(a.workers).reduce((s, n) => s + n, 0);
      const housing = ctx.housing(p);
      let target = 55 + (m.happiness || 0) + ((((SPECIALS.find((s) => s.id === p.special) || {}).mods) || {}).happiness || 0);
      if (p.pop > housing) target -= 15;
      if (idle / Math.max(1, p.pop) > 0.1) target += 5; // leisure
      if (p.res.food < p.pop) target -= 10;
      target += mood * 2;
      p.happiness = Math.round(Math.max(0, Math.min(100, p.happiness + (target - p.happiness) * 0.35 + mood)));
      // growth
      if (p.pop > 0 && p.res.food > p.pop * 0.5 && p.pop < housing && p.happiness >= 30) {
        // v3: births taper for big realms (200/(200+pop)) and small realms get a floor of 3 (Ilse/Vesper v2 notes)
        const raw = Math.floor(p.pop * (0.05 + (m.growth || 0)) * (p.happiness / 60) * (200 / (200 + p.pop)));
        const g = Math.max(p.pop < 120 ? 3 : 1, raw);
        const born = Math.min(g, housing - p.pop);
        p.pop += born; p.stats.born += born;
      }
      // emigration when miserable
      if (p.happiness < 20 && p.pop > 5) {
        const others = ctx.alive().filter((o) => o !== p && ctx.housing(o) > o.pop).sort((x, y) => y.happiness - x.happiness);
        if (others.length) {
          const dest = others[0];
          const n = Math.max(1, Math.floor(p.pop * 0.05));
          p.pop -= n; dest.pop += n; p.stats.emigrated += n; dest.stats.immigrated += n;
          ctx.log('emigration', { from: p.name, to: dest.name, n });
          ctx.notify(p.name, `${n} unhappy people emigrated to ${dest.name}.`);
          ctx.notify(dest.name, `${n} refugees arrived from ${p.name}.`);
        }
      }
      if (p.pop <= 0) { p.alive = false; p.pop = 0; ctx.log('collapse', { player: p.name }); }
    }
  },
};

// ---------- round resolution ----------
function resolveRound(world, rawActions, mods) {
  const catalog = buildCatalog(mods);
  const ctx = makeCtx(world, mods, catalog);
  world.pendingEvents = [];
  // lazy init for modules added after world creation (suggested by Ilse, board #6)
  for (const m of mods) if (typeof m.init === 'function' && world.ext[m.id] === undefined) { try { m.init(world, ctx); } catch (e) { ctx.log('module_error', { module: m.id, phase: 'init', error: e.message }); } }
  const actions = {}, warnings = {};
  for (const p of ctx.alive()) {
    const a = JSON.parse(JSON.stringify(rawActions[p.name] || { reason: '(no orders submitted — idle turn)', workers: p.lastWorkers || {}, __missing: true }));
    const w = coreValidate(a, p, catalog);
    for (const m of mods) if (typeof m.validate === 'function') {
      try { w.push(...(m.validate(a, p, world, ctx) || [])); } catch (e) { w.push(`[${m.id}] validate error: ${e.message}`); }
    }
    actions[p.name] = a; warnings[p.name] = w;
  }
  for (const p of ctx.alive()) { ctx._rogues[p.name] = actions[p.name].workers.rogues || 0; ctx._soldiers[p.name] = actions[p.name].workers.soldiers || 0; }
  for (const phase of PHASES) {
    if (corePhases[phase]) corePhases[phase](world, actions, ctx);
    for (const m of mods) {
      const fn = m.phases && m.phases[phase];
      if (typeof fn !== 'function') continue;
      try { fn(world, actions, ctx); } catch (e) { ctx.log('module_error', { module: m.id, phase, error: e.message }); }
    }
  }
  // default score if no module scored
  const hasScorer = mods.some((m) => m.phases && typeof m.phases.score === 'function');
  for (const p of Object.values(world.players)) {
    if (!hasScorer) {
      p.scoreBreakdown = { people: p.pop, land: p.tiles.total * 5 };
      p.score = p.pop + p.tiles.total * 5;
    }
  }
  const record = {
    round: world.round,
    actions, warnings,
    events: world.pendingEvents,
    snapshot: Object.fromEntries(Object.values(world.players).map((p) => [p.name, {
      alive: p.alive, pop: p.pop, happiness: p.happiness, tiles: p.tiles.total, res: { ...p.res },
      buildings: { ...p.buildings }, score: p.score, scoreBreakdown: { ...p.scoreBreakdown },
      techs: [...(p.ext.techs || [])],
    }])),
  };
  world.round++;
  const aliveCount = ctx.alive().length;
  if (world.round > world.maxRounds || aliveCount <= 1) world.over = true;
  return record;
}

module.exports = {
  RES, JOBS, TERRAIN, PHASES, CORE_BUILDINGS, SPECIALS, TERRAIN_JOB,
  loadModules, buildCatalog, makeCtx, newWorld, resolveRound, aggregateMods, housingOf, mulberry,
};
