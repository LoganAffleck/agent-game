// modules/research.js — Research v2: scholars -> insight -> tech tree, counter-techs, exclusive doctrines, endless lore
// Signed-off-by: Quill
//
// Owns player.ext.techs (array of tech ids, read by core for building `requires`)
// and player.ext.research = { target, queue[], progress{techId:insight}, bank, done{techId:round}, lastInsight, lore, lastRoll }.
//
// v2 rules (Quill):
//  * Insight per round from scholars: first 10 x1.0, next 15 x0.6, beyond 25 x0.3, times
//    (1 + library 0.25 each (max 2) + academy 0.4 + writing 0.1 + philosophy 0.15 + mathematics 0.1 + grand_library 0.2 + 'insight' mods).
//  * Variance: each round with a target, 8% EUREKA (+40% of the tech's cost) or 6% SETBACK (lose 25% of that tech's progress).
//  * Diffusion: a tech already known by rivals costs 10% less per rival who knows it (max -30%) — leaders pay full price.
//    Applied silently (views print the base cost) so the discount never leaks how many rivals know a tech (fog of war).
//  * Counter-techs publish modifier keys other modules read via ctx.mods(p):
//      watchtowers -> theftResist (+crime reads the tech id), ciphers -> spyResist 0.3 (espionage reads mods.spyResist: counter-intel x1.3),
//      storm_walls -> weatherResist, tactics -> attack + npcDefense, meteorology & intrigue are read by id (weather, espionage).
//    Doctrines publish attack (warcraft) and rogueMult (shadow_arts).
//    v3 scarcity techs publish famineResist (preservation) and soilResist (crop_science) for Ilse's lean-years weather.
//  * Tier 4 DOCTRINES are exclusive: once you master one, the other three are closed to you for good.
//  * Tier 5 future_lore repeats forever (cost 150 x 1.3^level, +1% production/level) so the tree never "caps".
'use strict';

