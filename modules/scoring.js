// modules/scoring.js — Scoring & Chronicle for REALMS v4 "The Gods' Due" (v2/v3 lineage below)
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
// v4: THE CROWN (zero-sum: the leader from R20 is publicly crowned, banks +1/round, and every real blow against
//     them pays the striker +12 USURPER and costs the crowned 6; at most one award per striker per round), a final-standing bonus, modest honor,
//     war worth more (spoils 5√, conquest +6/tile, glory 6√), LINEAR low wealth, piety from divine decrees.
// Every other module is read defensively; any of them may be absent or reshaped.
'use strict';

const VAL = { food: 0.2, wood: 0.3, stone: 0.4, ore: 0.5, gold: 1.0 };
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : (typeof x === 'string' && isFinite(+x) ? +x : 0));
const r1 = (x) => Math.round(x * 10) / 10;
const sq = (x) => Math.sqrt(Math.max(0, num(x)));
const valueOf = (bundle) => Object.entries(bundle || {}).reduce((s, [r, n]) => s + Math.max(0, num(n)) * (VAL[r] || 0), 0);

// weights in one place so the rules text and the code can't drift apart
const W = {
  people: 8, land: 4, buildings: 8, techs: 10, wonder: 15, wealthPer100: 4, chestPer100: 4, stash: 0.8,
  spoils: 4, conquest: 6, upkeep: 0.75, kept: 0.75, freePacts: 0, support: 1.5, glory: 6, brutality: 1, trade: 4, tradeVol: 0.4,
  renown: 4, happiness: 0.4, infamy: 5, pietyWin: 3, pietyFail: 2,
  crownFrom: 20, crownPerRound: 1, usurper: 12, crownHit: 6,
  corneredFrom: 8, corneredDefense: 0.25, bullyConquest: 4, bullyShare: 0.25,
};
const PLACEMENT = [30, 10, 0, -10, -20];
// v3: market value of goods = trade.js caravan mid price (BASE x drifting price); gold is 1. Fallback: v2 weights.
function marketPrices(world) {
  const T = sibling('trade');
  const base = (T && T.BASE) || null;
  const pr = (world.ext && world.ext.trade && world.ext.trade.prices) || null;
  const out = {};
  for (const r of Object.keys(VAL)) {
    if (r === 'gold') { out[r] = 1; continue; }
    const b = base && num(base[r]) > 0 ? num(base[r]) : null;
    const m = pr && num(pr[r]) > 0 ? num(pr[r]) : 1;
    out[r] = b ? b * m : VAL[r];
  }
  return out;
}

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
    try { const h = D.honor(world, p.name) || {}; return { pactRounds: num(h.pactRounds), kept: num(h.kept), keptLong: h.keptLong === undefined ? num(h.kept) : num(h.keptLong), betrayals: num(h.betrayals), upkeepPaid: num(h.upkeepPaid) }; } catch (e) { /* fall through */ }
  }
  const e = ext(p, 'diplomacy');
  return { pactRounds: num(e.pactRounds), kept: num(e.kept), keptLong: num(e.keptLong), betrayals: 0, upkeepPaid: num(e.upkeepPaid) };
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
  { id: 'granary', label: 'Granary of the realms (500 food stored from a hunger year\'s warning to its end)', pts: 4, test: (p, w) => num(p.res.food) >= 500 && inHungerWindow(w) },
  { id: 'merchant', label: 'First merchant prince (8 deals)', pts: 3, test: (p, w) => tradeOf(w, p).deals >= 8 },
  { id: 'faithful', label: 'Faithful ally (20 soldiers lent to allies)', pts: 5, test: (p) => num(ext(p, 'military').supportSent) >= 20 },
  { id: 'conqueror', label: 'First conquest of a rival tile', pts: 5, test: (p) => militaryOf(p).tilesTaken >= 1 },
  { id: 'warden', label: 'First to beat an NPC threat', pts: 4, test: (p) => npcWinsOf(p) >= 1 },
  { id: 'shadow', label: 'The Shadow Hand (300 value in spoils)', pts: 5, test: (p) => spoilsOf(p) >= 300 },
  { id: 'relic', label: 'First relic from the Uncharted', pts: 4, test: (p) => { const ex = ext(p, 'expeditions'); return Array.isArray(ex.artifacts) && ex.artifacts.length >= 1; } },
];

