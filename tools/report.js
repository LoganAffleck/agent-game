#!/usr/bin/env node
// tools/report.js — turns log/*.jsonl into REPORT.md and report/index.html
// Signed-off-by: Overseer (orchestrator)
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const rd = (f) => { const p = path.join(ROOT, 'log', f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []; };
const rounds = rd('rounds.jsonl');
const choices = rd('choices.jsonl');
const events = rd('events.jsonl');
const setup = JSON.parse(fs.readFileSync(path.join(ROOT, 'log', 'setup.json'), 'utf8'));
const world = JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'world.json'), 'utf8'));
const names = Object.keys(setup.players);
const last = rounds[rounds.length - 1];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fb = (b) => Object.entries(b || {}).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ');

const byType = {};
for (const e of events) (byType[e.type] = byType[e.type] || []).push(e);
const final = names.map((n) => ({ n, ...last.snapshot[n] })).sort((a, b) => b.score - a.score);

// ---------- markdown ----------
const L = [];
L.push(`# ${world.game} — Game Report`, '', `Seed ${setup.seed} · ${rounds.length} rounds played · modules: ${setup.modules.map((m) => `${m.id} (${m.author})`).join(', ')}`, '');
L.push('## Final standings', '', '| # | Ruler | Score | Pop | Land | Happy | Techs | Breakdown |', '|---|---|---|---|---|---|---|---|');
final.forEach((p, i) => L.push(`| ${i + 1} | **${p.n}**${p.alive ? '' : ' (fallen)'} | ${p.score} | ${p.pop} | ${p.tiles} | ${p.happiness} | ${(p.techs || []).length} | ${fb(p.scoreBreakdown)} |`));
L.push('', '## Starting allotments', '', '| Ruler | Pop | Land (pl/ri/fo/hi/mo) | Special | Food/Wood/Stone/Ore/Gold |', '|---|---|---|---|---|');
for (const n of names) { const p = setup.players[n]; const t = p.tiles; L.push(`| ${n} | ${p.pop} | ${t.total} (${t.plains}/${t.river}/${t.forest}/${t.hills}/${t.mountains}) | ${p.specialDesc} | ${['food', 'wood', 'stone', 'ore', 'gold'].map((r) => p.res[r]).join('/')} |`); }
L.push('', '## Event counts', '', Object.entries(byType).map(([k, v]) => `- ${k}: ${v.length}`).join('\n'), '');
L.push('## Score by round', '', '| Round | ' + names.join(' | ') + ' |', '|---|' + names.map(() => '---').join('|') + '|');
for (const r of rounds) if (r.round % 5 === 0 || r.round === 1 || r === last) L.push(`| ${r.round} | ` + names.map((n) => r.snapshot[n].score).join(' | ') + ' |');
L.push('', '## Every choice, by ruler', '');
for (const n of names) {
  L.push(`### ${n}`, '');
  for (const c of choices.filter((c) => c.player === n)) {
    const a = c.action || {};
    const extra = Object.entries(a).filter(([k]) => !['reason', 'workers', 'build', 'expand', '__submittedAt', '__missing'].includes(k) && a[k] != null && !(Array.isArray(a[k]) && !a[k].length)).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(' ');
    L.push(`- **R${c.round}**${c.missing ? ' _(missed)_' : ''}: ${c.reason || ''}  \n  workers: ${fb(a.workers)}${a.build && a.build.length ? ` · build: ${a.build.join(', ')}` : ''}${a.expand ? ` · expand ${a.expand}` : ''}${extra ? ` · ${extra}` : ''}${c.warnings && c.warnings.length ? `  \n  ⚠ ${c.warnings.join('; ')}` : ''}`);
  }
  L.push('');
}
L.push('## Event timeline', '');
for (const e of events) { const { round, type, ...rest } = e; L.push(`- R${round} **${type}** ${JSON.stringify(rest)}`); }
fs.writeFileSync(path.join(ROOT, 'REPORT.md'), L.join('\n'));

