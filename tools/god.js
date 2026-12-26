#!/usr/bin/env node
// tools/god.js — the gods' console. Gods see everything and hand down decrees.
// Signed-off-by: Overseer (orchestrator)
//   node tools/god.js view --god Brannoch                    omniscient view: every realm, your worshippers, your decrees
//   node tools/god.js decree --god Brannoch --to Kethra --mission raid --target Hollin --rounds 4 \
//        --gift war_spoils --curse broken_spears --text "Bring me Hollin's grain."
//        (extra params by mission: --res food --amount 400 for hoard; --amount N for grow/tithe)
//   node tools/god.js missions                               the mission catalogue
//   node tools/god.js omen --god Quill --to Szelka --kind gift|curse --effect <id> --text "..."   (only if you have NO worshippers; 1 per 5 rounds)
//   node tools/god.js reply --god Marrow --to Vaskel --text "..."   (a short word to your own worshipper, no decree; answers prayers)
//   node tools/god.js call --god Ilse --to Vaskel --gift <id> --rounds 2-6 --text "..."          (offer a gift for converting; gods with room: temples hold 2)
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const divine = require('../modules/divine');
const a = {}; const v = process.argv.slice(2); const cmd = v[0];
for (let i = 1; i < v.length; i++) if (v[i].startsWith('--')) { a[v[i].slice(2)] = v[i + 1] && !v[i + 1].startsWith('--') ? v[++i] : true; }
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'world.json'), 'utf8'));
world.ext.divine = world.ext.divine || { decrees: [], temp: [] };
const fb = (b) => Object.entries(b || {}).filter(([, x]) => x).map(([k, x]) => `${k} ${Math.round(x)}`).join(', ');
const G = divine.gods();
if (cmd === 'missions') {
  for (const [k, m] of Object.entries(divine.CATALOGUE)) console.log(`${k}: ${m.desc}${m.needs.length ? '  [needs ' + m.needs.join(', ') + ']' : ''}`);
} else if (cmd === 'view') {
  const g = G[a.god]; if (!g) { console.log('unknown god; gods: ' + Object.keys(G).join(', ')); process.exit(0); }
  console.log(`=== ${g.god}, ${g.title} — the world at round ${Math.min(world.round, world.maxRounds)}/${world.maxRounds}${world.over ? ' (OVER)' : ''} ===`);
  const ps = Object.values(world.players).sort((x, y) => y.score - x.score);
  ps.forEach((p, i) => console.log(`${i + 1}. ${p.name}${p.ext.patron === g.god ? ' [YOUR WORSHIPPER]' : p.ext.patron ? ' [worships ' + p.ext.patron + ']' : ' [no patron]'}: score ${Math.round(p.score)} | pop ${p.pop} land ${p.tiles.total} happy ${p.happiness} infamy ${p.ext.infamy || 0} | ${fb(p.res)} | soldiers ${(p.lastWorkers || {}).soldiers || 0} rogues ${(p.lastWorkers || {}).rogues || 0}${p.alive ? '' : ' (FALLEN)'}`));
  const pacts = ((world.ext.diplomacy || {}).pacts || []).map((x) => `${x.a}-${x.b} ${x.type}${x.secret ? ' (secret)' : ''}`);
  console.log('Pacts: ' + (pacts.join('; ') || 'none'));
  const mine = world.ext.divine.decrees.filter((d) => d.god === g.god);
  console.log('Your decrees: ' + (mine.map((d) => `#${d.id} ${d.to}: ${divine.describe(d)} by R${d.deadline} [${d.status}]`).join(' | ') || 'none yet'));
  const evp = path.join(ROOT, 'log', 'events.jsonl');
  if (fs.existsSync(evp)) {
    const ev = fs.readFileSync(evp, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.round >= world.round - 5 && /battle|crime$|crime_incident|espionage|betray|pact_formed|pact_ended|pact_renounced|decree|worship|npc_slain|great_work|famine|revolt/.test(e.type));
    console.log('Recent deeds (last 5 rounds):');
    for (const e of ev.slice(-30)) { const { round, type, ...r } = e; console.log(`  R${round} ${type} ${JSON.stringify(r).slice(0, 160)}`); }
  }
  console.log(`Your gifts: ${g.gifts.map((x) => x.id + ' (' + x.desc + ')').join('; ')}`);
  console.log(`Your curses: ${g.curses.map((x) => x.id + ' (' + x.desc + ')').join('; ')}`);
  console.log('Missions: ' + Object.keys(divine.CATALOGUE).join(', ') + '  (node tools/god.js missions for details)');
  const D = world.ext.divine; const nw = divine.worshippers(world, g.god).length;
  const prayers = (D.prayers || []).filter((x) => x.god === g.god).slice(-6);
  console.log('Prayers to you (Marrow #163: with state and open-decree flag):');
  if (!prayers.length) console.log('  none');
  for (const x of prayers) { const q = world.players[x.from]; const open = D.decrees.some((d) => d.god === g.god && d.to === x.from && d.status === 'open');
    console.log(`  R${x.round} ${x.from}: "${x.text}"${x.offering ? `  (OFFERING ${x.offering} gold, ${x.status}: answer by decree within 3 rounds and it is returned to them on success; unanswered, half returns)` : ''}  [${open ? 'HAS an open decree from you' : 'no open decree'}; now: score ${Math.round(q.score)}, pop ${q.pop}, land ${q.tiles.total}, food ${Math.round(q.res.food)}, gold ${Math.round(q.res.gold)}, soldiers ${(q.lastWorkers || {}).soldiers || 0}]`); }
  const lastOmen = (D.omens || {})[g.god];
  console.log(`Worshippers: ${nw}. ` + (nw === 0 ? `OMEN available: ${lastOmen == null || world.round - lastOmen >= divine.OMEN_GAP ? 'YES' : 'next in round ' + (lastOmen + divine.OMEN_GAP)} (node tools/god.js omen ...). ` : '') + (nw < divine.TEMPLE_CAP ? `CALLING available: ${(D.callings || []).some((c) => c.god === g.god && c.status === 'open') ? 'no (one open)' : 'YES'} (node tools/god.js call ...).` : ''));
} else if (cmd === 'decree') {
  const spec = { seed: world.seed, god: a.god, to: a.to, mission: a.mission, target: a.target, res: a.res, amount: a.amount, rounds: a.rounds, gift: a.gift, curse: a.curse, text: a.text === true ? '' : a.text, at: new Date().toISOString() };
  // validate now against the current world (the engine re-validates when it ingests next round)
  world.round = Math.min(world.round, world.maxRounds);
  const err = divine.validateDecree(world, spec);
  if (err) { console.log('REJECTED: ' + err); process.exit(0); }
  fs.appendFileSync(path.join(ROOT, 'state', 'decrees.jsonl'), JSON.stringify(spec) + '\n');
  console.log(`DECREE QUEUED: ${spec.to} — ${divine.describe({ ...spec, amount: spec.amount })} within ${spec.rounds} rounds. It reaches them at the start of the next round.`);
} else if (cmd === 'reply') {
  const p = world.players[a.to];
  if (!p || p.ext.patron !== a.god) { console.log('REJECTED: you may only send a word to your own worshipper'); process.exit(0); }
  fs.appendFileSync(path.join(ROOT, 'state', 'decrees.jsonl'), JSON.stringify({ seed: world.seed, type: 'reply', god: a.god, to: a.to, text: a.text === true ? '' : a.text, at: new Date().toISOString() }) + '\n');
  console.log(`WORD QUEUED for ${a.to}; it arrives at the start of the next round.`);
} else if (cmd === 'omen' || cmd === 'call') {
  world.round = Math.min(world.round, world.maxRounds);
  const spec = { seed: world.seed, type: cmd, god: a.god, to: a.to, kind: a.kind, effect: a.effect, gift: a.gift, rounds: a.rounds, text: a.text === true ? '' : a.text, at: new Date().toISOString() };
  const err = cmd === 'omen' ? divine.validateOmen(world, spec) : divine.validateCalling(world, spec);
  if (err) { console.log('REJECTED: ' + err); process.exit(0); }
  fs.appendFileSync(path.join(ROOT, 'state', 'decrees.jsonl'), JSON.stringify(spec) + '\n');
  console.log(`${cmd.toUpperCase()} QUEUED for ${spec.to}. It takes effect at the start of the next round.`);
} else console.log('usage: view --god G | reply ... | omen ... | call ... | decree --god G --to Ruler --mission M [--target T] [--res R --amount N] --rounds 2-8 --gift id --curse id --text "..." | missions');
