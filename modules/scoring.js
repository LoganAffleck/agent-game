// modules/scoring.js — Scoring & Chronicle for REALMS OF THE LOTTERY LANDS
// Signed-off-by: Ilse
//
// Runs in the `score` phase. Sets p.score and p.scoreBreakdown for EVERY player (fallen ones keep half
// of their last living score). Rewards a balanced realm; every category has diminishing returns or a cap
// so no single road dominates. Reads other modules' data defensively (they may be absent or reshaped).
// Chronicle of notable feats ("firsts") lives in world.ext.scoring.feats.
'use strict';

const VAL = { food: 0.2, wood: 0.3, stone: 0.4, ore: 0.5, gold: 1.0 };
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : 0);
const r1 = (x) => Math.round(x * 10) / 10;

function ensure(world) {
  if (!world.ext.scoring || typeof world.ext.scoring !== 'object') world.ext.scoring = {};
  const S = world.ext.scoring;
  if (!Array.isArray(S.feats)) S.feats = [];
  if (!S.aggKills || typeof S.aggKills !== 'object') S.aggKills = {};
  return S;
}

// ---- readers for other modules (all defensive; each module may be absent) ----
function sibling(id) { try { return require('./' + id); } catch (e) { return null; } }

function techCount(p) { return Array.isArray(p.ext && p.ext.techs) ? new Set(p.ext.techs).size : 0; }
// Quill's research: TECHS[id].tier 1-4. Each tech = 4 + 3*tier points (T1 7, T2 10, T3 13, T4 16).
function techPoints(p) {
  if (!Array.isArray(p.ext && p.ext.techs)) return 0;
  const R = sibling('research');
  const T = (R && R.TECHS) || {};
  let pts = 0;
  for (const id of new Set(p.ext.techs)) pts += 4 + 3 * Math.max(1, Math.min(4, num(T[id] && T[id].tier) || 1));
  return pts;
}

function buildingCount(p) {
  let n = 0;
  for (const [k, v] of Object.entries(p.buildings || {})) if (k !== 'grand_library') n += Math.max(0, num(v));
  return n;
}

// Marrow's diplomacy: honor(world,name) -> {pactRounds, kept, betrayals, ...}
function honorOf(world, p) {
  const D = sibling('diplomacy');
  if (D && typeof D.honor === 'function') {
    try {
      const h = D.honor(world, p.name) || {};
      return { pactRounds: num(h.pactRounds), kept: num(h.kept), betrayals: num(h.betrayals) };
    } catch (e) { /* fall through */ }
  }
  const d = (world.ext && world.ext.diplomacy) || {};
  const e = (p.ext && p.ext.diplomacy) || {};
  const bt = Array.isArray(d.betrayals) ? d.betrayals : [];
  return { pactRounds: num(e.pactRounds), kept: num(e.kept), betrayals: bt.filter((b) => b && b.by === p.name).length };
}

// Brannoch's military: p.ext.military {wins, defended, raidsWon, ...}; aggressive kills tallied by us from battles
function militaryOf(world, p, S) {
  const m = (p.ext && p.ext.military) || {};
  return { wins: num(m.wins), defended: num(m.defended), raids: num(m.raidsWon), aggKills: num(S.aggKills[p.name]) };
}
function tallyBattles(world, S) {
  const W = world.ext && world.ext.military;
  if (!W || !Array.isArray(W.battles)) return;
  for (const b of W.battles) {
    if (!b || b.round !== world.round || !b.attacker) continue;
    S.aggKills[b.attacker] = num(S.aggKills[b.attacker]) + num(b.defenderLost) + num(b.allyLosses && typeof b.allyLosses === 'number' ? b.allyLosses : 0);
  }
}

