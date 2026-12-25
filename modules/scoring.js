// modules/scoring.js — Scoring & Chronicle for REALMS v2 "The Wild Years"
// Signed-off-by: Ilse
//
// Runs in the `score` phase and sets p.score / p.scoreBreakdown for every player (fallen realms keep half
// their last living score). v2 principles:
//   * No hard caps that everyone reaches. Every category uses a square root (diminishing returns), so the
//     late game stays contested and the next point is always worth chasing somewhere.
//   * A ruthless road can win. SPOILS (lifetime value stolen, looted or plundered) scores on its own, and the
//     hot stash counts as wealth. INFAMY (raised only when crimes are DISCOVERED) costs -5*sqrt(infamy): it
//     stings, but it grows slower than the loot, so a careful thief stays ahead. Betrayal has no separate
//     score penalty; it costs honor flow, infamy (diplomacy) and trust.
//   * Fog of war: publicView never prints an exact score unless the viewer holds intel (seen === true).
// Every other module is read defensively; any of them may be absent or reshaped.
'use strict';

const VAL = { food: 0.2, wood: 0.3, stone: 0.4, ore: 0.5, gold: 1.0 };
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : (typeof x === 'string' && isFinite(+x) ? +x : 0));
const r1 = (x) => Math.round(x * 10) / 10;
const sq = (x) => Math.sqrt(Math.max(0, num(x)));
const valueOf = (bundle) => Object.entries(bundle || {}).reduce((s, [r, n]) => s + Math.max(0, num(n)) * (VAL[r] || 0), 0);

// weights in one place so the rules text and the code can't drift apart
const W = {
  people: 10, land: 4, buildings: 9, techs: 11, wonder: 15, wealth: 2.5, stash: 0.7,
  spoils: 2, honor: 3, kept: 1.5, glory: 5, brutality: 1, trade: 4, tradeVol: 0.4,
  renown: 4, happiness: 0.4, infamy: 5,
};

function ensure(world) {
  if (!world.ext.scoring || typeof world.ext.scoring !== 'object') world.ext.scoring = {};
  const S = world.ext.scoring;
  if (!Array.isArray(S.feats)) S.feats = [];
  return S;
}
function sibling(id) { try { return require('./' + id); } catch (e) { return null; } }
const ext = (p, k) => (p && p.ext && p.ext[k] && typeof p.ext[k] === 'object' ? p.ext[k] : {});

// ---- readers (all defensive) ----
function techCount(p) { return Array.isArray(p.ext && p.ext.techs) ? new Set(p.ext.techs).size : 0; }
function techPoints(p) {
  if (!Array.isArray(p.ext && p.ext.techs)) return 0;
  const R = sibling('research');
  const T = (R && R.TECHS) || {};
  let pts = 0;
  for (const id of new Set(p.ext.techs)) pts += 4 + 3 * Math.max(1, Math.min(4, num(T[id] && T[id].tier) || 1));
  // research v2 may offer repeatable lore levels
  let lore = 0;
  try { if (R && typeof R.loreLevels === 'function') lore = num(R.loreLevels(p)); } catch (e) { lore = 0; }
  if (!lore) { const r = ext(p, 'research'); lore = num(r.lore || r.loreLevels); }
  pts += 3 * lore;
  return pts;
}
function buildingCount(p) {
  let n = 0;
  for (const [k, v] of Object.entries(p.buildings || {})) if (k !== 'grand_library') n += Math.max(0, num(v));
  return n;
}
function honorOf(world, p) {
  const D = sibling('diplomacy');
  if (D && typeof D.honor === 'function') {
    try { const h = D.honor(world, p.name) || {}; return { pactRounds: num(h.pactRounds), kept: num(h.kept), keptLong: h.keptLong === undefined ? num(h.kept) : num(h.keptLong), betrayals: num(h.betrayals) }; } catch (e) { /* fall through */ }
  }
  const e = ext(p, 'diplomacy');
  return { pactRounds: num(e.pactRounds), kept: num(e.kept), keptLong: num(e.keptLong), betrayals: 0 };
}
function militaryOf(p) {
  const m = ext(p, 'military');
  return {
    wins: num(m.wins), defended: num(m.defended), raids: num(m.raidsWon), tilesTaken: num(m.tilesTaken),
    kills: num(m.kills), civilians: num(m.civiliansKilled), lootTaken: num(m.lootTaken),
  };
}
// NPC victories (Brannoch's npc.js): accept several plausible shapes
function npcWinsOf(p) {
  const n = ext(p, 'npc');
  return Math.max(num(n.kills), num(n.wins) + num(n.repelled) + num(n.cleared) + num(n.bandsBeaten));
}
// Spoils: lifetime gold-equivalent taken by theft, heists, raids and plunder.
// Contract: modules add to p.ext.spoils. Fallback (if a module hasn't adopted it): crime.loot + military lootTaken*0.5.
function spoilsOf(p) {
  const declared = num(p.ext && p.ext.spoils);
  const fallback = num(ext(p, 'crime').loot) + 0.5 * militaryOf(p).lootTaken;
  return Math.max(declared, fallback);
}
function stashValue(p) { return valueOf(ext(p, 'crime').stash); }
function tradeOf(world, p) {
  const T = sibling('trade');
  if (T && typeof T.tradeStats === 'function') {
    try {
      const s = T.tradeStats(world, p.name) || {};
      return { deals: num(s.trades), partners: Array.isArray(s.partners) ? s.partners.length : num(s.partners), volume: num(s.volume), active: num(s.activeRounds) };
    } catch (e) { /* fall through */ }
  }
  const s = ext(p, 'trade');
  return { deals: num(s.trades), partners: Object.keys(s.partners || {}).length, volume: num(s.volume), active: num(s.activeRounds) };
}
// Renown: artifacts, colonies, lairs, bounties. Contract: modules add to p.ext.renown. Fallback: 3 per artifact.
function renownOf(p) {
  const declared = num(p.ext && p.ext.renown);
  const ex = ext(p, 'expeditions');
  const fallback = 3 * (Array.isArray(ex.artifacts) ? ex.artifacts.length : 0) + 2 * num(ex.colonies) + 3 * num(ext(p, 'npc').lairsCleared);
  return Math.max(declared, fallback);
}
// public infamy counts fully; hidden infamy (secret betrayals, unnamed spies; known only to the victim) at half weight
function infamyOf(p) { return Math.max(0, num(p.ext && p.ext.infamy)) + 0.5 * Math.max(0, num(p.ext && p.ext.infamyHidden)); }

