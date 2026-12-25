#!/usr/bin/env node
// tools/simulate.js — smoke test: runs a throwaway world with random bots (does NOT touch state/world.json)
// Signed-off-by: Overseer (orchestrator)
//   node tools/simulate.js [rounds=20] [seed=7]
'use strict';
const path = require('path');
const core = require('../engine/core');
const rounds = Number(process.argv[2] || 20), seed = Number(process.argv[3] || 7);
const M = core.loadModules(path.join(__dirname, '..', 'modules'));
const names = ['Marrow', 'Vesper', 'Quill', 'Brannoch', 'Ilse'];
const w = core.newWorld({ seed, players: names, maxRounds: rounds });
const ctx0 = core.makeCtx(w, M, core.buildCatalog(M));
for (const m of M) if (m.init) m.init(w, ctx0);
let r = Math.random;
const errors = [];
while (!w.over) {
  const acts = {};
  for (const p of Object.values(w.players).filter((p) => p.alive)) {
    const pop = p.pop;
    const others = names.filter((n) => n !== p.name);
    const t = others[Math.floor(r() * others.length)];
    acts[p.name] = {
      reason: 'random bot',
      workers: { farmers: Math.ceil(pop * 0.45), loggers: Math.floor(pop * 0.1), quarriers: Math.floor(pop * 0.08), miners: Math.floor(pop * 0.05), merchants: Math.floor(pop * 0.05), scholars: Math.floor(pop * 0.07), builders: Math.floor(pop * 0.08), soldiers: Math.floor(pop * 0.07), rogues: Math.floor(pop * 0.05) },
      build: [['house', 'granary', 'farmstead', 'market', 'shrine'][Math.floor(r() * 5)]],
      expand: r() < 0.2 ? 1 : 0,
      // generic module fields bots try; modules should tolerate junk
      messages: [{ to: r() < 0.5 ? 'all' : t, text: 'hello from ' + p.name }],
      offers: [{ to: t, give: { wood: 5 }, get: { food: 5 } }],
      accept: [1, 2, 3],
      research: 'agriculture',
      attack: r() < 0.15 ? { target: t, soldiers: 3 } : undefined,
      propose: r() < 0.2 ? [{ to: t, type: 'alliance' }] : undefined,
    };
  }
  const rec = core.resolveRound(w, acts, M);
  for (const e of rec.events) if (e.type === 'module_error') errors.push(e);
}
const catalog = core.buildCatalog(M);
const ctx = core.makeCtx(w, M, catalog);
for (const p of Object.values(w.players)) {
  console.log(`${p.name}: alive=${p.alive} pop=${p.pop} land=${p.tiles.total} happy=${p.happiness} score=${p.score} ${JSON.stringify(p.scoreBreakdown)}`);
  for (const m of M) if (m.view) { try { [].concat(m.view(p, w, ctx) || []).forEach((l) => console.log('   ' + l)); } catch (e) { errors.push({ module: m.id, phase: 'view', error: e.message }); } }
}
console.log(errors.length ? `MODULE ERRORS (${errors.length}):\n` + errors.slice(0, 20).map((e) => JSON.stringify(e)).join('\n') : 'no module errors');
