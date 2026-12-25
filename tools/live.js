#!/usr/bin/env node
// tools/live.js — exports new board posts, turns and round summaries as one-JSON-object files
// for the live monitor artifact's database. Remembers what it already exported.
// Signed-off-by: Overseer (orchestrator)
//   node tools/live.js [--phase build|play] [--version v3]   -> prints a JSON list of {path, file} to push
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '.live');
const SEEN = path.join(OUT, 'seen.json');
const a = process.argv.slice(2);
const arg = (k, d) => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : d; };
fs.mkdirSync(OUT, { recursive: true });
const seen = fs.existsSync(SEEN) ? JSON.parse(fs.readFileSync(SEEN, 'utf8')) : { board: 0, turns: {}, rounds: 0, status: 0 };
const rd = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
// v5: a new game (different seed) restarts the round/turn counters (v4 lost its first round summaries to a stale counter)
try { const sd = JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'world.json'), 'utf8')).seed; if (seen.seed !== sd) { seen.seed = sd; seen.rounds = 0; seen.turns = {}; } } catch (_) {}
const out = [];
const put = (docPath, obj) => { const f = path.join(OUT, docPath.replace(/\//g, '__') + '.json'); fs.writeFileSync(f, JSON.stringify(obj)); out.push({ path: docPath, file: f }); };
const clip = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s || '');
const fb = (b) => Object.entries(b || {}).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ');
const version = arg('version', 'v3');
let ORDER = ['Marrow', 'Vesper', 'Quill', 'Brannoch', 'Ilse'];
try { ORDER = Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'world.json'), 'utf8')).players); } catch (_) {}
const CHARS = {};
try { for (const f of fs.readdirSync(path.join(ROOT, 'characters'))) if (f.endsWith('.json')) { const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'characters', f), 'utf8')); CHARS[c.name] = c; } } catch (_) {}

// board posts (build-phase reasoning)
const minPost = Number(arg('fromPost', 61));
for (const p of rd(path.join(ROOT, 'board', 'posts.jsonl'))) {
  if (p.id <= seen.board || p.id < minPost) continue;
  put(`board/p${String(p.id).padStart(4, '0')}`, { seq: p.id, author: p.author, tag: p.tag, parent: p.parent || 0, text: clip(p.text, 6000), at: p.at, version });
  seen.board = Math.max(seen.board, p.id);
}

// turns (play-phase reasoning)
const ORD = ['reason', 'workers', 'build', 'expand', '__submittedAt', '__missing'];
for (const c of rd(path.join(ROOT, 'log', 'choices.jsonl'))) {
  const key = `r${String(c.round).padStart(2, '0')}-${c.player}`;
  if (seen.turns[key]) continue;
  const act = c.action || {};
  const extras = Object.entries(act).filter(([k, v]) => !ORD.includes(k) && v != null && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length))
    .map(([k, v]) => `${k}: ${clip(JSON.stringify(v), 220)}`);
  put(`turns/${key}`, {
    seq: c.round * 10 + Math.max(0, ORDER.indexOf(c.player)),
    round: c.round, player: c.player, missing: !!c.missing, reason: clip(c.reason, 1500),
    workers: fb(act.workers), build: (act.build || []).join(', '), expand: act.expand || 0,
    extras: extras.slice(0, 12), warnings: (c.warnings || []).slice(0, 6).map((w) => clip(w, 200)), version,
  });
  seen.turns[key] = 1;
}

// round summaries + status
const SKIP = /^(construction|caravan|trade_offer|trade_cancel|trade_expired|message|feat|expedition_out)$/;
const rounds = rd(path.join(ROOT, 'log', 'rounds.jsonl'));
for (const r of rounds) {
  if (r.round <= seen.rounds) continue;
  const ev = r.events.filter((e) => !SKIP.test(e.type)).slice(0, 40).map((e) => { const { round, type, ...rest } = e; return { type, text: clip(JSON.stringify(rest), 240) }; });
  const msgs = r.events.filter((e) => e.type === 'message').slice(0, 12).map((e) => ({ from: e.from || e.player || '', to: e.to || '', text: clip(e.text || JSON.stringify(e), 300) }));
  put(`rounds/${version}-r${String(r.round).padStart(2, '0')}`, { seq: r.round, round: r.round, events: ev, messages: msgs, counts: r.events.reduce((m, e) => ((m[e.type] = (m[e.type] || 0) + 1), m), {}), version });
  seen.rounds = r.round;
}
// status every call
let world = null;
try { world = JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'world.json'), 'utf8')); } catch (_) {}
seen.status++;
const players = world ? Object.values(world.players).map((p) => ({ name: p.name, alive: p.alive, pop: p.pop, land: p.tiles.total, happy: p.happiness, score: Math.round(p.score * 10) / 10, gold: p.res.gold, food: p.res.food, infamy: (p.ext && p.ext.infamy) || 0, color: (CHARS[p.name] || {}).color || '', epithet: (CHARS[p.name] || {}).epithet || '', creator: (CHARS[p.name] || {}).creator || '' })) : [];
put(`status/s${String(seen.status).padStart(5, '0')}`, {
  seq: seen.status, phase: arg('phase', 'build'), version,
  round: world && arg('phase', 'build') === 'play' ? Math.min(world.round, world.maxRounds) : 0,
  maxRounds: world ? world.maxRounds : 50, over: !!(world && world.over && arg('phase', 'build') === 'play'),
  players: arg('phase', 'build') === 'play' ? players : [], at: new Date().toISOString(), note: arg('note', ''),
});
fs.writeFileSync(SEEN, JSON.stringify(seen));
console.log(JSON.stringify(out));
