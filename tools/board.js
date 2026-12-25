#!/usr/bin/env node
// tools/board.js — the shared design board. Every post must be signed.
// Signed-off-by: Overseer (orchestrator)
//
//   node tools/board.js post --author NAME --tag suggestion|proposal|vote|code|review|note --text "..."
//   node tools/board.js read [--tag X] [--last N]
//   node tools/board.js render          (rebuild board/BOARD.md)
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'board', 'posts.jsonl');
const MD = path.join(__dirname, '..', 'board', 'BOARD.md');
const ROSTER = path.join(__dirname, '..', 'board', 'roster.json');

function args() {
  const a = {}; const v = process.argv.slice(2); a._ = [];
  for (let i = 0; i < v.length; i++) if (v[i].startsWith('--')) { a[v[i].slice(2)] = v[i + 1] && !v[i + 1].startsWith('--') ? v[++i] : true; } else a._.push(v[i]);
  return a;
}
function all() { return fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; }
function render() {
  const posts = all();
  const L = ['# Shared Design Board', '', '_Append-only. Every post is signed by its author. Generated from posts.jsonl._', ''];
  for (const p of posts) L.push(`### #${p.id} [${p.tag}] — ${p.author} · ${p.at}`, '', p.text, '', `— signed, **${p.author}**`, '');
  fs.writeFileSync(MD, L.join('\n'));
}
const a = args();
const cmd = a._[0];
if (cmd === 'post') {
  const roster = fs.existsSync(ROSTER) ? JSON.parse(fs.readFileSync(ROSTER, 'utf8')) : null;
  if (!a.author || a.author === true) { console.log('REJECTED: unsigned post. Use --author NAME.'); process.exit(1); }
  if (roster && !roster.includes(a.author)) { console.log(`REJECTED: ${a.author} is not on the roster (${roster.join(', ')}).`); process.exit(1); }
  const text = a.text && a.text !== true ? a.text : fs.readFileSync(0, 'utf8').trim();
  if (!text) { console.log('REJECTED: empty post'); process.exit(1); }
  const id = all().length + 1;
  const post = { id, at: new Date().toISOString(), author: a.author, tag: a.tag || 'note', text, signature: `— ${a.author}` };
  fs.appendFileSync(FILE, JSON.stringify(post) + '\n');
  render();
  console.log(`posted #${id}`);
} else if (cmd === 'read') {
  let posts = all();
  if (a.tag) posts = posts.filter((p) => p.tag === a.tag);
  if (a.last) posts = posts.slice(-Number(a.last));
  for (const p of posts) console.log(`#${p.id} [${p.tag}] ${p.author}: ${p.text}\n`);
  if (!posts.length) console.log('(board empty)');
} else if (cmd === 'render') { render(); console.log('rendered'); }
else console.log('usage: post --author NAME --tag T --text "..." | read [--tag T] [--last N] | render');