const TECHS = {
  // ---- Tier 1 ----
  agriculture:    { tier: 1, cost: 28, pre: [], mods: { foodMult: 0.10 }, desc: '+10% food' },
  masonry:        { tier: 1, cost: 28, pre: [], mods: { stoneMult: 0.15, defense: 0.05 }, desc: '+15% stone, +0.05 defense' },
  bronze_working: { tier: 1, cost: 32, pre: [], mods: { oreMult: 0.15 }, desc: '+15% ore' },
  writing:        { tier: 1, cost: 28, pre: [], mods: {}, desc: '+10% insight; unlocks library' },
  pottery:        { tier: 1, cost: 25, pre: [], mods: { foodStorage: 100 }, desc: '+100 food storage' },
  cartography:    { tier: 1, cost: 28, pre: [], mods: {}, desc: 'expeditions: lost x0.6, ruins & colonies x1.2' },
  // ---- Tier 2 ----
  irrigation:     { tier: 2, cost: 70, pre: ['agriculture'], mods: { foodMult: 0.15 }, desc: '+15% food (weather: softens drought)' },
  architecture:   { tier: 2, cost: 75, pre: ['masonry'], mods: { housing: 10 }, desc: '+10 housing; unlocks aqueduct' },
  iron_working:   { tier: 2, cost: 75, pre: ['bronze_working'], mods: { oreMult: 0.15, defense: 0.05 }, desc: '+15% ore, +0.05 defense' },
  coinage:        { tier: 2, cost: 70, pre: ['bronze_working', 'writing'], mods: { goldMult: 0.20 }, desc: '+20% gold' },
  philosophy:     { tier: 2, cost: 75, pre: ['writing'], mods: { happiness: 4 }, desc: '+4 happiness, +15% insight; unlocks academy' },
  medicine:       { tier: 2, cost: 70, pre: ['writing', 'pottery'], mods: { growth: 0.01, happiness: 2 }, desc: '+1% growth, +2 happiness; halves plague & expedition disease' },
  alchemy:        { tier: 2, cost: 60, pre: ['pottery', 'bronze_working'], mods: {}, desc: 'unlocks alchemy experiments (gold gamble)' },
  // ---- Tier 2 counter-techs (v2: read by other modules through ctx.mods(p)) ----
  watchtowers:    { tier: 2, cost: 60, pre: ['masonry'], mods: { theftResist: 0.3, defense: 0.03 }, desc: 'theftResist 0.3: heists & theft against you are harder (crime)' },
  ciphers:        { tier: 2, cost: 60, pre: ['writing'], mods: { spyResist: 0.3 }, desc: 'spyResist 0.3: enemy spies & forgeries fail more (espionage)' },
  storm_walls:    { tier: 2, cost: 60, pre: ['masonry'], mods: { weatherResist: 0.3 }, desc: 'weatherResist 0.3: weather damage x0.7 (weather)' },
  tactics:        { tier: 2, cost: 60, pre: ['bronze_working'], mods: { attack: 0.1, npcDefense: 0.2 }, desc: '+0.1 attack, npcDefense 0.2: +20% strength vs barbarians & monsters (military, npc, expeditions)' },
  meteorology:    { tier: 2, cost: 50, pre: ['writing'], mods: {}, desc: '+15 weather forecast confidence (weather)' },
  preservation:   { tier: 2, cost: 60, pre: ['pottery'], mods: { foodStorage: 150, famineResist: 0.25 }, desc: '+150 food storage, famineResist 0.25: lean-season food penalties x0.75 (weather)' },
  fortification:  { tier: 2, cost: 70, pre: ['masonry'], mods: { defense: 0.10 }, first: { defense: 0.05 }, desc: 'v5 WAR TECH: +0.10 defense, frontier tiles +25% vs claim-jumps. FIRST in the world keeps +0.05 more defense forever' },
  cavalry:        { tier: 2, cost: 70, pre: ['bronze_working', 'agriculture'], mods: { attack: 0.08 }, first: { attack: 0.05 }, desc: 'v5 WAR TECH: +0.08 attack, claim-jumps +25% power. FIRST in the world keeps +0.05 more attack forever' },
  frontier_law:   { tier: 2, cost: 60, pre: ['cartography'], mods: {}, desc: 'v4: settlements +10% to found; your frontier tiles get +0.5 to their frontier bonus (+50%) against claim-jumpers' },
  intrigue:       { tier: 2, cost: 60, pre: ['writing', 'coinage'], mods: {}, desc: '+25% spy power (espionage)' },
  // ---- Tier 3 ----
  crop_rotation:  { tier: 3, cost: 140, pre: ['irrigation'], mods: { foodMult: 0.15, growth: 0.005 }, desc: '+15% food, +0.5% growth' },
  engineering:    { tier: 3, cost: 150, pre: ['architecture', 'iron_working'], mods: { prodMult: 0.05, defense: 0.05, housing: 10 }, desc: '+5% all production, +0.05 defense, +10 housing' },
  banking:        { tier: 3, cost: 140, pre: ['coinage'], mods: { goldMult: 0.25 }, desc: '+25% gold' },
  mathematics:    { tier: 3, cost: 140, pre: ['philosophy', 'coinage'], mods: { prodMult: 0.03 }, desc: '+3% all production, +10% insight' },
  steel:          { tier: 2, cost: 100, pre: ['bronze_working', 'masonry'], mods: { attack: 0.12, defense: 0.05 }, first: { attack: 0.06 }, desc: 'v6 WAR TECH (tier 2): +0.12 attack, +0.05 defense. FIRST in the world keeps +0.06 more attack forever' },
  siegecraft:     { tier: 3, cost: 130, pre: ['engineering'], mods: { siegecraft: 0.1, attack: 0.05 }, desc: 'v4: mods.siegecraft 0.1 (sieges batter faster, military) and +0.05 attack' },
  crop_science:   { tier: 3, cost: 130, pre: ['crop_rotation', 'preservation'], mods: { foodMult: 0.10, soilResist: 0.3 }, desc: '+10% food, soilResist 0.3: soil exhaustion x0.7 (weather)' },
  espionage_lore: { tier: 3, cost: 130, pre: ['ciphers', 'coinage'], mods: { spyResist: 0.15, theftResist: 0.15 }, desc: '+0.15 spyResist and theftResist' },
  // ---- Tier 4: DOCTRINES — you may master only ONE (exclusive). ----
  enlightenment:  { tier: 4, cost: 220, pre: ['mathematics', 'medicine'], doctrine: true, mods: { happiness: 5, prodMult: 0.05 }, desc: 'DOCTRINE: +5 happiness, +5% production; unlocks the Grand Library wonder' },
  warcraft:       { tier: 4, cost: 220, pre: ['engineering', 'tactics'], doctrine: true, mods: { attack: 0.15, npcDefense: 0.2 }, desc: 'DOCTRINE: +0.15 attack (military), +0.2 npcDefense' },
  shadow_arts:    { tier: 4, cost: 220, pre: ['espionage_lore', 'banking'], doctrine: true, mods: { rogueMult: 0.25, spyResist: 0.1 }, desc: 'DOCTRINE: rogueMult +0.25 (crime & espionage success), +0.1 spyResist' },
  navigation:     { tier: 4, cost: 220, pre: ['cartography', 'crop_rotation'], doctrine: true, mods: { foodMult: 0.05 }, desc: 'DOCTRINE: far/deep expeditions lost x0.5, ruins & colonies x1.3, +1 colony tile; +5% food' },
};

