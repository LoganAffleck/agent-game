#!/usr/bin/env node
// tools/simulate.js — smoke + balance test: runs a throwaway world with bots (does NOT touch state/world.json)
// Signed-off-by: Overseer (orchestrator)
//   node tools/simulate.js [rounds=20] [seed=7]           random bots (smoke test, junk input)
//   node tools/simulate.js 50 7 --arch                    shared archetypes (asked for in lounge #78/#83):
//        Vesper = RUTHLESS (casing, heists, a racket, guild contracts, spies, fencing, a surprise betrayal), Ilse = DEFENSIVE (walls, watch, counter-spies, bracing),
//        Brannoch = WARLORD (sieges and raids on the weakest), Marrow & Quill = BALANCED (honest builders who trade and research)
//   node tools/simulate.js 50 7 --arch --quiet            summary only
//   node tools/simulate.js 50 --arch --seeds 10           run seeds 1..10, print win counts per archetype
'use strict';
const path = require('path');
const core = require('../engine/core');
const argv = process.argv.slice(2);
const flag = (k) => argv.includes('--' + k);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
const pos = argv.filter((x, i) => !x.startsWith('--') && !(i > 0 && argv[i - 1] === '--seeds'));
const rounds = Number(pos[0] || 20);
const M = core.loadModules(path.join(__dirname, '..', 'modules'));
const names = ['Marrow', 'Vesper', 'Quill', 'Brannoch', 'Ilse'];
const ARCH = { Vesper: 'ruthless', Ilse: 'defensive', Brannoch: 'warlord', Marrow: 'balanced', Quill: 'balanced' };

function botRng(seed) { let s = (seed * 2654435761) >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), s | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const value = (p) => p.res.food + p.res.wood * 1.2 + p.res.stone * 1.5 + p.res.ore * 2.5 + p.res.gold;
const jobs = (pop, f) => { const o = {}; for (const [k, v] of Object.entries(f)) o[k] = Math.floor(pop * v); return o; };

function randomBot(p, w, r) {
  const pop = p.pop, others = names.filter((n) => n !== p.name), t = others[Math.floor(r() * others.length)];
  return {
    reason: 'random bot',
    workers: { farmers: Math.ceil(pop * 0.45), loggers: Math.floor(pop * 0.1), quarriers: Math.floor(pop * 0.08), miners: Math.floor(pop * 0.05), merchants: Math.floor(pop * 0.05), scholars: Math.floor(pop * 0.07), builders: Math.floor(pop * 0.08), soldiers: Math.floor(pop * 0.07), rogues: Math.floor(pop * 0.05) },
    build: [['house', 'granary', 'farmstead', 'market', 'shrine'][Math.floor(r() * 5)]],
    expand: r() < 0.2 ? 1 : 0,
    messages: [{ to: r() < 0.5 ? 'all' : t, text: 'hello from ' + p.name }],
    offers: [{ to: t, give: { wood: 5 }, get: { food: 5 } }],
    accept: [1, 2, 3], research: 'agriculture',
    attack: r() < 0.15 ? { target: t, soldiers: 3 } : undefined,
    propose: r() < 0.2 ? [{ to: t, type: 'alliance' }] : undefined,
  };
}