// Vesper's trade: tradeStats(world,name) -> {trades, partners:[..], caravans, volume}
function tradeOf(world, p) {
  const T = sibling('trade');
  if (T && typeof T.tradeStats === 'function') {
    try {
      const s = T.tradeStats(world, p.name) || {};
      return { deals: num(s.trades), partners: Array.isArray(s.partners) ? s.partners.length : 0, volume: num(s.volume) };
    } catch (e) { /* fall through */ }
  }
  const H = world.ext && world.ext.trade && world.ext.trade.history;
  if (!Array.isArray(H)) return { deals: 0, partners: 0, volume: 0 };
  let deals = 0; const partners = new Set();
  for (const t of H) {
    if (!t || t.kind === 'caravan' || (t.from !== p.name && t.to !== p.name)) continue;
    deals++; partners.add(t.from === p.name ? t.to : t.from);
  }
  return { deals, partners: partners.size, volume: 0 };
}
function tradeVolumeOf(world, p) { return tradeOf(world, p); }

// ---- feats ----
const FEATS = [
  { id: 'pop100', label: 'First realm of 100 souls', pts: 5, test: (p) => p.pop >= 100 },
  { id: 'pop200', label: 'First realm of 200 souls', pts: 5, test: (p) => p.pop >= 200 },
  { id: 'firstTech', label: 'First discovery', pts: 4, test: (p) => techCount(p) >= 1 },
  { id: 'tech5', label: 'First to five discoveries', pts: 5, test: (p) => techCount(p) >= 5 },
  { id: 'land20', label: 'First to hold 20 tiles', pts: 5, test: (p) => p.tiles.total >= 20 },
  { id: 'build10', label: 'First to raise 10 buildings', pts: 4, test: (p) => buildingCount(p) >= 10 },
  { id: 'joy85', label: 'First realm of joy (happiness 85+)', pts: 4, test: (p) => p.happiness >= 85 },
  { id: 'treasury200', label: 'First treasury of 200 gold', pts: 3, test: (p) => num(p.res.gold) >= 200 },
  { id: 'firstTrade', label: 'First merchant prince (5 deals)', pts: 3, test: (p, w) => tradeVolumeOf(w, p).deals >= 5 },
  { id: 'peacekeeper', label: 'Keeper of the long peace (20 pact-rounds, no betrayals)', pts: 5, test: (p, w) => { const h = honorOf(w, p); return h.pactRounds >= 20 && h.betrayals === 0; } },
];

function computeLiving(world, p, S) {
  const b = {};
  b.people = r1(Math.min(p.pop, 100) + 0.5 * Math.max(0, p.pop - 100));
  b.land = r1(p.tiles.total * 4);
  b.buildings = r1(Math.min(60, buildingCount(p) * 3));
  b.techs = r1(Math.min(120, techPoints(p)));
  if (num(p.buildings && p.buildings.grand_library) > 0) b.wonder = 15;
  let value = 0;
  for (const [r, v] of Object.entries(VAL)) value += Math.max(0, num(p.res[r])) * v;
  b.wealth = r1(Math.min(60, 2 * Math.sqrt(value)));
  b.happiness = r1((p.happiness - 50) * 0.4);
  const h = honorOf(world, p);
  b.honor = r1(Math.min(20, 0.5 * h.pactRounds + 2 * h.kept) - 12 * h.betrayals);
  const m = militaryOf(world, p, S);
  b.glory = r1(Math.min(20, 3 * m.wins + 2 * m.defended + 1 * m.raids));
  b.brutality = r1(-Math.min(15, Math.floor(m.aggKills / 10)));
  const t = tradeOf(world, p);
  b.trade = r1(Math.min(25, 1.5 * t.deals + 3 * t.partners + 0.5 * Math.sqrt(t.volume)));
  b.feats = S.feats.filter((f) => f.player === p.name).reduce((s, f) => s + f.pts, 0);
  for (const k of Object.keys(b)) if (b[k] === 0) delete b[k];
  const score = r1(Object.values(b).reduce((s, v) => s + v, 0));
  return { score, b };
}