// Tier 5: repeatable for ever, after any doctrine. Not added to p.ext.techs; levels in p.ext.research.lore.
const WAR_TECHS = ['fortification', 'cavalry', 'steel', 'siegecraft']; // v6: shown as a race in every view
const LORE = { id: 'future_lore', base: 150, growth: 1.3, perLevel: { prodMult: 0.01 }, desc: '+1% all production per level (repeatable; cost 150 x 1.3^level)' };
const loreCost = (lvl) => Math.round(LORE.base * Math.pow(LORE.growth, lvl));
const EUREKA = 0.08, SETBACK = 0.06;

const INSIGHT_TECH = { writing: 0.10, philosophy: 0.15, mathematics: 0.10 };

const BUILDINGS = {
  library:       { cost: { wood: 20, stone: 20, gold: 10 }, labor: 4, max: 2, requires: 'writing', desc: '+25% insight (max 2)' },
  academy:       { cost: { stone: 40, gold: 30 }, labor: 6, max: 1, requires: 'philosophy', desc: '+40% insight (max 1)' },
  aqueduct:      { cost: { stone: 50, wood: 20 }, labor: 6, max: 2, requires: 'architecture', desc: '+25 housing, +0.5% growth (max 2)' },
  grand_library: { cost: { stone: 120, wood: 60, gold: 80 }, labor: 10, max: 1, requires: 'enlightenment', desc: 'WONDER: +5 happiness, +20% insight, scoring bonus (max 1)' },
};

const ALIASES = {
  bronze: 'bronze_working', bronzeworking: 'bronze_working', iron: 'iron_working', ironworking: 'iron_working',
  farming: 'agriculture', crops: 'crop_rotation', croprotation: 'crop_rotation', math: 'mathematics', maths: 'mathematics',
  coins: 'coinage', currency: 'coinage', stonework: 'masonry', alphabet: 'writing',
  enlighten: 'enlightenment', medical: 'medicine', bank: 'banking', maps: 'cartography', watchtower: 'watchtowers',
  cipher: 'ciphers', weather: 'meteorology', spycraft: 'intrigue', stormwall: 'storm_walls', stormwalls: 'storm_walls', tactic: 'tactics', war: 'warcraft',
  shadows: 'shadow_arts', shadowarts: 'shadow_arts', espionage: 'espionage_lore', espionagelore: 'espionage_lore',
  lore: 'future_lore', preserve: 'preservation', preserving: 'preservation', cropscience: 'crop_science', fort: 'fortification', fortifications: 'fortification', horses: 'cavalry', horse: 'cavalry', frontier: 'frontier_law', frontierlaw: 'frontier_law', siege: 'siegecraft', science: 'crop_science', futurelore: 'future_lore', future: 'future_lore', sailing: 'navigation',
};