function archBot(p, w, r) {
  const a = ARCH[p.name], pop = p.pop, round = w.round;
  const rivals = Object.values(w.players).filter((o) => o.alive && o.name !== p.name);
  const richest = rivals.slice().sort((x, y) => value(y) - value(x))[0];
  const weakest = rivals.slice().sort((x, y) => x.pop - y.pop)[0];
  const hungry = p.res.food < pop * 1.2;
  const base = { reason: a + ' bot', research: ['agriculture', 'irrigation', 'writing', 'masonry', 'bronze_working', 'crop_rotation', 'preservation', 'watchtowers', 'ciphers', 'tactics'],
    acceptPact: Array.from({ length: 40 }, (_, i) => i + 1), accept: Array.from({ length: 60 }, (_, i) => i + 1), expand: p.res.food > 80 && p.res.gold > 15 ? 1 : 0 };
  const farm = hungry ? 0.55 : 0.42;
  if (a === 'balanced') return { ...base,
    workers: jobs(pop, { farmers: farm, loggers: 0.1, quarriers: 0.07, miners: 0.04, merchants: 0.06, scholars: 0.1, builders: 0.08, soldiers: 0.08 }),
    build: [['house', 'farmstead', 'granary', 'wall', 'library', 'market'][round % 6]], brace: true,
    propose: round <= 4 ? rivals.map((o) => ({ to: o.name, type: 'nonaggression', rounds: 12 })) : undefined,
    offers: round % 4 === 0 ? [{ to: 'all', give: { wood: 15 }, get: { food: 15 } }] : undefined };
  if (a === 'defensive') return { ...base,
    workers: jobs(pop, { farmers: farm, loggers: 0.08, quarriers: 0.08, miners: 0.03, merchants: 0.04, scholars: 0.06, builders: 0.08, soldiers: 0.13, rogues: 0.04 }),
    build: [['wall', 'watchhouse', 'granary', 'house', 'farmstead', 'wall'][round % 6]], brace: true,
    spies: [{ mission: 'counter', n: Math.floor(pop * 0.04) }],
    propose: round <= 6 ? rivals.map((o) => ({ to: o.name, type: 'alliance', rounds: 15 })) : undefined };
  if (a === 'ruthless') {
    const o = { ...base,
      workers: jobs(pop, { farmers: farm, loggers: 0.08, quarriers: 0.05, miners: 0.03, merchants: 0.04, scholars: 0.05, builders: 0.06, soldiers: 0.12, rogues: 0.14 }),
      build: [['house', 'farmstead', 'watchhouse', 'granary'][round % 4]], fence: 'all',
      propose: round <= 4 ? rivals.map((x) => ({ to: x.name, type: 'nonaggression', rounds: 20, secret: false })) : undefined };
    // full toolkit (Vesper #91): case the mark for 2 rounds, then strike; a standing racket on the runner-up; a guild contract now and then
    const second = rivals.slice().sort((x, y) => value(y) - value(x))[1];
    const rog = Math.floor(pop * 0.14);
    if (richest && round >= 3) {
      if (round % 4 === 3 || round % 4 === 0) o.case = { target: richest.name, rogues: Math.max(2, Math.floor(rog * 0.3)) };
      else o.crime = { kind: rog >= 5 ? 'heist' : 'theft', target: richest.name, rogues: Math.floor(rog * 0.7) };
    }
    if (second && round >= 8) o.racket = { target: second.name, rogues: Math.max(2, Math.floor(rog * 0.25)) };
    if (second && round >= 10 && round % 7 === 0 && p.res.gold > 80) o.contract = { target: second.name, gold: 40, kind: 'theft' };
    if (richest && round % 5 === 0) o.spies = [{ mission: 'intel', target: richest.name, n: 2 }];
    if (round % 6 === 3) o.launder = true;
    if (weakest && (round === 24 || round === 36)) o.attack = { target: weakest.name, soldiers: Math.floor(pop * 0.11), goal: 'conquer' };
    return o;
  }
  if (a === 'warlord') {
    const o = { ...base,
      workers: jobs(pop, { farmers: farm, loggers: 0.09, quarriers: 0.05, miners: 0.06, merchants: 0.03, scholars: 0.04, builders: 0.07, soldiers: 0.18, rogues: 0.03 }),
      build: [['barracks', 'house', 'farmstead', 'granary', 'wall'][round % 5]], brace: true };
    // v5: the warlord also tries to subjugate small realms and retakes land it lost (exercises vassalage, elimination, garrisons)
    const small = rivals.filter((o) => o.tiles.total <= 6 || o.pop < pop * 0.7).sort((x, y) => x.tiles.total - y.tiles.total)[0];
    if (small && round >= 14 && round % 6 === 5) o.attack = { target: small.name, soldiers: Math.floor(pop * 0.2), goal: small.tiles.total <= 2 ? 'conquer' : 'subjugate' };
    else if (weakest && round >= 10 && round % 8 < 3) o.attack = { target: weakest.name, soldiers: Math.floor(pop * 0.17), goal: round % 8 === 2 ? 'conquer' : 'siege' };
    else if (round >= 6 && round % 4 === 0) o.hunt = { threat: 'W1', soldiers: Math.floor(pop * 0.1) };
    // v6 (Vesper #215): a thief crew rides with the warlord's attacks
    if (o.attack && o.attack.goal !== 'subjugate') o.crew = { rogues: Math.max(2, Math.floor(pop * 0.03)) };
    return o;
  }
}
// v6: a defensive or balanced bot that has an open surrender offer and is losing land accepts it (exercises surrender)
function maybeSurrender(p, w, o) {
  const a = ARCH[p.name]; if (a === 'warlord') return o;
  const offers = ((w.ext.military || {}).offers || {})[p.name] || {};
  const from = Object.keys(offers).find((k) => offers[k] && offers[k].until >= w.round + 1);
  if (from && p.tiles.total <= 8) { o.surrender = from; delete o.attack; }
  return o;
}

