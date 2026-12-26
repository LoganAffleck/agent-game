#!/usr/bin/env node
// tools/test-divine.js — end-to-end test of the divine engine and the SAME validators tools/god.js uses (v4 lesson: the console bug
// slipped through because the simulator never went through the console path).  node tools/test-divine.js  -> prints PASS/FAIL lines
// Signed-off-by: Overseer (orchestrator)
'use strict';
const path = require('path');
const core = require('../engine/core');
const divine = require('../modules/divine');
const M = core.loadModules(path.join(__dirname, '..', 'modules'));
const G = divine.gods(); const gn = Object.keys(G);
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const names = ['A', 'B', 'C', 'D', 'E'];
const w = core.newWorld({ seed: 99, players: names, maxRounds: 30 });
const c0 = core.makeCtx(w, M, core.buildCatalog(M)); for (const m of M) if (m.init) m.init(w, c0);
const idle = (extra = {}) => Object.fromEntries(names.filter((n) => w.players[n].alive).map((n) => [n, { reason: 't', workers: { farmers: Math.floor(w.players[n].pop * 0.6) }, ...(extra[n] || {}) }]));
// round 1: A,B worship god0; C worships god1; D,E worship god2 -> god3/god4 unworshipped
core.resolveRound(w, idle({ A: { worship: gn[0] }, B: { worship: gn[0] }, C: { worship: gn[1] }, D: { worship: gn[2] }, E: { worship: gn[2] } }), M);
ok(w.players.A.ext.patron === gn[0], 'worship sets patron');
// console validators (exactly what god.js calls)
const g0 = G[gn[0]];
const spec = { god: gn[0], to: 'A', mission: 'grow', amount: 1, rounds: 3, gift: g0.gifts[0].id, curse: g0.curses[0].id, text: 't' };
ok(divine.validateDecree(w, spec) === null, 'validateDecree accepts a valid decree (console path)');
ok(typeof divine.validateDecree(w, { ...spec, to: 'C' }) === 'string', 'validateDecree rejects a non-worshipper');
divine.queue(w, spec);
const hold = { god: gn[0], to: 'B', mission: 'defend', rounds: 2, gift: g0.gifts[0].id, curse: g0.curses[0].id, text: 'hold' };
ok(divine.validateDecree(w, hold) === null, 'defend decree validates'); divine.queue(w, hold);
const g3 = G[gn[3]];
const omen = { type: 'omen', god: gn[3], to: 'C', kind: 'gift', effect: g3.gifts[0].id, text: 'o' };
ok(divine.validateOmen(w, omen) === null, 'unworshipped god may cast an omen'); divine.queue(w, omen);
ok(typeof divine.validateOmen(w, { ...omen, god: gn[0] }) === 'string', 'worshipped god may not cast an omen');
const g4 = G[gn[4]];
const call = { type: 'call', god: gn[4], to: 'C', gift: g4.gifts[0].id, rounds: 3, text: 'c' };
ok(divine.validateCalling(w, call) === null, 'calling validates'); divine.queue(w, call);
let rec = core.resolveRound(w, idle({ A: { pray: 'send me a war' } }), M);
const t = (ty) => rec.events.filter((e) => e.type === ty).length;
ok(t('decree') === 2, 'two decrees issued'); ok(t('omen') === 1, 'omen applied'); ok(t('calling') === 1, 'calling sent'); ok(t('prayer') === 1, 'prayer recorded');
ok(t('decree_fulfilled') >= 1, 'grow decree fulfilled immediately');
ok(typeof divine.validateOmen(w, omen) === 'string', 'omen cooldown enforced');
rec = core.resolveRound(w, idle({ C: { worship: gn[4] } }), M);
ok(rec.events.some((e) => e.type === 'calling_answered'), 'conversion answers the calling');
rec = core.resolveRound(w, idle(), M);
const dd = w.ext.divine.decrees.find((d) => d.mission === 'defend');
ok(dd && dd.status === 'fulfilled', 'defend (hold) fulfilled at deadline when unattacked');
// v6: temples hold two. god0 has A,B; D tries to join god0 -> refused
rec = core.resolveRound(w, idle({ D: { worship: gn[0] } }), M);
ok(w.players.D.ext.patron === gn[2] && rec.events.some((e) => e.type === 'worship_refused'), 'full temple refuses a third worshipper');
// v6: convert's first decree pays twice (C converted to god4 above)
const g4b = G[gn[4]];
divine.queue(w, { god: gn[4], to: 'C', mission: 'grow', amount: 1, rounds: 3, gift: g4b.gifts[0].id, curse: g4b.curses[0].id, text: 'first' });
rec = core.resolveRound(w, idle(), M);
const ful = rec.events.find((e) => e.type === 'decree_fulfilled' && e.to === 'C');
ok(ful && /twice/.test(ful.note || ''), "convert's first decree pays its gift twice");
// v6: offering with a prayer -> answered decree returns it on success; unanswered -> half back after 3 rounds
w.players.A.res.gold += 100; w.players.B.res.gold += 100;
rec = core.resolveRound(w, idle({ A: { pray: 'take my gold', offering: 40 }, B: { pray: 'hear me', offering: 40 } }), M);
divine.queue(w, { god: gn[0], to: 'A', mission: 'grow', amount: 1, rounds: 3, gift: g0.gifts[0].id, curse: g0.curses[0].id, text: 'paid' });
rec = core.resolveRound(w, idle(), M);
const fa = rec.events.find((e) => e.type === 'decree_fulfilled' && e.to === 'A');
ok(fa && /offering of 40 gold returned/.test(fa.note || ''), 'answered offering returns on fulfilment');
for (let i = 0; i < 3; i++) rec = core.resolveRound(w, idle(), M);
ok(w.ext.divine.prayers.some((x) => x.from === 'B' && x.status === 'lapsed') , 'unanswered offering lapses (half returned)');
ok(!rec.events.some((e) => e.type === 'module_error'), 'no module errors');
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exit(fails ? 1 : 0);