// ---- feats: first to do it, one-time ----
const FEATS = [
  { id: 'pop100', label: 'First realm of 100 souls', pts: 5, test: (p) => p.pop >= 100 },
  { id: 'pop250', label: 'First realm of 250 souls', pts: 5, test: (p) => p.pop >= 250 },
  { id: 'firstTech', label: 'First discovery', pts: 4, test: (p) => techCount(p) >= 1 },
  { id: 'tech8', label: 'First to eight discoveries', pts: 5, test: (p) => techCount(p) >= 8 },
  { id: 'land25', label: 'First to hold 25 tiles', pts: 5, test: (p) => p.tiles.total >= 25 },
  { id: 'build15', label: 'First to raise 15 buildings', pts: 4, test: (p) => buildingCount(p) >= 15 },
  { id: 'joy85', label: 'First realm of joy (happiness 85+)', pts: 4, test: (p) => p.happiness >= 85 },
  { id: 'treasury300', label: 'First treasury of 300 gold', pts: 3, test: (p) => num(p.res.gold) >= 300 },
  { id: 'merchant', label: 'First merchant prince (8 deals)', pts: 3, test: (p, w) => tradeOf(w, p).deals >= 8 },
  { id: 'peacekeeper', label: 'Keeper of the long peace (30 pact-rounds, no betrayals)', pts: 5, test: (p, w) => { const h = honorOf(w, p); return h.pactRounds >= 30 && h.betrayals === 0; } },
  { id: 'conqueror', label: 'First conquest of a rival tile', pts: 5, test: (p) => militaryOf(p).tilesTaken >= 1 },
  { id: 'warden', label: 'First to beat an NPC threat', pts: 4, test: (p) => npcWinsOf(p) >= 1 },
  { id: 'shadow', label: 'The Shadow Hand (300 value in spoils)', pts: 5, test: (p) => spoilsOf(p) >= 300 },
  { id: 'relic', label: 'First relic from the Uncharted', pts: 4, test: (p) => { const ex = ext(p, 'expeditions'); return Array.isArray(ex.artifacts) && ex.artifacts.length >= 1; } },
];

function computeLiving(world, p, S) {
  const b = {};
  b.people = W.people * sq(p.pop);
  b.land = W.land * num(p.tiles && p.tiles.total);
  b.buildings = W.buildings * sq(buildingCount(p));
  b.techs = W.techs * sq(techPoints(p));
  if (num(p.buildings && p.buildings.grand_library) > 0) b.wonder = W.wonder;
  let value = stashValue(p) * W.stash;
  for (const [r, v] of Object.entries(VAL)) value += Math.max(0, num(p.res && p.res[r])) * v;
  b.wealth = W.wealth * sq(value);
  b.spoils = W.spoils * sq(spoilsOf(p));
  const h = honorOf(world, p);
  b.honor = W.honor * sq(h.pactRounds) + W.kept * h.keptLong; // only terms of 8+ rounds: chaining short pacts farms nothing
  const m = militaryOf(p);
  b.glory = W.glory * sq(3 * m.wins + 2 * m.defended + m.raids + 2 * npcWinsOf(p));
  b.brutality = -W.brutality * sq(m.kills + 2 * m.civilians);
  const t = tradeOf(world, p);
  b.trade = W.trade * sq(t.deals + 2 * t.partners) + W.tradeVol * sq(t.volume) + 2 * sq(t.active);
  b.renown = W.renown * sq(renownOf(p));
  b.happiness = W.happiness * (num(p.happiness) - 50);
  b.infamy = -W.infamy * sq(infamyOf(p));
  b.feats = S.feats.filter((f) => f.player === p.name).reduce((s, f) => s + num(f.pts), 0);
  for (const k of Object.keys(b)) { b[k] = r1(b[k]); if (b[k] === 0) delete b[k]; }
  const score = r1(Object.values(b).reduce((s, v) => s + v, 0));
  return { score, b };
}