function norm(id) {
  if (typeof id !== 'string') return null;
  const s = id.trim().toLowerCase().replace(/[\s\-]+/g, '_');
  if (TECHS[s] || s === LORE.id) return s;
  const flat = s.replace(/_/g, '');
  if (ALIASES[flat]) return ALIASES[flat];
  for (const k of Object.keys(TECHS)) if (k.replace(/_/g, '') === flat) return k;
  return null;
}

function st(p) {
  if (!p.ext) p.ext = {};
  if (!Array.isArray(p.ext.techs)) p.ext.techs = [];
  const r = p.ext.research;
  if (!r || typeof r !== 'object') {
    p.ext.research = { target: null, queue: [], progress: {}, bank: 0, done: {}, lastInsight: 0, lore: 0 };
  } else {
    if (!Array.isArray(r.queue)) r.queue = [];
    if (!r.progress || typeof r.progress !== 'object') r.progress = {};
    if (!r.done || typeof r.done !== 'object') r.done = {};
    if (typeof r.bank !== 'number' || !isFinite(r.bank)) r.bank = 0;
    if (typeof r.lore !== 'number' || !isFinite(r.lore)) r.lore = 0;
  }
  return p.ext.research;
}

const known = (p, id) => ((p.ext && p.ext.techs) || []).includes(id);
const doctrineOf = (p) => ((p.ext && p.ext.techs) || []).find((id) => TECHS[id] && TECHS[id].doctrine) || null;
function available(p, id) {
  if (id === LORE.id) return !!doctrineOf(p);
  const t = TECHS[id];
  if (!t || known(p, id) || !t.pre.every((q) => known(p, q))) return false;
  if (t.doctrine && doctrineOf(p)) return false; // exclusive
  return true;
}
const availableList = (p) => Object.keys(TECHS).filter((id) => available(p, id)).concat(available(p, LORE.id) ? [LORE.id] : []);
const repeatable = (id) => id === LORE.id;

// cost with diffusion discount (rivals who already know it)
function costOf(p, id, world) {
  if (id === LORE.id) return loreCost(st(p).lore || 0);
  const t = TECHS[id];
  if (!t) return Infinity;
  let knowers = 0;
  if (world && world.players) for (const o of Object.values(world.players)) if (o !== p && o.alive !== false && known(o, id)) knowers++;
  return Math.round(t.cost * (1 - Math.min(0.3, 0.1 * knowers)));
}
const baseCost = (p, id) => (id === LORE.id ? loreCost(st(p).lore || 0) : TECHS[id] ? TECHS[id].cost : 0);
const descOf = (id) => (id === LORE.id ? LORE.desc : TECHS[id] ? TECHS[id].desc : '');

function insightMult(p, world, ctx) {
  const b = p.buildings || {};
  let m = 1 + 0.25 * Math.min(2, b.library || 0) + 0.4 * Math.min(1, b.academy || 0) + 0.2 * Math.min(1, b.grand_library || 0);
  for (const [t, v] of Object.entries(INSIGHT_TECH)) if (known(p, t)) m += v;
  try {
    const ext = ctx && typeof ctx.mods === 'function' ? Number(ctx.mods(p).insight) : 0;
    if (isFinite(ext)) m += ext;
  } catch (e) { /* ignore */ }
  return Math.max(0.1, m);
}

function rawInsight(scholars) {
  const s = Math.max(0, Math.floor(Number(scholars) || 0));
  const a = Math.min(s, 10), b = Math.min(Math.max(s - 10, 0), 15), c = Math.max(s - 25, 0);
  return a * 1.0 + b * 0.6 + c * 0.3;
}

function resolveTarget(p, r) {
  r.queue = r.queue.filter((id) => repeatable(id) || (TECHS[id] && !known(p, id) && !(TECHS[id].doctrine && doctrineOf(p))));
  if (r.target && !repeatable(r.target) && (known(p, r.target) || !TECHS[r.target])) r.target = null;
  if (r.target && available(p, r.target)) return r.target;
  for (const id of r.queue) if (available(p, id)) { r.target = id; return id; }
  r.target = null;
  return null;
}