// ---------- html ----------
const colors = ['#2f6fdf', '#d9480f', '#2b8a3e', '#ae3ec9', '#c99a06'];
function chart(metric, title) {
  const W = 640, H = 220, pad = 34;
  const vals = rounds.flatMap((r) => names.map((n) => r.snapshot[n][metric] || 0));
  const max = Math.max(1, ...vals);
  const x = (i) => pad + (i / Math.max(1, rounds.length - 1)) * (W - pad * 2);
  const y = (v) => H - pad + 6 - (v / max) * (H - pad * 2);
  let s = `<figure><figcaption>${title}</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${title}">`;
  for (let k = 0; k <= 4; k++) { const v = Math.round((max * k) / 4); s += `<line x1="${pad}" x2="${W - pad}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${pad - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`; }
  names.forEach((n, j) => {
    const pts = rounds.map((r, i) => `${x(i).toFixed(1)},${y(r.snapshot[n][metric] || 0).toFixed(1)}`).join(' ');
    s += `<polyline points="${pts}" fill="none" stroke="${colors[j]}" stroke-width="2"><title>${n}</title></polyline>`;
    const lr = rounds[rounds.length - 1];
    s += `<text x="${W - pad + 4}" y="${y(lr.snapshot[n][metric] || 0) + 4}" fill="${colors[j]}" class="lbl">${n}</text>`;
  });
  return s + `</svg></figure>`;
}
const H = [];
H.push(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(world.game)} — ${process.env.TITLE || "Report"}</title><meta name="claude:search" content="Game report for a 50-round strategy game played by five AI agent rulers. Shows final standings, score and population charts by round, starting land allotments, every ruler's choices with their stated reasons, the event timeline and the signed design board."><style>
:root{--bg:#fbfaf7;--fg:#1d1d1b;--mut:#6b6a66;--line:#e4e1da;--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ecebe7;--mut:#a3a19b;--line:#33322f;--card:#1f1f1d}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:1040px;margin:0 auto;padding:32px 20px 80px}h1{font-size:28px;margin:0 0 4px}h2{margin-top:40px;font-size:20px;border-bottom:1px solid var(--line);padding-bottom:6px}
.mut{color:var(--mut)}table{border-collapse:collapse;width:100%;font-size:14px}td,th{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(460px,1fr));gap:16px}figure{margin:0;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px}
figcaption{font-weight:600;margin-bottom:4px}svg{width:100%;height:auto}svg text{font-size:10px;fill:var(--mut)}svg .lbl{font-size:11px;font-weight:600}.grid{stroke:var(--line)}
details{background:var(--card);border:1px solid var(--line);border-radius:10px;margin:8px 0;padding:8px 12px}summary{cursor:pointer;font-weight:600}
.ch{border-top:1px solid var(--line);padding:6px 0;font-size:14px}.ch b{display:inline-block;min-width:40px}.warn{color:#c2410c;font-size:13px}.tag{font-size:12px;padding:1px 6px;border-radius:6px;background:var(--line)}
.ev{font-size:13px;border-top:1px solid var(--line);padding:3px 0}code{font-size:12px}
</style></head><body><main>`);
H.push(`<h1>${esc(world.game)}</h1><p class="mut">Seed ${setup.seed} · ${rounds.length} rounds · 5 agent-rulers · modules built and signed by ${setup.modules.map((m) => `${esc(m.author)} (${esc(m.id)})`).join(', ')}</p>`);
H.push('<h2>Final standings</h2><table><tr><th>#</th><th>Ruler</th><th>Score</th><th>Pop</th><th>Land</th><th>Happy</th><th>Techs</th><th>Breakdown</th></tr>');
final.forEach((p, i) => H.push(`<tr><td>${i + 1}</td><td><b style="color:${colors[names.indexOf(p.n)]}">${esc(p.n)}</b>${p.alive ? '' : ' (fallen)'}</td><td>${p.score}</td><td>${p.pop}</td><td>${p.tiles}</td><td>${p.happiness}</td><td>${(p.techs || []).length}</td><td class="mut">${esc(fb(p.scoreBreakdown))}</td></tr>`));
H.push('</table>');
H.push('<h2>Trajectories</h2><div class="grid2">' + chart('score', 'Score') + chart('pop', 'Population') + chart('tiles', 'Land tiles') + chart('happiness', 'Happiness') + '</div>');
H.push('<h2>Starting allotments</h2><table><tr><th>Ruler</th><th>Pop</th><th>Land</th><th>Terrain pl/ri/fo/hi/mo</th><th>Special</th><th>Starting stock</th></tr>');
for (const n of names) { const p = setup.players[n]; const t = p.tiles; H.push(`<tr><td>${esc(n)}</td><td>${p.pop}</td><td>${t.total}</td><td>${t.plains}/${t.river}/${t.forest}/${t.hills}/${t.mountains}</td><td>${esc(p.specialDesc)}</td><td class="mut">${esc(fb(p.res))}</td></tr>`); }
H.push('</table>');
H.push('<h2>What happened</h2><table><tr><th>Event type</th><th>Count</th></tr>' + Object.entries(byType).sort((a, b) => b[1].length - a[1].length).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${v.length}</td></tr>`).join('') + '</table>');
const RISKY=/^(crime|spy|espionage|battle|betray|pact_just_cause|npc_target|npc_pillage|npc_slain|npc_repelled|beast|party_lost|colony|artifact|expedition$|weather)/;
const notable=events.filter((e)=>RISKY.test(e.type)&&e.type!=='crime_bm');
const sum=(re)=>events.filter((e)=>re.test(e.type)).length;
H.push('<h2>Risk, crime and treachery</h2><table><tr><th>Measure</th><th>Count</th></tr>'+[['Weather strikes',/^weather$/],['NPC threats spawned',/^npc_spawn$/],['NPC threats slain',/^npc_slain$/],['Warband attacks on realms',/^npc_target$/],['Expeditions returned',/^expedition$/],['Parties lost whole',/^party_lost$/],['Colonies founded',/^colony$/],['Heists/thefts attempted',/^crime$/],['Crimes caught',/^crime_incident$/],['Spy missions',/^espionage$/],['Spies caught',/^spy_caught$/],['Battles between rulers',/^battle$/],['Just-cause strikes',/^pact_just_cause$/],['Betrayals',/^betray/]].map(([l,re])=>`<tr><td>${l}</td><td>${sum(re)}</td></tr>`).join('')+'</table>');
H.push('<details><summary>'+notable.length+' notable risky events</summary>'+notable.map((e)=>{const {round,type,...rest}=e;return `<div class="ev"><b>R${round}</b> <span class="tag">${esc(type)}</span> <code>${esc(JSON.stringify(rest))}</code></div>`;}).join('')+'</details>');
H.push('<h2>Every choice, by ruler</h2><p class="mut">Each entry is the ruler\'s own stated reason followed by the orders the engine accepted.</p>');
for (const n of names) {
  H.push(`<details><summary style="color:${colors[names.indexOf(n)]}">${esc(n)} — ${choices.filter((c) => c.player === n).length} turns</summary>`);
  for (const c of choices.filter((c) => c.player === n)) {
    const a = c.action || {};
    const extra = Object.entries(a).filter(([k]) => !['reason', 'workers', 'build', 'expand', '__submittedAt', '__missing'].includes(k) && a[k] != null && !(Array.isArray(a[k]) && !a[k].length)).map(([k, v]) => `<span class="tag">${esc(k)}</span> <code>${esc(JSON.stringify(v))}</code>`).join(' ');
    H.push(`<div class="ch"><b>R${c.round}</b>${c.missing ? ' <i class="mut">(missed turn)</i>' : ''} ${esc(c.reason)}<div class="mut">workers: ${esc(fb(a.workers))}${a.build && a.build.length ? ` · build: ${esc(a.build.join(', '))}` : ''}${a.expand ? ` · expand ${a.expand}` : ''}</div>${extra ? `<div>${extra}</div>` : ''}${c.warnings && c.warnings.length ? `<div class="warn">⚠ ${esc(c.warnings.join('; '))}</div>` : ''}</div>`);
  }
  H.push('</details>');
}
H.push('<h2>Event timeline</h2><details><summary>All ' + events.length + ' logged events</summary>');
for (const e of events) { const { round, type, ...rest } = e; H.push(`<div class="ev"><b>R${round}</b> <span class="tag">${esc(type)}</span> <code>${esc(JSON.stringify(rest))}</code></div>`); }
H.push('</details>');
if (fs.existsSync(path.join(ROOT, 'board', 'posts.jsonl'))) {
  const posts = fs.readFileSync(path.join(ROOT, 'board', 'posts.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  H.push(`<h2>Design board</h2><details><summary>${posts.length} signed posts from the build phase</summary>`);
  for (const p of posts) H.push(`<div class="ch"><b>#${p.id}</b> <span class="tag">${esc(p.tag)}</span> <b>${esc(p.author)}</b><div style="white-space:pre-wrap">${esc(p.text)}</div><div class="mut">— signed, ${esc(p.author)}</div></div>`);
  H.push('</details>');
}
H.push('</main></body></html>');
fs.mkdirSync(path.join(ROOT, 'report'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'report', 'index.html'), H.join('\n'));
console.log('wrote REPORT.md and report/index.html');
