#!/usr/bin/env node
// game.js — CLI for Realms of the Lottery Lands
// Signed-off-by: Overseer (orchestrator)
//
//   node game.js new --seed 1234 --players A,B,C
//   node game.js state --player A
//   node game.js act --player A  < orders.json     (submits, waits for the round to resolve, prints your new state)
//   node game.js resolve [--force]                 (resolve the current round; --force fills missing orders with idle turns)
//   node game.js status
'use strict';
const fs = require('fs');
const path = require('path');
const core = require('./engine/core');

const ROOT = __dirname;
const STATE = path.join(ROOT, 'state', 'world.json');
const PENDING = path.join(ROOT, 'state', 'pending');
const LOCK = path.join(ROOT, 'state', '.lock');
const LOG = path.join(ROOT, 'log');
const WAIT_MS = Number(process.env.ROUND_WAIT_MS || 420000);   // how long a submitter waits for others before forcing
const IDLE_AFTER = 2;                                          // a player missing this many rounds in a row is not waited for

function args() {
  const a = { _: process.argv.slice(2) };
  for (let i = 0; i < a._.length; i++) if (a._[i].startsWith('--')) { const k = a._[i].slice(2); const v = a._[i + 1] && !a._[i + 1].startsWith('--') ? a._[++i] : true; a[k] = v; }
  return a;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const load = () => JSON.parse(fs.readFileSync(STATE, 'utf8'));
const save = (w) => { fs.writeFileSync(STATE + '.tmp', JSON.stringify(w, null, 1)); fs.renameSync(STATE + '.tmp', STATE); };
const mods = () => core.loadModules(path.join(ROOT, 'modules'));

async function withLock(fn) {
  for (let i = 0; i < 600; i++) {
    try { fs.mkdirSync(LOCK); break; } catch (e) {
      // stale lock (>60s) protection
      try { if (Date.now() - fs.statSync(LOCK).mtimeMs > 60000) fs.rmdirSync(LOCK); } catch (_) {}
      await sleep(100);
    }
  }
  try { return await fn(); } finally { try { fs.rmdirSync(LOCK); } catch (_) {} }
}

function pendingDir(round) { const d = path.join(PENDING, 'r' + round); fs.mkdirSync(d, { recursive: true }); return d; }
function submitted(round) { const d = pendingDir(round); return Object.fromEntries(fs.readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => [f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'))])); }

function tryResolve(force) {
  const w = load();
  if (w.over) return false;
  const subs = submitted(w.round);
  const alive = Object.values(w.players).filter((p) => p.alive).map((p) => p.name);
  const waitingFor = alive.filter((n) => !subs[n] && (w.idle[n] || 0) < IDLE_AFTER);
  if (waitingFor.length && !force) return false;
  const M = mods();
  for (const n of alive) w.idle[n] = subs[n] ? 0 : (w.idle[n] || 0) + 1;
  const rec = core.resolveRound(w, subs, M);
  fs.appendFileSync(path.join(LOG, 'rounds.jsonl'), JSON.stringify(rec) + '\n');
  for (const [name, a] of Object.entries(rec.actions)) fs.appendFileSync(path.join(LOG, 'choices.jsonl'), JSON.stringify({ round: rec.round, player: name, missing: !!a.__missing, reason: a.reason, action: a, warnings: rec.warnings[name] }) + '\n');
  for (const e of rec.events) fs.appendFileSync(path.join(LOG, 'events.jsonl'), JSON.stringify(e) + '\n');
  // per-player warnings surface in the next view
  for (const [name, ws] of Object.entries(rec.warnings)) if (ws.length) w.players[name].inbox.push(`[R${rec.round}] order warnings: ${ws.join('; ')}`);
  for (const p of Object.values(w.players)) p.inbox = p.inbox.slice(-60);
  save(w);
  return true;
}

function fmtBundle(b) { return Object.entries(b || {}).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ') || '-'; }

function view(name) {
  const w = load();
  const M = mods();
  const p = w.players[name];
  if (!p) return `No such player ${name}`;
  const catalog = core.buildCatalog(M);
  const ctx = core.makeCtx(w, M, catalog);
  const L = [];
  L.push(`=== ${w.game} — ${name} — ROUND ${w.round}/${w.maxRounds}${w.over ? ' — GAME OVER' : ''} ===`);
  if (!p.alive) L.push('Your realm has collapsed. You are out.');
  L.push(`People ${p.pop} (housing ${ctx.housing(p)}) | Happiness ${p.happiness} | Score ${p.score} [${fmtBundle(p.scoreBreakdown)}]`);
  { const m = ctx.mods(p); L.push(`Resources: ${fmtBundle(p.res)} | food storage cap ${200 + (m.foodStorage || 0)} (excess spoils)${p.res.gold > 400 ? ' | gold over 400 loses 3%/round' : ''}`); }
  L.push(`Land ${p.tiles.total}: ${core.TERRAIN.map((t) => `${t} ${p.tiles[t]}`).join(', ')} | Special: ${p.specialDesc}`);
  L.push(`Buildings: ${fmtBundle(p.buildings)}`);
  if (p.lastProduction) L.push(`Last production: ${fmtBundle(p.lastProduction)} | last workers: ${fmtBundle(p.lastWorkers)}`);
  for (const m of M) if (typeof m.view === 'function') { try { const v = m.view(p, w, ctx); if (v) L.push(...[].concat(v)); } catch (e) { L.push(`[${m.id} view error ${e.message}]`); } }
  L.push('--- Rivals ---');
  for (const o of Object.values(w.players)) if (o.name !== name) {
    // v2 fog of war: rivals are seen in rough bands unless some module grants intel (module.reveal(viewer, target, world) === true)
    const seen = M.some((m) => { try { return typeof m.reveal === 'function' && m.reveal(name, o, w) === true; } catch (_) { return false; } });
    const band = (v, step) => { const lo = Math.floor(v / step) * step; return `${lo}-${lo + step}`; };
    let s = seen
      ? `${o.name} [INTEL]: ${o.alive ? '' : '(fallen) '}pop ${o.pop}, land ${o.tiles.total}, happy ${o.happiness}, score ${o.score}, res ${fmtBundle(o.res)}, buildings ${fmtBundle(o.buildings)}`
      : `${o.name}: ${o.alive ? '' : '(fallen) '}pop ~${band(o.pop, o.pop < 100 ? 20 : 100)}, land ${o.tiles.total}, mood ${o.happiness >= 70 ? 'content' : o.happiness >= 40 ? 'uneasy' : 'restless'}, score ~${band(o.score, 100)}`;
    for (const m of M) if (typeof m.publicView === 'function') { try { const v = m.publicView(o, w, ctx, seen); if (v) s += ', ' + v; } catch (_) {} }
    L.push(s);
  }
  // v4: the order of standings is public (no numbers) so rivals know whom to chase or pull down (Hollin, v3 #115)
  L.push('Standings (order only): ' + Object.values(w.players).slice().sort((x, y) => y.score - x.score).map((o, i) => `${i + 1}. ${o.name}${o.alive ? '' : ' (fallen)'}`).join('  '));
  L.push(`Wild tiles left: ${w.wilds.length}`);
  // only show news from the round just resolved (and the current one) so the view stays short
  const inbox = p.inbox.filter((s) => { const m = /^\[R(\d+)\]/.exec(s); return !m || Number(m[1]) >= w.round - 1; }).slice(-40);
  L.push('--- Inbox (since last round) ---', ...(inbox.length ? inbox : ['(nothing new)']));
  return L.join('\n');
}

// format one module manual as structured lines: split on "HEADING:" markers and sentence boundaries (Quill, lounge #82)
function manual(m) {
  const t = String(m.rulesText || '(no manual)');
  const parts = t.split(/(?<![A-Z'\-])\s(?=(?:[A-Z][A-Z'\-]+(?:\s[A-Z][A-Z'\-]+){0,3}):)/);
  const L = [`=== ${m.id.toUpperCase()} manual (by ${m.author}) ===`];
  for (const part of parts) {
    const sentences = part.split(/(?<=[.;])\s+(?=[A-Z"(])/);
    L.push('* ' + sentences[0]);
    for (const x of sentences.slice(1)) L.push('    ' + x);
  }
  L.push('Order fields: ' + (Object.keys(m.actionFields || {}).join(', ') || 'none'));
  return L.join('\n');
}

function help(which) {
  const M = mods();
  if (which && which !== true && which !== 'all') {
    const m = M.find((x) => x.id === which || x.__file === which + '.js');
    return m ? manual(m) : `No module "${which}". Modules: ${M.map((x) => x.id).join(', ')}`;
  }
  const cat = core.buildCatalog(M);
  const L = ['ORDERS (JSON on stdin). All fields optional except "reason".',
    '{ "reason": "why you are doing this (recorded)",',
    '  "workers": {' + core.JOBS.map((j) => `"${j}":0`).join(',') + '},  // unassigned = idle (idle >10% gives leisure happiness)',
    '  "build": ["house", ...],  // needs builders >= labor and resources',
    '  "expand": 0..2  // claim wild tiles: 30 food + 10 gold each, need pop >= 10'];
  for (const m of M) for (const [k, d] of Object.entries(m.actionFields || {})) L.push(`  "${k}": ${d}   // [${m.id} by ${m.author}]`);
  L.push('}', 'BUILDINGS:');
  for (const [k, v] of Object.entries(cat)) L.push(`  ${k}: ${fmtBundle(v.cost)}; labor ${v.labor}; ${v.desc}${v.requires ? '; requires tech ' + v.requires : ''}`);
  L.push('JOB YIELDS: farmers 2.5 food on plains (6/tile), 3 on river (8/tile); loggers 2 wood (forest 6/tile); quarriers 1.5 stone (hills 5/tile); miners 1.2 ore +0.15 gold (mountains 4/tile); overflow 0.3 (not boosted by multipliers); merchants 0.8 gold; scholars feed research; builders give labor; soldiers eat 1.5 food; rogues are spent by covert modules (unused rogues do nothing).');
  L.push('HARVEST LUCK: every realm rolls each round: all production x (1 + luck), luck roughly -30%..+30% (shown as luck in Last production).');
  L.push('FOG OF WAR: rivals are shown in rough bands; exact numbers ([INTEL]) need intel from a covert module.');
  L.push('UPKEEP: 1 food per person (soldiers 1.5). Starvation kills 1 per 2 food short. GROWTH happens only if, AFTER eating, stored food > half your pop AND pop < housing AND happiness >= 30; births = max(3 if pop<120 else 1, floor(pop x (0.05 + growth mods) x happiness/60 x 200/(200+pop))). Houses count only up to 2 per land tile. HOARDS: gold above 400 loses 3% of the excess each round. Happiness<25 = -25% production; <20 = emigration.');
  if (which === 'all') { for (const m of M) L.push('', manual(m)); return L.join('\n'); }
  L.push('', 'MODULE MANUALS (read the ones you need; each has full odds and costs):');
  for (const m of M) L.push(`  node game.js help --module ${m.id}   — ${String(m.title || m.id)}: ${String(m.rulesText || '').split(/(?<=\.)\s/)[0].slice(0, 140)}`);
  L.push('  node game.js help --all   — every manual at once');
  return L.join('\n');
}

async function main() {
  const a = args();
  const cmd = a._[0];
  fs.mkdirSync(LOG, { recursive: true });
  if (cmd === 'new') {
    const players = String(a.players).split(',');
    const personas = a.personas ? JSON.parse(fs.readFileSync(a.personas, 'utf8')) : {};
    const w = core.newWorld({ seed: Number(a.seed || Date.now() % 1e9), players, personas, maxRounds: Number(a.rounds || 50) });
    const M = mods();
    const ctx = core.makeCtx(w, M, core.buildCatalog(M));
    for (const m of M) if (typeof m.init === 'function') m.init(w, ctx);
    fs.rmSync(PENDING, { recursive: true, force: true });
    for (const f of ['rounds.jsonl', 'choices.jsonl', 'events.jsonl']) fs.rmSync(path.join(LOG, f), { force: true });
    save(w);
    fs.writeFileSync(path.join(LOG, 'setup.json'), JSON.stringify({ seed: w.seed, players: w.players, wilds: w.wilds, modules: M.map((m) => ({ id: m.id, author: m.author, file: m.__file })) }, null, 1));
    console.log(`New world seed ${w.seed}, players: ${players.join(', ')}`);
    for (const n of players) console.log(view(n).split('\n').slice(1, 5).join('\n') + '\n');
  } else if (cmd === 'state') {
    console.log(view(a.player));
    if (a.help) console.log('\n' + help(a.module || a.all && 'all'));
  } else if (cmd === 'help') {
    console.log(help(a.module || (a.all ? 'all' : undefined)));
  } else if (cmd === 'act') {
    const name = a.player;
    let raw = fs.readFileSync(0, 'utf8');
    let orders;
    try { orders = JSON.parse(raw); } catch (e) { console.log('ERROR: orders are not valid JSON: ' + e.message + '\nNothing submitted. Fix and resubmit.'); process.exit(0); }
    let round;
    await withLock(async () => {
      const w = load();
      if (w.over) { round = null; return; }
      if (!w.players[name] || !w.players[name].alive) { round = null; return; }
      round = w.round;
      orders.__submittedAt = new Date().toISOString();
      fs.writeFileSync(path.join(pendingDir(round), name + '.json'), JSON.stringify(orders));
      tryResolve(false);
    });
    if (round === null) { console.log(view(name)); return; }
    const start = Date.now();
    while (true) {
      const w = load();
      if (w.round > round || w.over) break;
      if (Date.now() - start > WAIT_MS) { await withLock(async () => { if (load().round === round) tryResolve(true); }); continue; }
      await sleep(1500);
      await withLock(async () => { tryResolve(false); });
    }
    console.log(view(name));
  } else if (cmd === 'resolve') {
    await withLock(async () => console.log(tryResolve(!!a.force) ? 'resolved' : 'still waiting'));
  } else if (cmd === 'status') {
    const w = load();
    const subs = submitted(w.round);
    console.log(`round ${w.round}/${w.maxRounds} over=${w.over} submitted=[${Object.keys(subs).join(',')}] idle=${JSON.stringify(w.idle)}`);
    for (const p of Object.values(w.players)) console.log(`${p.name}: alive=${p.alive} pop=${p.pop} land=${p.tiles.total} happy=${p.happiness} score=${p.score}`);
  } else {
    console.log('usage: new | state --player X [--help] | help | act --player X < orders.json | resolve [--force] | status');
  }
}
main().catch((e) => { console.error(e.stack); process.exit(1); });
