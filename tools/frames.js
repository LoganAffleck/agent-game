#!/usr/bin/env node
// tools/frames.js — turns a game's logs into compact per-round "frames" for the War Table (the realtime map view).
// Each frame is the whole public picture at the end of a round: standings, patrons, pacts, sieges, warbands,
// decrees, the Crown, hunger, plus that round's events and a one-line reason per ruler.
// Signed-off-by: Overseer (orchestrator)
//   node tools/frames.js [--log log] [--version v5] [--all]   -> writes .live/frames__<v>-rNN.json + meta__<v>.json,
//   prints the JSON list of {path, file} that is new (or all with --all)
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const a = process.argv.slice(2);
const arg = (k, d) => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : d; };
const LOG = path.resolve(ROOT, arg('log', 'log'));
const V = arg('version', 'v5');
const CHARDIR = path.resolve(ROOT, arg('chars', 'characters'));
const OUT = path.join(ROOT, '.live');
fs.mkdirSync(OUT, { recursive: true });
const SEEN = path.join(OUT, 'frames-seen.json');
const seen = fs.existsSync(SEEN) ? JSON.parse(fs.readFileSync(SEEN, 'utf8')) : {};
const rd = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const clip = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s || '');
const setup = JSON.parse(fs.readFileSync(path.join(LOG, 'setup.json'), 'utf8'));
const rounds = rd(path.join(LOG, 'rounds.jsonl'));
const NAMES = Object.keys(setup.players);
const CH = {};
try { for (const f of fs.readdirSync(CHARDIR)) if (f.endsWith('.json')) { const c = JSON.parse(fs.readFileSync(path.join(CHARDIR, f), 'utf8')); CH[c.name] = c; } } catch (_) {}
const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'];
const out = [];
const put = (doc, obj) => { const f = path.join(OUT, doc.replace(/\//g, '__') + '.json'); fs.writeFileSync(f, JSON.stringify(obj)); out.push({ path: doc, file: f }); };

// meta: who, where they started, the wilds
const meta = {
  seq: 0, version: V, seed: setup.seed, maxRounds: 50,
  players: NAMES.map((n) => { const p = setup.players[n]; const c = CH[n] || {}; const t = { ...p.tiles }; delete t.total; return { name: n, epithet: c.epithet || '', creator: c.creator || '', color: c.color || '', tiles: t, special: p.specialDesc || '' }; }),
  wilds: setup.wilds,
};
const metaKey = JSON.stringify(meta);
if (seen.meta !== metaKey || a.includes('--all')) { put(`warmeta/${V}`, meta); seen.meta = metaKey; }

// keep only the fields the map draws
const KEEP = {
  battle: ['attacker', 'defender', 'goal', 'kind', 'outcome', 'winner', 'sent', 'soldiers', 'ratio', 'tilesTaken', 'tile', 'terrain', 'attackerLost', 'defenderLost', 'betrayal', 'disguised', 'unmasked', 'loot'],
  expansion: ['player', 'terrain'], settle: ['player', 'outcome'], charter: ['player', 'terrain'],
  pact_formed: ['a', 'b', 'pact', 'until', 'secret'], pact_ended: ['a', 'b', 'pact', 'why'], pact_renounced: ['by', 'against', 'pact', 'endsAfter'],
  betrayal: ['by', 'against', 'potGold', 'potFood'], pact_pot: ['winner', 'against', 'gold', 'food'],
  espionage: ['by', 'target', 'mission', 'ok', 'caught', 'effect'], spy_caught: ['by', 'target', 'mission', 'named'],
  trade: ['from', 'to', 'give', 'get', 'smuggled', 'kind'], caravan: ['from', 'give', 'get'], crime_bm: ['player', 'mode', 'res', 'amount'],
  omen: ['god', 'to', 'kind', 'effect', 'note'], calling: ['god', 'to', 'gift'], calling_answered: ['god', 'to'],
  decree: ['id', 'god', 'to', 'mission', 'target', 'deadline', 'gift', 'curse'], decree_fulfilled: ['id', 'god', 'to', 'note'], decree_failed: ['id', 'god', 'to', 'note'],
  worship: ['player', 'god', 'from'], prayer: ['player', 'god'], crown: ['holder', 'from'], usurper_blow: ['by', 'against', 'how'],
  cornered: ['player'], hunger_announced: ['from', 'until', 'mult'], tech: ['player', 'tech', 'first'],
  npc_spawn: ['id', 'kind', 'name', 'strength'], npc_slain: ['threat', 'name', 'by'], npc_target: ['threat', 'target'], npc_repelled: ['threat', 'target', 'destroyed'],
  npc_hunt_failed: ['threat', 'by'], beast_rout: ['player', 'beast'], mercs_hired: ['by'],
  weather: ['kind', 'name', 'harmful', 'target'], expedition_out: ['player', 'region'], expedition: ['player', 'region', 'outcome'], settle_out: ['player'],
  feat: ['player', 'label'], infamy_uncovered: ['by', 'target'], placement_bonus: ['player', 'place', 'bonus'],
  message: ['from', 'to', 'text'],
};
const slim = (e) => { const k = KEEP[e.type]; if (!k || e.error) return null; if (e.type === 'message' && e.to !== 'all') return null; if (e.type === 'weather' && !e.harmful) return null; const o = { t: e.type }; for (const f of k) if (e[f] !== undefined && e[f] !== null && e[f] !== false) o[f] = e.type === 'message' && f === 'text' ? clip(e[f], 200) : e[f]; return o; };

// running public state
const god = {}; const pacts = {}; let crown = null; let cornered = null; let hunger = null;
const decrees = {}; const npcs = {}; const sieges = {}; const firsts = {}; const betrayers = {};
const pk = (x, y) => [x, y].sort().join('|');
for (const R of rounds) {
  const r = R.round; const evs = R.events || [];
  cornered = null;
  const siegeSeen = new Set();
  for (const e of evs) {
    switch (e.type) {
      case 'worship': god[e.player] = e.god; break;
      case 'calling_answered': god[e.to] = e.god; break;
      case 'pact_formed': pacts[pk(e.a, e.b)] = { a: e.a, b: e.b, pact: e.pact, until: e.until, secret: !!e.secret }; break;
      case 'pact_renounced': { const p = pacts[pk(e.by, e.against)]; if (p) { p.renounced = e.by; p.until = e.endsAfter; } break; }
      case 'pact_ended': delete pacts[pk(e.a, e.b)]; break;
      case 'betrayal': delete pacts[pk(e.by, e.against)]; betrayers[e.by] = (betrayers[e.by] || 0) + 1; break;
      case 'crown': crown = e.holder; break;
      case 'cornered': cornered = e.player; break;
      case 'hunger_announced': hunger = { from: e.from, until: e.until, mult: e.mult }; break;
      case 'decree': if (e.error || e.id == null) break; decrees[e.id] = { id: e.id, god: e.god, to: e.to, mission: e.mission, target: e.target || null, deadline: e.deadline, gift: e.gift, curse: e.curse }; break;
      case 'decree_fulfilled': case 'decree_failed': delete decrees[e.id]; break;
      case 'npc_spawn': npcs[e.id] = { id: e.id, kind: e.kind, name: e.name, strength: Math.round(e.strength), target: null }; break;
      case 'npc_target': if (npcs[e.threat]) npcs[e.threat].target = e.target; break;
      case 'npc_slain': delete npcs[e.threat]; break;
      case 'npc_repelled': if (e.destroyed) delete npcs[e.threat]; else if (npcs[e.threat]) npcs[e.threat].target = null; break;
      case 'tech': if (e.first) firsts[e.tech] = e.player; break;
      case 'battle': {
        if (e.goal === 'siege') {
          const k = e.attacker + '>' + e.defender;
          if (/broken/.test(e.outcome)) delete sieges[k];
          else { sieges[k] = { attacker: e.attacker, defender: e.defender, stage: e.outcome.replace('siege ', '') }; siegeSeen.add(k); }
        }
        if (e.outcome === 'conquered' && sieges[e.attacker + '>' + e.defender]) delete sieges[e.attacker + '>' + e.defender];
        break;
      }
    }
  }
  for (const k of Object.keys(sieges)) if (!siegeSeen.has(k)) delete sieges[k]; // a siege lapses unless pressed this round
  for (const [k, p] of Object.entries(pacts)) if (p.until < r) delete pacts[k];
  const snap = {};
  for (const n of NAMES) {
    const s = (R.snapshot || {})[n] || {}; const act = (R.actions || {})[n] || {};
    snap[n] = { alive: s.alive !== false, pop: s.pop, food: Math.round((s.res || {}).food || 0), gold: Math.round((s.res || {}).gold || 0), tiles: s.tiles, score: Math.round((s.score || 0) * 10) / 10, happy: s.happiness, sol: ((act.workers || {}).soldiers) || 0, god: god[n] || null, techs: (s.techs || []).length, bd: s.scoreBreakdown || {} };
  }
  const quotes = {};
  for (const n of NAMES) { const act = (R.actions || {})[n]; if (act && act.reason) quotes[n] = clip(act.reason, 220); }
  const frame = {
    seq: r, round: r, version: V, season: SEASONS[(r - 1) % 4],
    snap, quotes, crown, cornered, betrayers: { ...betrayers },
    hunger: hunger && r <= hunger.until ? hunger : null,
    pacts: Object.values(pacts), sieges: Object.values(sieges), decrees: Object.values(decrees), npcs: Object.values(npcs), firsts: { ...firsts },
    ev: evs.map(slim).filter(Boolean),
  };
  const key = `warframes/${V}-r${String(r).padStart(2, '0')}`;
  if (!seen[key] || a.includes('--all')) { put(key, frame); seen[key] = 1; }
}
fs.writeFileSync(SEEN, JSON.stringify(seen));
console.log(JSON.stringify(out.map((x) => ({ op: 'set', path: x.path, file_path: x.file }))));
