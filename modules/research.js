// modules/research.js — Research: scholars -> insight -> tech tree (unlocks buildings & modifiers)
// Signed-off-by: Quill
//
// Owns player.ext.techs (array of tech ids, read by core for building `requires`)
// and player.ext.research = { target, queue[], progress{techId:insight}, bank, done{techId:round}, lastInsight }.
//
// Rules (designed by Quill):
//  * Insight per round from scholars, with diminishing returns:
//      first 10 scholars x1.0, next 15 x0.6, beyond 25 x0.3
//    then multiplied by (1 + library 0.25 each (max 2) + academy 0.4 + writing 0.1 + philosophy 0.15
//      + mathematics 0.1 + grand_library 0.2 + any 'insight' modifier from other modules, e.g. events).
//  * Orders: research: 'techId'  OR  research: ['techA','techB',...] (a queue; first researchable one is the target).
//    Omit the field to keep researching your current target/queue.
//  * Switching targets is FREE of loss: partial progress is banked per tech and kept forever.
//  * Insight with no valid target (and overflow after completing a tech) goes into a "bank"
//    which is poured into the next target you pick. While no target is set the bank fades 10%/round.
//  * At most one tech completes per round.
'use strict';

const TECHS = {
  // ---- Tier 1 ----
  agriculture:    { tier: 1, cost: 20, pre: [], mods: { foodMult: 0.10 }, desc: '+10% food' },
  masonry:        { tier: 1, cost: 20, pre: [], mods: { stoneMult: 0.15, defense: 0.10 }, desc: '+15% stone, +0.10 defense' },
  bronze_working: { tier: 1, cost: 24, pre: [], mods: { oreMult: 0.15 }, desc: '+15% ore' },
  writing:        { tier: 1, cost: 20, pre: [], mods: {}, desc: '+10% insight; unlocks library' },
  pottery:        { tier: 1, cost: 18, pre: [], mods: { foodStorage: 100 }, desc: '+100 food storage' },
  // ---- Tier 2 ----
  irrigation:     { tier: 2, cost: 50, pre: ['agriculture'], mods: { foodMult: 0.15 }, desc: '+15% food (events: halves drought penalty)' },
  architecture:   { tier: 2, cost: 55, pre: ['masonry'], mods: { housing: 10 }, desc: '+10 housing; unlocks aqueduct' },
  iron_working:   { tier: 2, cost: 55, pre: ['bronze_working'], mods: { oreMult: 0.15, defense: 0.10 }, desc: '+15% ore, +0.10 defense' },
  coinage:        { tier: 2, cost: 50, pre: ['bronze_working', 'writing'], mods: { goldMult: 0.20 }, desc: '+20% gold' },
  philosophy:     { tier: 2, cost: 55, pre: ['writing'], mods: { happiness: 4 }, desc: '+4 happiness, +15% insight; unlocks academy' },
  medicine:       { tier: 2, cost: 50, pre: ['writing', 'pottery'], mods: { growth: 0.01, happiness: 2 }, desc: '+1% growth, +2 happiness (events: halves plague losses)' },
  // ---- Tier 3 ----
  crop_rotation:  { tier: 3, cost: 100, pre: ['irrigation'], mods: { foodMult: 0.15, growth: 0.005 }, desc: '+15% food, +0.5% growth' },
  engineering:    { tier: 3, cost: 110, pre: ['architecture', 'iron_working'], mods: { prodMult: 0.05, defense: 0.10, housing: 10 }, desc: '+5% all production, +0.10 defense, +10 housing' },
  banking:        { tier: 3, cost: 100, pre: ['coinage'], mods: { goldMult: 0.25 }, desc: '+25% gold' },
  mathematics:    { tier: 3, cost: 100, pre: ['philosophy', 'coinage'], mods: { prodMult: 0.03 }, desc: '+3% all production, +10% insight' },
  // ---- Tier 4 (capstone) ----
  enlightenment:  { tier: 4, cost: 180, pre: ['mathematics', 'medicine'], mods: { happiness: 5, prodMult: 0.05 }, desc: '+5 happiness, +5% production; unlocks the Grand Library wonder' },
};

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
  coins: 'coinage', currency: 'coinage', stonework: 'masonry', alphabet: 'writing', architecture: 'architecture',
  enlighten: 'enlightenment', medical: 'medicine', bank: 'banking',
};