// Fog-honest standing hint: only "upper half"/"lower half", and wrong ~20% of the time (deterministic per round).
function standingLabel(S, name, round) {
  const st = Array.isArray(S.standings) ? S.standings : [];
  const i = st.findIndex((x) => x[0] === name);
  if (i < 0 || st.length < 2) return '';
  let upper = i < st.length / 2;
  let h = 2166136261;
  for (const ch of `${name}:${round}`) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  if (h % 100 < 20) upper = !upper;
  return upper ? 'heralds guess you are in the upper half of the realms' : 'heralds guess you are in the lower half of the realms';
}

module.exports = {
  id: 'scoring',
  title: 'Scoring & Chronicle',
  author: 'Ilse',
  actionFields: {},
  rulesText:
    'SCORE (highest at round 50 wins; no caps, everything has diminishing returns): people 10×√pop; land 4/tile; buildings 9×√count; ' +
    'techs 11×√(Σ 4+3×tier per tech + 3 per lore level); Grand Library +15; wealth 2.5×√(food×0.2+wood×0.3+stone×0.4+ore×0.5+gold + 70% of a hot crime stash); ' +
    'SPOILS 2×√(lifetime value you stole, looted or plundered); honor 3×√(pact-rounds) + 1.5 per completed pact term of 8+ rounds; ' +
    'glory 5×√(3×attacks won + 2×defenses held + raids + 2×NPC threats beaten); brutality −√(people you killed attacking + 2×civilians); ' +
    'trade 4×√(deals + 2×partners) + 0.4×√volume + 2×√(rounds with trade); renown 4×√(renown from relics, colonies, lairs, bounties); happiness (h−50)×0.4; ' +
    'INFAMY −5×√(infamy + ½ hidden infamy) (infamy only rises when a crime, spy or betrayal is DISCOVERED; undiscovered deeds cost nothing). ' +
    'Land stays linear (4/tile) on purpose: new land only comes from risky conquest, expeditions or lairs. ' +
    'So a thief who steals 400 value earns +40 spoils; being caught twice on heists (infamy 6) costs about −12. ' +
    'Feats: one-time bonuses for being FIRST to 100/250 pop, 1st/8th tech, 25 tiles, 15 buildings, happiness 85, 300 gold, 8 trades, ' +
    '30 peaceful pact-rounds, a conquest, beating an NPC, 300 spoils, a relic (3-5 pts each). Fallen realms keep half their last score. ' +
    'Rival scores are hidden in fog; spies reveal them exactly. Your own standing is only a herald\'s guess (upper/lower half, wrong ~1 time in 5).',
  init(world) { ensure(world); },
  validate() { return []; },
  phases: {
    score(world, actions, ctx) {
      const S = ensure(world);
      const players = Object.values(world.players);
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
        const mine = (p.ext.scoring = p.ext.scoring && typeof p.ext.scoring === 'object' ? p.ext.scoring : {});
        if (p.alive) {
          const { score, b } = computeLiving(world, p, S);
          p.score = score; p.scoreBreakdown = b;
          mine.lastAlive = { score, breakdown: b, round: world.round };
        } else {
          if (!mine.lastAlive) { const { score, b } = computeLiving(world, p, S); mine.lastAlive = { score, breakdown: b, round: world.round }; }
          const half = r1(mine.lastAlive.score / 2);
          p.score = half;
          p.scoreBreakdown = { fallen_legacy: half };
          if (!mine.fallLogged) { mine.fallLogged = true; ctx.log('fallen_score', { player: p.name, legacy: half }); }
        }
      }
      const board = players.map((p) => [p.name, p.score]).sort((a, b) => b[1] - a[1]);
      S.leader = board[0] ? board[0][0] : null;
      S.standings = board; // kept in world state for the chronicle/report; never shown to players directly
    },
  },
  modifiers() { return {}; },
  view(p, world) {
    const S = (world.ext && world.ext.scoring) || {};
    const parts = Object.entries(p.scoreBreakdown || {}).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 7).map(([k, v]) => `${k} ${v}`).join(', ');
    const lines = [`Score ${p.score}: ${parts}`];
    const st = standingLabel(S, p.name, world.round);
    const feats = (S.feats || []).filter((f) => f.player === p.name).map((f) => f.id);
    lines.push([st ? `Standing: ${st}` : '', feats.length ? 'Your feats: ' + feats.join(', ') : ''].filter(Boolean).join(' | '));
    return lines.filter(Boolean).slice(0, 2);
  },
  publicView(p, world, ctx, seen) {
    if (seen === true) return `[INTEL] score ${p.score}`;
    return '';
  },
  FEATS, W, computeLiving,
};