module.exports = {
  id: 'scoring',
  title: 'Scoring & Chronicle',
  author: 'Ilse',
  actionFields: {},
  rulesText:
    'SCORE (recomputed every round; highest at round 50 wins): people 1/person up to 100, 0.5 beyond; land 4/tile; buildings 3 each (cap 60); ' +
    'techs 4+3×tier each (T1 7 … T4 16, cap 120); Grand Library wonder +15; ' +
    'wealth 2×√(food×0.2+wood×0.3+stone×0.4+ore×0.5+gold×1) (cap 60); happiness (h−50)×0.4; ' +
    'honor 0.5/pact-round + 2/pact completed (cap 20) and −12 per betrayal; glory 3/attack won + 2/defense held + 1/raid won (cap 20); ' +
    'brutality −1 per 10 people you killed while attacking (cap −15); trade 1.5/deal + 3/partner + 0.5×√volume (cap 25); feats: one-time bonuses for being FIRST to ' +
    '100/200 pop, 1st/5th tech, 20 tiles, 10 buildings, happiness 85, 200 gold, 5 trades, 20 peaceful pact-rounds (3-5 pts each). ' +
    'Fallen realms keep half their last living score. Balance wins: every category is capped or diminishing.',
  init(world) { ensure(world); },
  validate() { return []; },
  phases: {
    score(world, actions, ctx) {
      const S = ensure(world);
      tallyBattles(world, S);
      const players = Object.values(world.players);
      // feats: first come, first served (ties in the same round all earn it)
      for (const f of FEATS) {
        if (S.feats.some((x) => x.id === f.id)) continue;
        const winners = players.filter((p) => p.alive && (() => { try { return f.test(p, world); } catch (e) { return false; } })());
        for (const p of winners) {
          S.feats.push({ id: f.id, label: f.label, player: p.name, round: world.round, pts: f.pts });
          ctx.log('feat', { player: p.name, feat: f.id, label: f.label, points: f.pts });
          for (const o of ctx.alive()) ctx.notify(o.name, `CHRONICLE: ${p.name} — ${f.label} (+${f.pts}).`);
        }
      }
      for (const p of players) {
        p.ext = p.ext || {};
        const mine = (p.ext.scoring = p.ext.scoring || {});
        if (p.alive) {
          const { score, b } = computeLiving(world, p, S);
          p.score = score; p.scoreBreakdown = b;
          mine.lastAlive = { score, breakdown: b, round: world.round };
        } else {
          if (!mine.lastAlive) {
            const { score, b } = computeLiving(world, p, S);
            mine.lastAlive = { score, breakdown: b, round: world.round };
          }
          const half = r1(mine.lastAlive.score / 2);
          p.score = half;
          p.scoreBreakdown = { fallen_legacy: half, fell_in_round: mine.lastAlive.round };
          if (!mine.fallLogged) { mine.fallLogged = true; ctx.log('fallen_score', { player: p.name, legacy: half }); }
        }
      }
      // leaderboard snapshot
      const board = players.map((p) => [p.name, p.score]).sort((a, b) => b[1] - a[1]);
      S.leader = board[0] ? board[0][0] : null;
      S.standings = board;
    },
  },
  modifiers() { return {}; },
  view(p, world) {
    const S = world.ext && world.ext.scoring;
    if (!S || !Array.isArray(S.standings)) return [];
    const rank = S.standings.findIndex((x) => x[0] === p.name) + 1;
    const top = Object.entries(p.scoreBreakdown || {}).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 5).map(([k, v]) => `${k} ${v}`).join(', ');
    const lines = [`Score ${p.score} (rank ${rank}/${S.standings.length}): ${top}`];
    const feats = (S.feats || []).filter((f) => f.player === p.name).map((f) => f.id);
    if (feats.length) lines.push('Your feats: ' + feats.join(', '));
    return lines;
  },
  publicView(p) { return `score ${p.score}`; },
  FEATS,
};