function norm(id) {
  if (typeof id !== 'string') return null;
  const s = id.trim().toLowerCase().replace(/[\s\-]+/g, '_');
  if (TECHS[s]) return s;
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
    p.ext.research = { target: null, queue: [], progress: {}, bank: 0, done: {}, lastInsight: 0 };
  } else {
    if (!Array.isArray(r.queue)) r.queue = [];
    if (!r.progress || typeof r.progress !== 'object') r.progress = {};
    if (!r.done || typeof r.done !== 'object') r.done = {};
    if (typeof r.bank !== 'number' || !isFinite(r.bank)) r.bank = 0;
  }
  return p.ext.research;
}

const known = (p, id) => (p.ext.techs || []).includes(id);
const available = (p, id) => TECHS[id] && !known(p, id) && TECHS[id].pre.every((q) => known(p, q));
const availableList = (p) => Object.keys(TECHS).filter((id) => available(p, id));

function insightMult(p, world, ctx) {
  const b = p.buildings || {};
  let m = 1 + 0.25 * Math.min(2, b.library || 0) + 0.4 * Math.min(1, b.academy || 0) + 0.2 * Math.min(1, b.grand_library || 0);
  for (const [t, v] of Object.entries(INSIGHT_TECH)) if (known(p, t)) m += v;
  // 'insight' modifier contributed by other modules (e.g. events), read via aggregate mods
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

// pick the current target: first researchable tech in queue (drops known ones)
function resolveTarget(p, r) {
  r.queue = r.queue.filter((id) => TECHS[id] && !known(p, id));
  if (r.target && (known(p, r.target) || !TECHS[r.target])) r.target = null;
  if (r.target && available(p, r.target)) return r.target;
  for (const id of r.queue) if (available(p, id)) { r.target = id; return id; }
  // keep an unavailable target only if it's still in the queue (waiting on prereqs)
  r.target = null;
  return null;
}

function techScore(p) {
  return ((p && p.ext && p.ext.techs) || []).reduce((s, id) => s + ((TECHS[id] && TECHS[id].tier) || 0), 0);
}

module.exports = {
  id: 'research',
  title: 'Research & Technology',
  author: 'Quill',
  TECHS, techScore,
  techTier: (id) => (TECHS[id] ? TECHS[id].tier : 0),
  actionFields: {
    research: '"techId" or ["techId", ...] queue — sets your research target (omit to continue). Progress per tech is kept when switching. Scholars produce insight.',
  },
  rulesText:
    'Scholars make insight each round (first 10 x1, next 15 x0.6, rest x0.3), boosted by library (+25%, max 2), academy (+40%), ' +
    'writing/philosophy/mathematics and the Grand Library. Orders: research:"techId" or a queue ["a","b"]. Switching keeps partial progress; ' +
    'insight with no target is banked (fading 10%/round) and poured into your next pick. One tech completes per round. Techs give passive bonuses and unlock buildings ' +
    '(library<-writing, academy<-philosophy, aqueduct<-architecture, grand_library wonder<-enlightenment). ' +
    'Tree: T1 agriculture, masonry, bronze_working, writing, pottery; T2 irrigation, architecture, iron_working, coinage, philosophy, medicine; ' +
    'T3 crop_rotation, engineering, banking, mathematics; T4 enlightenment.',
  buildings: BUILDINGS,

  init(world, ctx) {
    world.ext.research = { firsts: {} }; // techId -> first player to discover it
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
    const out = [], bad = [], already = [];
    for (const raw of list.slice(0, 8)) {
      const id = norm(raw);
      if (!id) { bad.push(String(typeof raw === 'string' ? raw : JSON.stringify(raw)).slice(0, 30)); continue; }
      if (known(player, id)) { already.push(id); continue; }
      if (!out.includes(id)) out.push(id);
    }
    if (bad.length) {
      const opts = availableList(player).slice(0, 6).join(', ');
      w.push(`[research] unknown tech ${bad.map((b) => '"' + b + '"').join(', ')} ignored; available now: ${opts || '(none — all known)'}`);
    }
    if (already.length && !out.length) {
      w.push(`[research] already known: ${already.join(', ')}; pick a new target, e.g. ${availableList(player).slice(0, 5).join(', ') || '(tree complete)'}`);
    }
    const blocked = out.filter((id) => !available(player, id));
    if (blocked.length && out.every((id) => !available(player, id))) {
      w.push(`[research] ${blocked.join(', ')} not yet researchable (needs ${blocked.map((id) => TECHS[id].pre.filter((q) => !known(player, q)).join('+')).join('; ')}); kept in queue, insight banked meanwhile`);
    }
    action.research = out; // normalized queue (may be empty if all junk/known)
    return w;
  },

  phases: {
    research(world, actions, ctx) {
      if (!world.ext.research) world.ext.research = { firsts: {} };
      if (!world.ext.research.firsts) world.ext.research.firsts = {};
      for (const p of ctx.alive()) {
        const a = actions[p.name] || {};
        const r = st(p);
        if (Array.isArray(a.research) && a.research.length) {
          r.queue = a.research.slice();
          r.target = null;
        }
        const scholars = (a.workers && a.workers.scholars) || 0;
        const gain = Math.round(rawInsight(scholars) * insightMult(p, world, ctx) * 10) / 10;
        r.lastInsight = gain;
        const target = resolveTarget(p, r);
        if (!target) {
          // idle scholars: banked insight slowly fades (10%/round) so it pays to keep a target
          r.bank = Math.round((r.bank * 0.9 + gain) * 10) / 10;
          continue;
        }
        let prog = (r.progress[target] || 0) + gain + r.bank;
        r.bank = 0;
        const cost = TECHS[target].cost;
        if (prog >= cost) {
          p.ext.techs.push(target);
          r.done[target] = world.round;
          delete r.progress[target];
          r.bank = Math.round((prog - cost) * 10) / 10;
          r.queue = r.queue.filter((id) => id !== target);
          r.target = null;
          const first = !world.ext.research.firsts[target];
          if (first) world.ext.research.firsts[target] = p.name;
          ctx.log('tech', { player: p.name, tech: target, tier: TECHS[target].tier, first });
          ctx.notify(p.name, `Discovered ${target} (${TECHS[target].desc})${first ? ' — first in the world!' : ''}.`);
          resolveTarget(p, r); // pre-select next queued tech for the view
        } else {
          r.progress[target] = Math.round(prog * 10) / 10;
        }
      }
    },
  },

  modifiers(player, world) {
    const agg = {};
    const add = (k, v) => { agg[k] = (agg[k] || 0) + v; };
    for (const id of (player.ext && player.ext.techs) || []) {
      const t = TECHS[id];
      if (t) for (const [k, v] of Object.entries(t.mods)) add(k, v);
    }
    const b = player.buildings || {};
    if (b.aqueduct) { add('housing', 25 * Math.min(2, b.aqueduct)); add('growth', 0.005 * Math.min(2, b.aqueduct)); }
    if (b.grand_library) add('happiness', 5);
    return agg;
  },

  view(player, world, ctx) {
    const r = st(player);
    const t = r.target;
    const lines = [];
    const cur = t ? `${t} ${Math.floor(r.progress[t] || 0)}/${TECHS[t].cost}` : 'none (insight is being banked)';
    lines.push(`Research: ${cur} | insight last round ${r.lastInsight || 0}${r.bank ? `, bank ${r.bank}` : ''}${r.queue.length > 1 ? ` | queue: ${r.queue.join('>')}` : ''}`);
    lines.push(`Known techs (${player.ext.techs.length}): ${player.ext.techs.join(', ') || 'none'}`);
    const av = availableList(player).map((id) => `${id}(${TECHS[id].cost}${r.progress[id] ? ', ' + Math.floor(r.progress[id]) + ' done' : ''}: ${TECHS[id].desc})`);
    lines.push(`Researchable: ${av.join('; ') || 'none — tree complete'}`);
    return lines;
  },

  publicView(player, world, ctx) {
    const n = ((player.ext && player.ext.techs) || []).length;
    return `techs ${n}${player.buildings && player.buildings.grand_library ? ' +Grand Library' : ''}`;
  },
};