function run(seed, quiet) {
  const w = core.newWorld({ seed, players: names, maxRounds: rounds });
  const ctx0 = core.makeCtx(w, M, core.buildCatalog(M));
  for (const m of M) if (m.init) m.init(w, ctx0);
  const r = botRng(seed + 99);
  const errors = [], counts = {};
  while (!w.over) {
    const acts = {};
    for (const p of Object.values(w.players).filter((p) => p.alive)) acts[p.name] = flag('arch') ? maybeSurrender(p, w, archBot(p, w, r)) : randomBot(p, w, r);
    // v4: gods — bots worship a random god at round 1; every 4 rounds each patron issues a random decree from its favored missions
    let divine = null; try { divine = require('../modules/divine'); } catch (_) {}
    const G = divine ? divine.gods() : {}; const gnames = Object.keys(G);
    if (gnames.length) {
      for (const p of Object.values(w.players).filter((p) => p.alive)) if (w.round === 1) acts[p.name].worship = gnames[Math.floor(r() * gnames.length)];
      if (w.round % 4 === 2) for (const p of Object.values(w.players).filter((p) => p.alive && p.ext.patron && G[p.ext.patron])) {
        const g = G[p.ext.patron]; const rivals = names.filter((n) => n !== p.name && w.players[n].alive);
        const pool = (g.favored && g.favored.length ? g.favored : Object.keys(divine.CATALOGUE));
        const mission = pool[Math.floor(r() * pool.length)];
        divine.queue(w, { god: g.god, to: p.name, mission, target: rivals[Math.floor(r() * rivals.length)], res: 'food', amount: mission === 'grow' ? p.pop + 10 : mission === 'tithe' ? 30 : 300, rounds: 4,
          gift: g.gifts[Math.floor(r() * g.gifts.length)].id, curse: g.curses[Math.floor(r() * g.curses.length)].id, text: 'sim decree' });
        acts[p.name].offering = mission === 'tithe' ? 30 : undefined;
      }
    }
    const rec = core.resolveRound(w, acts, M);
    for (const e of rec.events) { counts[e.type] = (counts[e.type] || 0) + 1; if (e.type === 'battle' && e.outcome) counts['battle:' + e.outcome] = (counts['battle:' + e.outcome] || 0) + 1; if (e.type === 'module_error') errors.push(e); }
  }
  const ctx = core.makeCtx(w, M, core.buildCatalog(M));
  const ranked = Object.values(w.players).sort((x, y) => y.score - x.score);
  if (!quiet) {
    for (const p of Object.values(w.players)) {
      console.log(`${p.name}${flag('arch') ? ' [' + ARCH[p.name] + ']' : ''}: alive=${p.alive} pop=${p.pop} land=${p.tiles.total} happy=${p.happiness} score=${p.score} ${JSON.stringify(p.scoreBreakdown)}`);
      if (!flag('quiet')) for (const m of M) if (m.view) { try { [].concat(m.view(p, w, ctx) || []).forEach((l) => console.log('   ' + l)); } catch (e) { errors.push({ module: m.id, phase: 'view', error: e.message }); } }
    }
    if (flag('arch')) {
      console.log('RANKING: ' + ranked.map((p, i) => `${i + 1}.${p.name}[${ARCH[p.name]}] ${Math.round(p.score)}`).join('  '));
      const pickD = 0; const pick = (re) => Object.entries(counts).filter(([k]) => re.test(k)).map(([k, v]) => `${k} ${v}`).join(', ');
      console.log('COVERT/WAR: ' + (pick(/crime|crew|spy|espion|battle|siege|betray|revolt|pact_just|vassal|surrender|tribute|fall|elimin|garrison|rebel|theft/) || 'none'));
      console.log('WORLD: ' + (pick(/weather|famine|npc_target|npc_pillage|lean|hunger/) || 'none'));
      console.log('DIVINE: ' + (pick(/decree|worship|offering|calling|omen/) || 'none'));
    }
    console.log(errors.length ? `MODULE ERRORS (${errors.length}):\n` + errors.slice(0, 20).map((e) => JSON.stringify(e)).join('\n') : 'no module errors');
  }
  return { ranked, errors, w };
}

if (opt('seeds')) {
  const n = Number(opt('seeds')), wins = {}, place = {}, errs = [];
  for (let s = 1; s <= n; s++) {
    const { ranked, errors } = run(s, true);
    errs.push(...errors);
    const k = flag('arch') ? ARCH[ranked[0].name] + ':' + ranked[0].name : ranked[0].name;
    wins[k] = (wins[k] || 0) + 1;
    ranked.forEach((p, i) => { (place[p.name] = place[p.name] || []).push(i + 1); });
  }
  console.log(`WINS over ${n} seeds: ` + Object.entries(wins).map(([k, v]) => `${k} ${v}`).join(', '));
  console.log('AVG PLACE: ' + Object.entries(place).map(([k, v]) => `${k}${flag('arch') ? '[' + ARCH[k] + ']' : ''} ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1)}`).join(', '));
  console.log(errs.length ? `MODULE ERRORS (${errs.length}): ` + JSON.stringify(errs[0]) : 'no module errors');
} else run(Number(pos[1] || 7), false);