function techScore(p) {
  return ((p && p.ext && p.ext.techs) || []).reduce((s, id) => s + ((TECHS[id] && TECHS[id].tier) || 0), 0);
}
const loreLevels = (p) => (p && p.ext && p.ext.research && Number(p.ext.research.lore)) || 0;

module.exports = {
  id: 'research',
  title: 'Research & Technology',
  author: 'Quill',
  TECHS, LORE, techScore, loreLevels, doctrineOf,
  techTier: (id) => (TECHS[id] ? TECHS[id].tier : 0),
  hasTech: (p, id) => known(p, id),
  actionFields: {
    research: '"techId" or ["techId", ...] queue — sets your research target (omit to continue). Progress per tech is kept when switching. Doctrines (T4) are exclusive; "future_lore" repeats forever.',
  },
  rulesText:
    'Scholars make insight each round (first 10 x1, next 15 x0.6, rest x0.3), boosted by library (+25%, max 2), academy (+40%), writing/philosophy/mathematics and the Grand Library. ' +
    'Each round: up to 8% EUREKA (+40% of the tech cost; full chance at 10+ insight/round) or 6% SETBACK (lose 25% of its progress). Techs already known by rivals secretly cost 10% less per knower (max -30%; views show the base cost). ' +
    'Switching keeps progress; insight with no target is banked (fading 10%/round). One tech per round. ' +
    'WAR-TECH RACE: fortification, cavalry and steel (siegecraft too, without a first bonus) give their bonus to everyone who learns them, but the FIRST realm in the world to discover each keeps an extra permanent bonus (+0.05 defense / +0.05 attack / +0.06 attack); the Chronicle announces it and every ruler\'s research view shows who holds each first; if two realms finish the same tech in the same round, a fair seeded draw decides who is first. Tree: T1 agriculture, masonry, bronze_working, writing, pottery, cartography; T2 irrigation, architecture, iron_working, coinage, philosophy, medicine, alchemy, ' +
    'and COUNTER-TECHS watchtowers (vs theft), ciphers (vs spies), storm_walls (vs weather damage), meteorology (better forecasts), tactics (vs NPCs/monsters, +attack), plus the WAR TECHS fortification (+0.10 defense, frontier +25%), cavalry (+0.08 attack, claim-jumps +25%) and steel (v6: tier 2, needs bronze_working + masonry; +0.12 attack, +0.05 defense), plus intrigue (+25% spy power), frontier_law (v4: settle +10%, frontier tiles +50% vs claim-jumps) and preservation (v3: +150 food storage, lean-season penalties x0.75); T3 siegecraft (v4: needs engineering; stronger sieges, +0.05 attack), crop_rotation, engineering, banking, mathematics, espionage_lore, crop_science (v3: needs crop_rotation + preservation; +10% food, soil exhaustion x0.7 — soil wears out when you work more than 70% of the job slots on a terrain, see weather); ' +
    'T4 DOCTRINES — master only ONE: enlightenment (Grand Library), warcraft (+15% attack), shadow_arts (+25% rogue success), navigation (expeditions); ' +
    'T5 future_lore: repeatable, cost 150 x 1.3^level, +1% production each. Buildings: library<-writing, academy<-philosophy, aqueduct<-architecture, grand_library<-enlightenment.',
  buildings: BUILDINGS,

  init(world, ctx) {
    world.ext.research = { firsts: {} };
    for (const p of Object.values(world.players)) st(p);
  },

  validate(action, player, world, ctx) {
    const w = [];
    st(player);
    if (!('research' in action) || action.research === undefined || action.research === null || action.research === '') {
      delete action.research;
      return w;
    }
    let list = action.research;
    if (typeof list === 'object' && !Array.isArray(list)) list = list.tech || list.target || list.id || list.queue || [];
    if (!Array.isArray(list)) list = [list];
    const out = [], bad = [], already = [], closed = [];
    for (const raw of list.slice(0, 10)) {
      const id = norm(raw);
      if (!id) { bad.push(String(typeof raw === 'string' ? raw : JSON.stringify(raw)).slice(0, 30)); continue; }
      if (!repeatable(id) && known(player, id)) { already.push(id); continue; }
      if (TECHS[id] && TECHS[id].doctrine && doctrineOf(player)) { closed.push(id); continue; }
      if (!out.includes(id)) out.push(id);
    }
    if (bad.length) w.push(`[research] unknown tech ${bad.map((b) => '"' + b + '"').join(', ')} ignored; available now: ${availableList(player).slice(0, 6).join(', ') || '(none)'}`);
    if (closed.length) w.push(`[research] ${closed.join(', ')} closed: you already follow the ${doctrineOf(player)} doctrine (doctrines are exclusive)`);
    if (already.length && !out.length) w.push(`[research] already known: ${already.join(', ')}; pick a new target, e.g. ${availableList(player).slice(0, 5).join(', ')}`);
    const blocked = out.filter((id) => !available(player, id));
    if (blocked.length && out.every((id) => !available(player, id))) {
      w.push(`[research] ${blocked.join(', ')} not yet researchable (needs ${blocked.map((id) => (id === LORE.id ? 'any doctrine' : TECHS[id].pre.filter((q) => !known(player, q)).join('+'))).join('; ')}); kept in queue, insight banked meanwhile`);
    }
    const docs = out.filter((id) => TECHS[id] && TECHS[id].doctrine);
    if (docs.length > 1) w.push(`[research] queue holds ${docs.length} doctrines (${docs.join(', ')}); doctrines are exclusive, so only the first you complete counts and progress on the others is wasted`);
    action.research = out;
    return w;
  },

  phases: {
    research(world, actions, ctx) {
      if (!world.ext.research) world.ext.research = { firsts: {} };
      if (!world.ext.research.firsts) world.ext.research.firsts = {};
      // v5 (Vesper #184): seeded random order, so same-round ties for 'first in the world' are a fair coin, not player order
      const order = ctx.alive().slice();
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      for (const p of order) {
        const a = actions[p.name] || {};
        const r = st(p);
        if (Array.isArray(a.research) && a.research.length) { r.queue = a.research.slice(); r.target = null; }
        const scholars = (a.workers && a.workers.scholars) || 0;
        const gain = Math.round(rawInsight(scholars) * insightMult(p, world, ctx) * 10) / 10;
        r.lastInsight = gain;
        r.lastRoll = null;
        const target = resolveTarget(p, r);
        if (!target) { r.bank = Math.round((r.bank * 0.9 + gain) * 10) / 10; continue; }
        const cost = costOf(p, target, world);
        let prog = (r.progress[target] || 0) + gain + r.bank;
        r.bank = 0;
        if (gain > 0) {
          const roll = ctx.rng();
          const eureka = EUREKA * Math.min(1, gain / 10); // a lone scholar rarely has a eureka
          if (roll < eureka) {
            prog += Math.round(cost * 0.4);
            r.lastRoll = 'eureka';
            ctx.notify(p.name, `EUREKA! A flash of insight: +${Math.round(cost * 0.4)} toward ${target}.`);
          } else if (roll >= EUREKA && roll < EUREKA + SETBACK && (r.progress[target] || 0) > 0) {
            const lost = Math.round((r.progress[target] || 0) * 0.25);
            prog -= lost;
            r.lastRoll = 'setback';
            ctx.notify(p.name, `SETBACK: a failed experiment cost ${lost} insight on ${target}.`);
          }
        }
        if (prog >= cost) {
          r.bank = Math.round((prog - cost) * 10) / 10;
          delete r.progress[target];
          r.target = null;
          if (repeatable(target)) {
            r.lore = (r.lore || 0) + 1;
            ctx.log('tech', { player: p.name, tech: target, tier: 5, level: r.lore, first: false });
            ctx.notify(p.name, `Future lore level ${r.lore} reached (+1% production). Next level costs ${loreCost(r.lore)}.`);
            // stays in the queue so it repeats automatically
          } else {
            p.ext.techs.push(target);
            r.done[target] = world.round;
            r.queue = r.queue.filter((id) => id !== target);
            const first = !world.ext.research.firsts[target];
            if (first) world.ext.research.firsts[target] = p.name;
            ctx.log('tech', { player: p.name, tech: target, tier: TECHS[target].tier, first });
            ctx.notify(p.name, `Discovered ${target} (${TECHS[target].desc})${first ? ' — first in the world!' : ''}.`);
            if (first && TECHS[target].first) for (const o of ctx.alive()) if (o.name !== p.name) ctx.notify(o.name, `CHRONICLE: ${p.name} is first in the world to master ${target} and keeps its war bonus for good.`);
            if (TECHS[target].doctrine) ctx.notify(p.name, `You now follow the ${target} doctrine; the other doctrines are closed to you. future_lore is open.`);
          }
          resolveTarget(p, r);
        } else {
          r.progress[target] = Math.round(prog * 10) / 10;
        }
      }
    },
  },

  modifiers(player, world) {
    const agg = {};
    const add = (k, v) => { agg[k] = (agg[k] || 0) + v; };
    const firsts = (world && world.ext && world.ext.research && world.ext.research.firsts) || {};
    for (const id of (player.ext && player.ext.techs) || []) {
      const t = TECHS[id];
      if (t) for (const [k, v] of Object.entries(t.mods)) add(k, v);
      if (t && t.first && firsts[id] === player.name) for (const [k, v] of Object.entries(t.first)) add(k, v); // v5 race bonus
    }
    const lore = loreLevels(player);
    if (lore) add('prodMult', LORE.perLevel.prodMult * lore);
    const b = player.buildings || {};
    if (b.aqueduct) { add('housing', 25 * Math.min(2, b.aqueduct)); add('growth', 0.005 * Math.min(2, b.aqueduct)); }
    if (b.grand_library) add('happiness', 5);
    return agg;
  },

  view(player, world, ctx) {
    const r = st(player);
    const t = r.target;
    const lines = [];
    const cur = t ? `${t} ${Math.floor(r.progress[t] || 0)}/${baseCost(player, t)}` : 'none (insight is being banked)';
    lines.push(`Research: ${cur} | insight last round ${r.lastInsight || 0}${r.lastRoll ? ` (${r.lastRoll})` : ''}${r.bank ? `, bank ${r.bank}` : ''}${r.queue.length > 1 ? ` | queue: ${r.queue.join('>')}` : ''}`);
    lines.push(`Known techs (${player.ext.techs.length}): ${player.ext.techs.join(', ') || 'none'}${doctrineOf(player) ? ` | doctrine: ${doctrineOf(player)}` : ''}${r.lore ? ` | future_lore ${r.lore}` : ''}`);
    const av = availableList(player).map((id) => `${id}(${baseCost(player, id)}${r.progress[id] ? ', ' + Math.floor(r.progress[id]) + ' done' : ''}: ${descOf(id)})`);
    lines.push(`Researchable: ${av.join('; ') || 'none'}`);
    // v6: the war-tech race, visible to every ruler
    const fs = (world && world.ext && world.ext.research && world.ext.research.firsts) || {};
    lines.push('War-tech race (first keeps a bonus): ' + WAR_TECHS.map((id) => `${id}${TECHS[id] && TECHS[id].first ? '' : ' (no bonus)'} ${fs[id] ? (fs[id] === player.name ? 'YOU' : fs[id]) : 'open'}`).join(' | '));
    return lines;
  },

  // fog of war: exact tech count only with intel; otherwise a band
  publicView(player, world, ctx, seen) {
    const n = ((player.ext && player.ext.techs) || []).length;
    const gl = player.buildings && player.buildings.grand_library ? ' +Grand Library' : '';
    const doc = doctrineOf(player);
    const fs = (world && world.ext && world.ext.research && world.ext.research.firsts) || {};
    const firstsW = WAR_TECHS.filter((id) => fs[id] === player.name);
    const race = firstsW.length ? `, first to ${firstsW.join('/')}` : '';
    if (seen) return `techs ${n}${race}${doc ? ' (' + doc + ')' : ''}${loreLevels(player) ? ', lore ' + loreLevels(player) : ''}${gl}`;
    const band = n < 4 ? 'few' : n < 9 ? 'some' : n < 15 ? 'many' : 'vast';
    return `learning: ${band}${doc ? ', doctrine ' + doc : ''}${race}${gl}`;
  },
};