// v4 fix (Corvane #114): the granary window opens when a hunger year is announced (2 rounds ahead) and lasts to its end
function inHungerWindow(world) {
  const L = world.ext && world.ext.weather && world.ext.weather.lean;
  if (!L || !Array.isArray(L.hunger)) return inHunger(world);
  return L.hunger.some((h) => h && world.round >= num(h.from) - 2 && world.round <= num(h.until));
}
function inHunger(world) {
  const Wm = sibling('weather');
  try { return !!(Wm && typeof Wm.hungerAt === 'function' && Wm.hungerAt(world, world.round)); } catch (e) { return false; }
}

function computeLiving(world, p, S) {
  const b = {};
  b.people = W.people * sq(p.pop);
  b.land = W.land * num(p.tiles && p.tiles.total);
  b.buildings = W.buildings * sq(buildingCount(p));
  b.techs = W.techs * sq(techPoints(p));
  if (num(p.buildings && p.buildings.grand_library) > 0) b.wonder = W.wonder;
  const price = marketPrices(world);
  let value = 0;
  for (const r of Object.keys(VAL)) value += Math.max(0, num(p.res && p.res[r])) * price[r];
  for (const [r, n] of Object.entries(ext(p, 'crime').stash || {})) value += Math.max(0, num(n)) * num(price[r]) * W.stash;
  // v5: 4 per 100 market value up to 2000, 2 per 100 beyond (saving matters without becoming the whole game)
  b.wealth = W.wealthPer100 * Math.min(value, 2000) / 100 + (W.wealthPer100 / 2) * Math.max(0, value - 2000) / 100;
  // v5 WAR CHEST: gold held now that was also kept through a whole hunger year counts double
  const chest = Math.min(Math.max(0, num(p.res && p.res.gold)), num(S.chest && S.chest[p.name]));
  if (chest > 0) b.warchest = W.chestPer100 * chest / 100;
  b.spoils = W.spoils * sq(Math.max(0, spoilsOf(p) - num(S.crownLedger && S.crownLedger[p.name] && S.crownLedger[p.name].bullySpoils)));
  const bully = Math.min(militaryOf(p).tilesTaken, num(S.crownLedger && S.crownLedger[p.name] && S.crownLedger[p.name].bully));
  b.conquest = W.conquest * (militaryOf(p).tilesTaken - bully) + W.bullyConquest * bully;
  const bullyWins = num(S.crownLedger && S.crownLedger[p.name] && S.crownLedger[p.name].bullyWins);
  const h = honorOf(world, p);
  // v3 honor = COSTLY loyalty: pact upkeep actually paid, long terms completed, soldiers lent to allies; free pact-rounds count little
  b.honor = W.upkeep * sq(h.upkeepPaid) + W.kept * h.keptLong + W.freePacts * sq(h.pactRounds) + W.support * sq(num(ext(p, 'military').supportSent));
  let works = 0;
  const X = sibling('expeditions');
  try { if (X && typeof X.worksScore === 'function') works = num(X.worksScore(p, world)); } catch (e) { works = 0; }
  if (!works) works = num(p.ext && p.ext.greatWorks);
  if (works > 0) b.works = works;
  const m = militaryOf(p);
  b.glory = W.glory * sq(Math.max(0, 3 * (m.wins - W.bullyShare * bullyWins) + 2 * m.defended + m.raids + 2 * npcWinsOf(p)));
  b.brutality = -W.brutality * sq(m.kills + 2 * m.civilians);
  const t = tradeOf(world, p);
  b.trade = W.trade * sq(t.deals + 2 * t.partners) + W.tradeVol * sq(t.volume) + 2 * sq(t.active);
  b.renown = W.renown * sq(renownOf(p));
  b.happiness = W.happiness * (num(p.happiness) - 50);
  b.infamy = -W.infamy * sq(infamyOf(p));
  b.feats = S.feats.filter((f) => f.player === p.name).reduce((s, f) => s + num(f.pts), 0);
  const dv = ext(p, 'divine');
  b.piety = W.pietyWin * num(dv.fulfilled) - W.pietyFail * num(dv.failed);
  const cr = (S.crownLedger && S.crownLedger[p.name]) || {};
  b.crown = num(cr.held);
  b.usurper = num(cr.usurper) - num(cr.hit);
  if (num(cr.claim) > 0) b.conquest = num(b.conquest) + W.conquest * num(cr.claim);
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
    'SCORE (highest at round 50 wins). people 8×√pop; land 4/tile; CONQUEST +6 per tile you took in battle or by claim-jumping a frontier outpost (on top of land; only +2 if taken from the CORNERED realm); buildings 8×√count; ' +
    'techs 10×√(Σ 4+3×tier per tech + 3 per lore level); Grand Library +15; Great Works: their stated points. ' +
    'WEALTH: 4 per 100 MARKET VALUE of your stores up to 2000, 2 per 100 beyond (each good at the caravan mid price, gold 1, a hot crime stash at 80%). WAR CHEST: for each hunger year, the gold you held at the end of its FIRST round and at the end of its LAST round are compared and the LOWER is recorded; your chest is the best such reading, and it fades 10% a round outside hunger years. Gold up to your chest counts DOUBLE (+4 per 100 more) and is spared the 3% hoard tax (which still hits other gold above 400). ' +
    'SPOILS 4×√(lifetime market value you stole, looted or plundered): 100 = +40, 400 = +80. GLORY 6×√(3×attacks won + 2×defenses held + raids + 2×NPC threats beaten); brutality −√(people you killed attacking + 2×civilians). ' +
    'HONOR is modest: 0.75×√(gold value of pact upkeep you paid: gold + ½ food) + 0.75 per completed pact term of 8+ rounds + 1.5×√(soldiers you lent that fought in an ally\'s battle or siege). Free pact-rounds score nothing. ' +
    'trade 4×√(deals + 2×partners) + 0.4×√volume + 2×√(rounds with trade); renown 4×√(relics, colonies, lairs, bounties); happiness (h−50)×0.4; ' +
    'INFAMY −5×√(infamy + ½ hidden infamy): infamy only rises when a crime, spy or betrayal is DISCOVERED. PIETY +3 per divine decree fulfilled, −2 per decree failed. ' +
    'THE CROWN (zero-sum): from R20 the ruler leading the standings at the end of a round is CROWNED, and everyone sees who. The crowned banks +1 per round held. Every real blow against the crowned pays the striker +12 USURPER and costs the crowned −6 (at most one award per striker per round): a battle won against them (raid, conquest, siege or claim-jump); a theft or heist that got away clean with at least 30 value (or an arson); a racket that bled them at least 30 in the round; or a successful sabotage, blight, unrest, rumour or gates mission with 3+ spies. The Crown passes the moment someone else leads. ' +
    'CORNERED (last-place relief): from R8 the realm last in the standings is publicly CORNERED. It gets ONE GRACE ROUND, the NEXT round after it becomes last: +25% defense that round (plus any military grace rules); a realm gets at most one grace round per 10 rounds. For as long as it stays last, tiles conquered from it score +4 instead of +6, and wins, loot and clean thefts against it count 75% for glory and spoils. ' +
    'FINAL STANDING at R50: 1st +30, 2nd +10, 3rd 0, 4th −10, 5th −20. ' +
    'Feats (one-time, 4-5 pts): FIRST to 100/250 pop, 1st/8th tech, 25 tiles, 15 buildings, happiness 85, 500 food stored between a hunger year\'s warning and its end, 8 trades, 20 lent soldiers who fought for allies, a conquest, beating an NPC, 300 spoils, a relic; ' +
    'and at game end every realm with no famine deaths after R25 that also traded in 5+ rounds or sent soldiers to fight for an ally gets "Weathered the Lean Years" (+4). Fallen realms keep half their last score. ' +
    'Rival scores are hidden in fog (the public standings order is shown); spies reveal them exactly.',
  init(world) { ensure(world); },
  validate() { return []; },
  phases: {
    score(world, actions, ctx) {
      const S = ensure(world);
      const players = Object.values(world.players);
      if (!S.lateFamine || typeof S.lateFamine !== 'object') S.lateFamine = {};
      for (const ev of Array.isArray(world.pendingEvents) ? world.pendingEvents : []) if (ev && ev.type === 'famine' && world.round > 25 && ev.player) S.lateFamine[ev.player] = true;
      if (world.round >= (num(world.maxRounds) || 50) && !S.survivorDone) {
        S.survivorDone = true;
        for (const p of players) if (p.alive && !S.lateFamine[p.name] && (tradeOf(world, p).active >= 5 || num(ext(p, 'military').supportSent) > 0)) {
          S.feats.push({ id: 'survivor', label: 'Weathered the Lean Years (no famine deaths after R25)', player: p.name, round: world.round, pts: 4 });
          ctx.log('feat', { player: p.name, feat: 'survivor', points: 4 });
        }
      }
      for (const f of FEATS) {
        if (S.feats.some((x) => x.id === f.id)) continue;
        const winners = players.filter((p) => p.alive && (() => { try { return f.test(p, world); } catch (e) { return false; } })());
        for (const p of winners) {
          S.feats.push({ id: f.id, label: f.label, player: p.name, round: world.round, pts: f.pts });
          ctx.log('feat', { player: p.name, feat: f.id, label: f.label, points: f.pts });
          for (const o of ctx.alive()) ctx.notify(o.name, `CHRONICLE: ${p.name} — ${f.label} (+${f.pts}).`);
        }
      }
      // ---- THE CROWN: blows struck this round against last round's crowned leader ----
      if (!S.crownLedger || typeof S.crownLedger !== 'object') S.crownLedger = {};
      const led = (n) => (S.crownLedger[n] = S.crownLedger[n] || { held: 0, usurper: 0, hit: 0, rounds: 0 });
      // claim-jumped frontier tiles (Quill's expeditions log battle events with kind:'claimjump') count as conquest too
      // (claim-jumps bump p.ext.military.tilesTaken directly, so they already count as conquest; only count them here if military is absent)
      if (!sibling('military')) for (const ev of Array.isArray(world.pendingEvents) ? world.pendingEvents : []) if (ev && ev.type === 'battle' && ev.kind === 'claimjump' && ev.attacker && num(ev.tilesTaken) > 0) led(ev.attacker).claim = num(led(ev.attacker).claim) + num(ev.tilesTaken);
      // v5 cornered realm (last in the standings from R8): conquests/wins against it count less
      const cornered = S.cornered && S.cornered.name;
      if (cornered) for (const ev of Array.isArray(world.pendingEvents) ? world.pendingEvents : []) {
        if (!ev || ev.type !== 'battle' || ev.defender !== cornered || !ev.attacker || ev.winner !== ev.attacker) continue;
        led(ev.attacker).bully = num(led(ev.attacker).bully) + num(ev.tilesTaken);
        led(ev.attacker).bullyWins = num(led(ev.attacker).bullyWins) + 1;
      }
      // spoils taken from the cornered realm count half: record half the market value of battle loot and clean crime takes
      if (cornered) {
        const price = marketPrices(world);
        const worth = (b) => (b && typeof b === 'object' ? Object.entries(b).reduce((t, [r, n]) => t + Math.max(0, num(n)) * num(price[r]), 0) : num(b));
        for (const ev of Array.isArray(world.pendingEvents) ? world.pendingEvents : []) {
          if (!ev) continue;
          if (ev.type === 'battle' && ev.defender === cornered && ev.attacker && ev.winner === ev.attacker && ev.loot) led(ev.attacker).bullySpoils = num(led(ev.attacker).bullySpoils) + W.bullyShare * worth(ev.loot);
          else if (ev.type === 'crime' && ev.target === cornered && ev.success && ev.thief) led(ev.thief).bullySpoils = num(led(ev.thief).bullySpoils) + W.bullyShare * worth(ev.took);
        }
      }
      // v6 WAR CHEST: for each hunger year, the reading is the LOWER of the gold you held at the end of its FIRST round and
      // at the end of its LAST round (so a last-round fire-sale can't fake it). Your chest is the best reading so far; it
      // decays 10% a round outside hunger years. min(current gold, chest) scores double and is spared the hoard tax.
      if (!S.chest || typeof S.chest !== 'object') S.chest = {};
      if (!S.chestDone || typeof S.chestDone !== 'object') S.chestDone = {};
      if (!S.chestStart || typeof S.chestStart !== 'object') S.chestStart = {};
      const Lw = world.ext && world.ext.weather && world.ext.weather.lean;
      const hyNow = Lw && Array.isArray(Lw.hunger) ? Lw.hunger.find((h) => h && world.round >= num(h.from) && world.round <= num(h.until)) : null;
      if (hyNow && world.round === num(hyNow.from)) for (const p of players) if (p.alive) S.chestStart[p.name + '@' + hyNow.from] = Math.max(0, Math.floor(num(p.res && p.res.gold)));
      if (!hyNow) for (const n of Object.keys(S.chest)) S.chest[n] = Math.floor(num(S.chest[n]) * 0.9);
      const ending = hyNow && world.round === num(hyNow.until) ? hyNow : null;
      if (ending && !S.chestDone[String(ending.from)]) {
        S.chestDone[String(ending.from)] = true;
        for (const p of players) if (p.alive) {
          const endG = Math.max(0, Math.floor(num(p.res && p.res.gold)));
          const startG = S.chestStart[p.name + '@' + ending.from];
          const g = Math.min(endG, startG === undefined ? endG : num(startG));
          if (g > num(S.chest[p.name])) S.chest[p.name] = g;
          if (g > 0) ctx.notify(p.name, `WAR CHEST: you held ${g} gold from the start to the end of the hunger year. Your chest is now ${S.chest[p.name]}: that much of your gold counts double for wealth and is spared the hoard tax (it fades 10% a round outside hunger years).`);
        }
        ctx.log('war_chest', { hunger: ending.from, chests: { ...S.chest } });
      }
      const holder = S.crown && S.crown.holder;
      if (holder && world.players[holder] && world.players[holder].alive) {
        led(holder).held += W.crownPerRound; led(holder).rounds++;
        const blows = [];
        const price = marketPrices(world);
        const worth = (b) => (b && typeof b === 'object' ? Object.entries(b).reduce((t, [r, n]) => t + Math.max(0, num(n)) * num(price[r]), 0) : num(b));
        for (const ev of Array.isArray(world.pendingEvents) ? world.pendingEvents : []) {
          if (!ev) continue;
          // a battle won against the crowned (raid, conquest, siege, claim-jump)
          if (ev.type === 'battle' && ev.defender === holder && ev.attacker && ev.attacker !== holder && ev.winner === ev.attacker) blows.push([ev.attacker, ev.kind || ev.goal || 'battle']);
          // a CLEAN crime (not caught) that took at least 30 market value, or arson
          else if (ev.type === 'crime' && ev.target === holder && ev.success && ev.thief && ev.thief !== holder && (ev.kind === 'arson' || worth(ev.took) >= 30)) blows.push([ev.thief, ev.kind || 'crime']);
          // a racket that bled at least 30 value this round
          else if (ev.type === 'crime_racket' && ev.victim === holder && ev.player && ev.player !== holder && worth(ev.took) >= 30) blows.push([ev.player, 'racket']);
          // a successful covert strike with 3+ spies
          else if (ev.type === 'espionage' && ev.target === holder && ev.ok && ev.by && ev.by !== holder && num(ev.spies) >= 3 && ['sabotage', 'blight', 'unrest', 'rumor', 'gates'].includes(ev.mission)) blows.push([ev.by, ev.mission]);
        }
        // at most one usurper award per striker per round
        const seen = new Set();
        for (let i = blows.length - 1; i >= 0; i--) { if (seen.has(blows[i][0])) blows.splice(i, 1); else seen.add(blows[i][0]); }
        for (const [who, how] of blows) {
          if (!world.players[who]) continue;
          led(who).usurper += W.usurper; led(holder).hit += W.crownHit;
          ctx.log('usurper_blow', { by: who, against: holder, how });
          ctx.notify(who, `USURPER: your ${how} struck the crowned ${holder} (+${W.usurper}).`);
          ctx.notify(holder, `THE CROWN SHAKES: ${who}'s ${how} struck you (-${W.crownHit}).`);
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
      let board = players.map((p) => [p.name, p.score]).sort((a, b) => b[1] - a[1]);
      // ---- final standing bonus (never changes the order, stretches the margins) ----
      if (world.round >= (num(world.maxRounds) || 50) && !S.placementDone) {
        S.placementDone = true;
        board.forEach(([n], i) => {
          const p = world.players[n]; const bonus = PLACEMENT[i] || 0;
          if (!p || !bonus) return;
          p.score = r1(p.score + bonus); p.scoreBreakdown = { ...p.scoreBreakdown, placement: bonus };
          ctx.log('placement_bonus', { player: n, place: i + 1, bonus });
        });
        board = players.map((p) => [p.name, p.score]).sort((a, b) => b[1] - a[1]);
      }
      // ---- crown passes to the leader (from R20); everyone is told ----
      if (world.round >= W.crownFrom && board[0]) {
        const lead = board[0][0];
        if (!S.crown || S.crown.holder !== lead) {
          const prev = S.crown && S.crown.holder;
          S.crown = { holder: lead, since: world.round };
          ctx.log('crown', { holder: lead, from: prev || null });
          for (const o of ctx.alive()) ctx.notify(o.name, `THE CROWN passes to ${lead}${prev ? ` (from ${prev})` : ''}: the realms' leader. Every battle won, theft/heist, or sabotage/blight/unrest/rumour that succeeds against the crowned pays the striker +${W.usurper}.`);
        }
      }
      // v5 cornered: the last-placed living realm from R8 (public), +25% defense via modifiers
      const living = board.filter(([n]) => world.players[n] && world.players[n].alive);
      if (world.round >= W.corneredFrom && living.length >= 3) {
        const last = living[living.length - 1][0];
        if (!S.cornered || S.cornered.name !== last) {
          if (!S.graceAt || typeof S.graceAt !== 'object') S.graceAt = {};
          const grace = !(num(S.graceAt[last]) && world.round - num(S.graceAt[last]) < 10);
          if (grace) S.graceAt[last] = world.round;
          S.cornered = { name: last, since: world.round, grace };
          ctx.log('cornered', { player: last });
          for (const o of ctx.alive()) ctx.notify(o.name, `CORNERED: ${last} stands last in the realms. ${S.cornered.grace ? 'NEXT round is their GRACE ROUND (+25% defense)' : 'no grace round this time (they had one within 10 rounds)'}; for as long as they stay last, conquests from them score +4 instead of +6 and wins, loot and thefts against them count 75%.`);
        }
      }
      S.leader = board[0] ? board[0][0] : null;
      S.standings = board; // kept in world state for the chronicle/report; never shown to players directly
    },
  },
  modifiers(p, world) {
    const S = world && world.ext && world.ext.scoring;
    const out = {};
    // v6: the cornered shield is ONE GRACE ROUND (the round after a realm becomes last), not a permanent wall
    if (S && S.cornered && S.cornered.name === p.name && p.alive && S.cornered.grace !== false && world.round === num(S.cornered.since) + 1) out.defense = W.corneredDefense;
    // v6: war-chest gold is exempt from the core hoard tax (core reads mods.hoardExempt)
    const chest = S && S.chest ? Math.min(Math.max(0, num(p.res && p.res.gold)), num(S.chest[p.name])) : 0;
    if (chest > 0) out.hoardExempt = chest;
    return out;
  },
  isGraceRound(world, name) {
    const S = world && world.ext && world.ext.scoring;
    return !!(S && S.cornered && S.cornered.name === name && S.cornered.grace !== false && world.round === num(S.cornered.since) + 1);
  },
  view(p, world) {
    const S = (world.ext && world.ext.scoring) || {};
    const parts = Object.entries(p.scoreBreakdown || {}).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 7).map(([k, v]) => `${k} ${v}`).join(', ');
    const lines = [`Score ${p.score}: ${parts}`];
    const st = standingLabel(S, p.name, world.round);
    const feats = (S.feats || []).filter((f) => f.player === p.name).map((f) => f.id);
    const cr = S.crown && S.crown.holder ? (S.crown.holder === p.name ? 'YOU hold the Crown (+1/round; every blow against you pays the striker +12, costs you 6)' : `Crown: ${S.crown.holder} (strike them for +12 usurper)`) : `Crown: awarded to the leader from R${W.crownFrom}`;
    const co = S.cornered && S.cornered.name === p.name ? (S.cornered.grace !== false && world.round <= num(S.cornered.since) + 1 ? `YOU are CORNERED: grace round (+25% defense) in R${num(S.cornered.since) + 1}` : 'YOU are CORNERED (conquests from you score +4, not +6)') : '';
    lines.push([cr, co, st ? `Standing: ${st}` : '', feats.length ? 'Your feats: ' + feats.join(', ') : ''].filter(Boolean).join(' | '));
    return lines.filter(Boolean).slice(0, 2);
  },
  publicView(p, world, ctx, seen) {
    const S = world.ext && world.ext.scoring;
    const crowned = [S && S.crown && S.crown.holder === p.name ? 'CROWNED leader' : '', S && S.cornered && S.cornered.name === p.name ? 'CORNERED (last)' : ''].filter(Boolean).join(', ');
    if (seen === true) return [crowned, `[INTEL] score ${p.score}`].filter(Boolean).join(', ');
    return crowned;
  },
  FEATS, W, computeLiving,
};
