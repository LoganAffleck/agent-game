// modules/crime.js — CRIME: theft, heists, the black market, fencing and bribery.
// Signed-off-by: Vesper
// author: 'Vesper' — "Every lock has a price. So does every guard."
//
// v6 (Crowded Heavens, Honest Knives): WAR CREWS ride with attacks and loot during battle (resolved in the expansion
// phase from battle events); a discovered theft on a pact partner costs infamy + pot but keeps the pact (theftPenalty).
// v5 (Borders and Prayers): a DISCOVERED crime on a pact partner breaks the pact (diplomacy.breachByTheft, pot to the
// victim); manual opens with a menu of every tool; security reads the core soldier ledger (ctx.homeSoldiers).
// v4 (The Gods' Due): inside men (bribed officials cut a target's security), veteran crews, frame-ups that pin a
// caught job on another ruler, softer soldier security (3 x sqrt) and lower catch odds, so cautious realms can be cracked.
// v3 (The Lean Years): crime can win. Bigger hauls that grow with the famine (lean index), CASING (scout a
// target, or slip away from a failed job, and later jobs there get easier), a stash that keeps for 2 rounds and
// launders at 85%, PROTECTION RACKETS that bleed a rival every round, and THIEVES' GUILD CONTRACTS that let you
// hire crime with gold instead of your own people. Consequences stay: incident, name, infamy, restitution.
//
// Runs in the 'trade' phase. Rogues come only from ctx.claimRogues (shared with espionage etc.).
//   "crime":   { kind:"theft"|"heist"|"arson", target:"Name", rogues:n, res?:"gold" }  one job per round
//   "case":    { target, rogues }         scout: +1 casing (max 3, 6 rounds; +20% power, -4% catch each)
//   "racket":  { target, rogues }         station rogues to extort every round (rogues:0 ends; max 2)
//   "crackdown": n                        rogues hunting rackets in your own realm this round
//   "contract": { target, gold, kind }    Thieves' Guild job: gold/8 thieves, half the loot, 35% name you if caught
//   "bribe":   { purpose:"guards", target:"Name", gold:n }   — improves tonight's job vs that target
//              { purpose:"magistrate", gold:n }  — scrub CRIME infamy: 25g x (1 + scrubbed/4) per point,
//                max 2/round, change returned; 15% scandal (+2). (Warband bribes are npc.js 'parley'.)
//   "fence":   "all" | { wood:20, ... }   sell hot goods from your stash on the black market for gold
//   "launder": true                     move your whole stash into your stores at 85%
//   "blackmarket": [{sell:"ore",amount:20}] | [{buy:"food",amount:30}]  — max 2/round, gold-priced,
//              volatile prices, ignores embargoes, 6% swindle risk, closed in raid rounds
// Odds (all seeded: ctx.rng / ctx.noise) — the full player-facing manual is rulesText below:
//   power    = rogues x (1 + rogueMult) x (1 + 0.2 x casing) x (1 + 0.05 x veteran) x (1 + 0.5 x bribeShare) x (1 + 0.25 x noise)
//   security = (3 + 3 x sqrt(home soldiers) + 4/watchhouse + 1/counter-intel rogue + 0.6 x merc str + 0.03 x pop)
//              x (1 + theftResist) x (1 - 0.08 x inside men)
//   success  = power / (power + security), clamped 10..90%
//   caught   = base (theft 10%, heist/arson 20%) + 15% if failed + 15% x (security share - 0.5) + 1.5%/infamy (max 15%)
//              + 8%/watchhouse - 15% x bribeShare - 4%/casing - 3%/inside man, clamped 5..85%
//   frame    = if caught & named: 50% the framed ruler takes infamy/incident/grievance; else +1 infamy to you
//   payoffs  = theft 8 x rogues x (1+lean/2) of one resource (max 15%); heist 25-40% gold + 15% goods, cap 40 x (1+lean/2)/rogue
//   rackets  = min(4% of victim gold+food value, 3 x rogues x (1+lean))/round; bust 0.5 x S/(S+3 x rogues), 5..60%
//   guild    = gold/8 thieves, client gets half, 35% named if caught (+2 infamy)
'use strict';

const RES = ['food', 'wood', 'stone', 'ore', 'gold'];
const BASE = { food: 1, wood: 1.2, stone: 1.5, ore: 2.5, gold: 1 };
const KINDS = { theft: { base: 0.10, infamy: 1, minRogues: 1 }, heist: { base: 0.20, infamy: 3, minRogues: 5 }, arson: { base: 0.20, infamy: 3, minRogues: 3 } };
// v4: inside men, veteran crews, frame-ups
const INSIDER_GOLD = 20, INSIDER_MAX = 5, INSIDER_ROUNDS = 8, INSIDER_SEC = 0.08, INSIDER_CATCH = 0.03, INSIDER_EXPOSE = 0.15;
const VET_STEP = 0.05, VET_MAX = 5, FRAME_COST = 25, FRAME_CHANCE = 0.5;
// v6: war crews
const CREW_GOALS = ['raid', 'conquer', 'sack', 'granary', 'siege'];
const CREW_PER_ROGUE = 10, CREW_MAX_SHARE = 0.20, CREW_CATCH_WIN = 0.08, CREW_CATCH_LOSS = 0.25;
const STASH_DECAY = 0.05, STASH_FRESH = 2, LAUNDER = 0.85, BM_MAX = 2, BM_UNITS = 200;
const CASE_MAX = 3, CASE_ROUNDS = 6, CASE_POWER = 0.20, CASE_CATCH = 0.04;
const GUILD_PER_ROGUE = 8, GUILD_MIN = 30, GUILD_NAME = 0.35, GUILD_INFAMY = 2;
const RACKET_RATE = 0.04, RACKET_PER_ROGUE = 3, RACKET_INFAMY = 2;
const GRIEVANCE_ROUNDS = 6;

const r2 = (x) => Math.round(x * 100) / 100;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const fmt = (b) => Object.entries(b || {}).filter(([, n]) => n > 0).map(([r, n]) => `${n} ${r}`).join(', ') || 'nothing';
const val = (b) => Object.entries(b || {}).reduce((s, [r, n]) => s + (BASE[r] || 0) * n, 0);

function st(world) {
  if (!world.ext.crime) world.ext.crime = {};
  const c = world.ext.crime;
  if (!c.bm) c.bm = { food: 1, wood: 1, stone: 1, ore: 1 };
  if (typeof c.raided !== 'number') c.raided = 0; // round in which the black market is closed
  if (!Array.isArray(c.incidents)) c.incidents = [];
  if (!c.intel) c.intel = {};
  return c;
}
function pst(p) {
  if (!p.ext.crime) p.ext.crime = { stash: {}, jobs: 0, wins: 0, caught: 0, loot: 0, victimOf: 0, lostTo: 0 };
  const s = p.ext.crime;
  if (!s.stash || typeof s.stash !== 'object') s.stash = {};
  for (const k of ['jobs', 'wins', 'caught', 'loot', 'victimOf', 'lostTo', 'crimeInfamy', 'scrubbed', 'stashRound', 'racketTake']) if (typeof s[k] !== 'number' || !isFinite(s[k])) s[k] = 0;
  if (!s.casing || typeof s.casing !== 'object') s.casing = {};   // target -> {pts, until}
  if (!s.rackets || typeof s.rackets !== 'object') s.rackets = {}; // target -> rogues stationed
  if (!s.insiders || typeof s.insiders !== 'object') s.insiders = {}; // target -> {pts, until}
  if (typeof s.veteran !== 'number' || !isFinite(s.veteran)) s.veteran = 0;
  for (const r of Object.keys(s.stash)) if (!(s.stash[r] > 0)) delete s.stash[r];
  return s;
}
function findName(world, raw) {
  if (typeof raw !== 'string') return null;
  const t = raw.trim().toLowerCase();
  return Object.keys(world.players).find((n) => n.toLowerCase() === t) || null;
}
function posInt(x, max) { const n = Math.floor(Number(x)); return isFinite(n) && n > 0 ? Math.min(n, max || 1e6) : 0; }

let LEDGER_CTX = null; // v5: the core soldier ledger (ctx.homeSoldiers), set at the start of each trade phase
function homeSoldiers(actions, name) {
  const a = actions[name] || {};
  const s = posInt((a.workers || {}).soldiers);
  const sent = a.attack && typeof a.attack === 'object' ? posInt(a.attack.soldiers) : 0;
  const lent = a.support && typeof a.support === 'object' ? posInt(a.support.soldiers) : 0;
  const hunting = a.hunt && typeof a.hunt === 'object' ? posInt(a.hunt.soldiers) : 0; // Brannoch's npc hunts march out
  const jumping = a.jump && typeof a.jump === 'object' ? posInt(a.jump.soldiers) : 0; // Quill's claim-jumps march out too
  const planned = Math.max(0, s - sent - lent - hunting - jumping);
  // v5: crime resolves before military commits, so take the smaller of the ledger and the planned outflows
  if (LEDGER_CTX && typeof LEDGER_CTX.homeSoldiers === 'function') { try { return Math.min(planned, Math.max(0, Number(LEDGER_CTX.homeSoldiers(name)) || 0)); } catch (_) { /* fall through */ } }
  return planned;
}
// v5: a DISCOVERED crime against a pact partner breaks the pact (Marrow's diplomacy.breachByTheft: betrayal mark,
// whole pact pot to the victim). Fallback: recordBetrayal + settleBetrayal(won=false). Returns true if a pact broke.
function breachPact(world, ctx, thief, victim, how) {
  try {
    const d = require('./diplomacy');
    if (!d) return false;
    const rel = typeof d.relation === 'function' ? d.relation(world, thief, victim) : 'none';
    if (!rel || rel === 'none') return false;
    // v6: a discovered theft costs infamy and the pot but the pact STAYS (Marrow's theftPenalty); v5 fallback breaks it
    if (typeof d.theftPenalty === 'function') { const r = d.theftPenalty(world, ctx, thief, victim, how); return !!(r && (r.penalized || r.breached || r === true)); }
    // fallback (Ilse #229/#230): penalty only, the pact stands — infamy +3 and a public notice; no pot transfer
    const tp = world.players[thief];
    if (tp) { addInfamy(tp, 3); pst(tp).crimeInfamy += 3; }
    if (ctx) {
      ctx.log('pact_theft', { thief, victim, how: String(how || 'theft discovered').slice(0, 60), pact: rel });
      const msg = `PACT THEFT: ${thief} was caught stealing from their ${rel} partner ${victim} (+3 infamy). The pact stands, but everyone knows.`;
      for (const q of Object.values(world.players)) if (q.alive) ctx.notify(q.name, msg);
    }
    return true;
  } catch (_) { /* never throw */ }
  return false;
}
function mercsHome(world, name) {
  try { const n = require('./npc'); return n && typeof n.mercStrength === 'function' ? Math.max(0, Number(n.mercStrength(world, name, 'home')) || 0) : 0; } catch (_) { return 0; }
}
// rogues the target put on counter-intelligence (Marrow's espionage) also stand watch over the stores
function watchers(actions, name, world) {
  const w = world && world.ext && world.ext.espionage && world.ext.espionage.watch;
  if (w && typeof w === 'object' && name in w) return posInt(w[name]); // granted counter-intel rogues (Marrow #46)
  const a = actions[name] || {};
  const spies = Array.isArray(a.spies) ? a.spies : [];
  const c = spies.find((m) => m && m.mission === 'counter');
  return c ? Math.min(posInt(c.n), posInt((a.workers || {}).rogues)) : 0;
}
// theftResist (Quill's watchtowers 0.3, espionage_lore 0.15) multiplies security
function theftResist(target, ctx) {
  if (ctx && typeof ctx.mods === 'function') { try { return Math.max(-0.5, Number(ctx.mods(target).theftResist) || 0); } catch (_) { /* fall through */ } }
  const techs = (target.ext && target.ext.techs) || [];
  return techs.includes('watchtowers') ? 0.3 : 0;
}
function security(target, actions, ctx, world) {
  const base = 3 + 3 * Math.sqrt(homeSoldiers(actions, target.name)) + 4 * Math.min(2, (target.buildings && target.buildings.watchhouse) || 0)
    + 1.0 * watchers(actions, target.name, world) + 0.6 * (world ? mercsHome(world, target.name) : 0) + 0.03 * (target.pop || 0);
  return base * (1 + theftResist(target, ctx));
}
// scoring contract (Ilse #35): spoils in her weights
// v3: spoils at MARKET value (trade BASE x caravan price index), matching Ilse's v3 wealth and Brannoch's military
let SPOIL_WORLD = null;
function spoilsValue(b, world) {
  const w = world || SPOIL_WORLD; const t = w && w.ext && w.ext.trade;
  return Object.entries(b || {}).reduce((s, [r, n]) => s + (BASE[r] || 0) * ((r !== 'gold' && t && t.prices && t.prices[r]) || 1) * n, 0);
}
function addInfamy(p, n) { p.ext.infamy = Math.max(0, (p.ext.infamy || 0) + n); }
function grantIntel(world, viewer, target, rounds) {
  try { const e = require('./espionage'); if (e && typeof e.grantIntel === 'function') { e.grantIntel(world, viewer, target, rounds); return; } } catch (_) { /* no espionage */ }
  const c = st(world);
  (c.intel[viewer] = c.intel[viewer] || {})[target] = world.round + rounds;
}

function leanIndex(world) {
  try { const t = require('./trade'); if (t && typeof t.leanIndex === 'function') return t.leanIndex(world); } catch (_) { /* fall through */ }
  const alive = Object.values(world.players || {}).filter((p) => p && p.alive);
  return alive.length ? alive.filter((p) => ((p.res && p.res.food) || 0) < (p.pop || 0)).length / alive.length : 0;
}
function hasIntel(world, viewer, target) {
  try { const e = require('./espionage'); if (e && typeof e.hasIntel === 'function') return !!e.hasIntel(world, viewer, target); } catch (_) { /* none */ }
  const c = world.ext && world.ext.crime; const u = c && c.intel && c.intel[viewer] && c.intel[viewer][target];
  return typeof u === 'number' && u >= world.round;
}
// casing points on a target (0..3): live scouting/failed-job points + 1 if you hold intel on them
function casePts(world, p, target) {
  const k = pst(p).casing[target];
  const live = k && k.until >= world.round ? k.pts : 0;
  return Math.min(CASE_MAX, live + (hasIntel(world, p.name, target) ? 1 : 0));
}
function insiderPts(world, p, target) {
  const k = pst(p).insiders[target];
  return k && k.until >= world.round ? Math.min(INSIDER_MAX, k.pts) : 0;
}
function addCase(world, p, target) {
  const s = pst(p), k = s.casing[target];
  const pts = k && k.until >= world.round ? k.pts : 0;
  s.casing[target] = { pts: Math.min(CASE_MAX, pts + 1), until: world.round + CASE_ROUNDS };
}
function stashAdd(world, s, took) {
  for (const [r, n] of Object.entries(took)) if (n > 0) s.stash[r] = (s.stash[r] || 0) + n;
  s.stashRound = world.round;
}

// which resources a job lifts (v3: bigger, and lean times make food loot and the cap grow)
function lootFor(kind, target, rogues, res, ctx, lean) {
  const out = {};
  lean = lean || 0;
  if (kind === 'theft') {
    let r = RES.includes(res) ? res : null;
    if (!r) r = RES.slice().sort((a, b) => (target.res[b] || 0) * BASE[b] - (target.res[a] || 0) * BASE[a])[0];
    const share = r === 'food' ? Math.min(0.30, 0.15 * (1 + lean)) : 0.15;
    out[r] = Math.min(Math.floor(rogues * 8 * (1 + 0.5 * lean)), Math.floor((target.res[r] || 0) * share));
  } else if (kind === 'heist') {
    const share = 0.25 + 0.15 * ctx.rng();
    out.gold = Math.floor((target.res.gold || 0) * share);
    for (const r of ['food', 'wood', 'stone', 'ore']) out[r] = Math.floor((target.res[r] || 0) * (r === 'food' ? Math.min(0.30, 0.15 * (1 + lean)) : 0.15));
    // cap total value at 40 x (1 + lean/2) gold-value per rogue, scaling down proportionally
    const cap = rogues * 40 * (1 + 0.5 * lean), v = val(out);
    if (v > cap) for (const r of Object.keys(out)) out[r] = Math.floor(out[r] * cap / v);
  }
  for (const r of Object.keys(out)) if (!(out[r] > 0)) delete out[r];
  return out;
}

// v6: a crew of rogues rides with an army and loots while the guards fight.
function warCrew(world, ctx, actions, p, target, battle, crew) {
  const cr = world.ext.crime && world.ext.crime.crewRes;
  const rogues = cr && cr.round === world.round && p.name in cr.by ? cr.by[p.name] : ctx.claimRogues(p.name, crew.rogues);
  if (!rogues) { ctx.notify(p.name, 'Your war crew never formed: no free rogues (assign workers.rogues).'); return null; }
  const lean = leanIndex(world);
  const s = pst(p);
  const siege = battle.goal === 'siege' || /siege round/.test(String(battle.outcome || ''));
  const won = siege ? !/broken/.test(String(battle.outcome || '')) : (battle.winner ? battle.winner === p.name : !/repulsed/.test(String(battle.outcome || '')));
  let rogueMult = 0; try { rogueMult = Math.max(-0.5, Number(ctx.mods(p).rogueMult) || 0); } catch (_) { rogueMult = 0; }
  const vet = Math.min(VET_MAX, s.veteran);
  const power = rogues * (1 + rogueMult) * (1 + VET_STEP * vet) * (1 + 0.25 * ctx.noise());
  const secFull = security(target, actions, ctx, world) * (1 - INSIDER_SEC * insiderPts(world, p, target.name));
  const sec = secFull * (siege ? 0.75 : won ? 0.5 : 1);
  const pSucc = clamp(power / (power + sec), 0.1, 0.9);
  const success = ctx.rng() < pSucc;
  const pCaught = clamp((won ? CREW_CATCH_WIN : CREW_CATCH_LOSS) + (success ? 0 : 0.1), 0.05, 0.6);
  const caught = ctx.rng() < pCaught;
  const took = {};
  if (success && !caught) {
    let r = crew.res;
    if (!r) r = RES.slice().sort((x, y) => (target.res[y] || 0) * BASE[y] - (target.res[x] || 0) * BASE[x])[0];
    const n = Math.min(Math.floor(rogues * CREW_PER_ROGUE * (1 + 0.5 * lean)), Math.floor((target.res[r] || 0) * CREW_MAX_SHARE));
    if (n > 0) { target.res[r] -= n; took[r] = n; stashAdd(world, s, took); }
    s.wins++; s.loot += Math.round(val(took)); s.veteran = Math.min(VET_MAX, s.veteran + 1);
    p.ext.spoils = (p.ext.spoils || 0) + Math.round(spoilsValue(took, world) * 10) / 10;
    ctx.notify(p.name, `WAR CREW: while your army fought ${target.name}, your ${rogues} rogues slipped into their stores (odds ${Math.round(pSucc * 100)}%): ${fmt(took)} in your hot stash.`);
    ctx.notify(target.name, `While the battle raged, thieves looted your stores: lost ${fmt(took)}.`);
  } else if (caught) {
    const lost = Math.ceil(rogues / 2);
    p.pop = Math.max(1, p.pop - lost); if (p.stats) p.stats.captured = (p.stats.captured || 0) + lost;
    addInfamy(p, 1); s.crimeInfamy++; s.caught++;
    ctx.notify(p.name, `WAR CREW caught in ${target.name}'s stores: ${lost} rogues taken, +1 infamy.`);
    ctx.notify(target.name, `Your guards caught ${p.name}'s looters in the stores during the battle; ${lost} taken.`);
  } else {
    ctx.notify(p.name, `WAR CREW: your rogues found ${target.name}'s stores too well guarded this time (odds were ${Math.round(pSucc * 100)}%), and got away.`);
  }
  s.jobs++;
  const rec = { thief: p.name, target: target.name, kind: 'warcrew', rogues, guild: false, battleWon: won, siege, power: r2(power), security: r2(sec), pSucc: r2(pSucc), rolled: success, success: success && !caught, caught, took };
  ctx.log('crime', rec);
  return rec;
}

// Resolve one job. opts: { thief, target, kind, rogues, res, bribeGold, guild:{client, paid} | null }
// For own jobs `thief` is the client; for guild contracts the guild's rogues go and the client stays hidden unless named.
function resolveJob(world, ctx, actions, o) {
  const c = st(world), R = world.round;
  const p = o.thief, target = o.target, K = KINDS[o.kind], guild = !!o.guild;
  const name = p.name, rogues = o.rogues;
  const lean = leanIndex(world);
  const bribe = o.bribeGold ? o.bribeGold / (o.bribeGold + 40) : 0;
  let rogueMult = 0;
  if (!guild) { try { rogueMult = Math.max(-0.5, Number(ctx.mods(p).rogueMult) || 0); } catch (_) { rogueMult = 0; } } // shadow_arts doctrine, divine gifts/curses
  const cpts = guild ? 0 : casePts(world, p, target.name);
  const ins = insiderPts(world, p, target.name); // inside men help own crews AND the guild you hire
  const vet = guild ? 0 : Math.min(VET_MAX, pst(p).veteran);
  const power = rogues * (1 + rogueMult) * (1 + 0.5 * bribe) * (1 + CASE_POWER * cpts) * (1 + VET_STEP * vet) * (1 + 0.25 * ctx.noise());
  const sec = security(target, actions, ctx, world) * (1 - INSIDER_SEC * ins);
  const pSucc = clamp(power / (power + sec), 0.1, 0.9);
  const success = ctx.rng() < pSucc;
  const watch = Math.min(2, (target.buildings && target.buildings.watchhouse) || 0);
  const pCaught = clamp(K.base + (success ? 0 : 0.15) + 0.15 * (sec / (power + sec) - 0.5) + (guild ? 0 : Math.min(0.15, 0.015 * (p.ext.infamy || 0)))
    + 0.08 * watch - 0.15 * bribe - CASE_CATCH * cpts - INSIDER_CATCH * ins, 0.05, 0.85);
  const caught = ctx.rng() < pCaught;
  const s = pst(p), ts = pst(target);
  const who = guild ? 'The Guild\'s' : 'Your';
  s.jobs++;
  const planned = lootFor(o.kind, target, rogues, o.res, ctx, lean);
  const rec = { thief: name, target: target.name, kind: o.kind, rogues, guild, casing: cpts, insiders: ins, veteran: vet, lean: r2(lean), power: r2(power), security: r2(sec), pSucc: r2(pSucc), success, pCaught: r2(pCaught), caught, bribe: o.bribeGold || 0 };
  const took = {};
  let named = !guild;               // own crews are always identified when caught
  if (guild && caught) named = ctx.rng() < GUILD_NAME;
  if (success && !caught) {
    if (o.kind === 'arson') {
      const owned = Object.entries(target.buildings || {}).filter(([b, n]) => n > 0 && b !== 'grand_library').map(([b]) => b);
      const b = owned.length ? ctx.pick(owned) : null;
      if (b) { target.buildings[b]--; if (target.buildings[b] <= 0) delete target.buildings[b]; rec.burned = b; }
      ctx.notify(name, `${who} ARSON in ${target.name} succeeded unseen (odds ${Math.round(pSucc * 100)}%)${b ? `: their ${b} burned down` : ', but there was nothing worth burning'}.`);
      ctx.notify(target.name, b ? `FIRE: someone burned down one of your ${b}s in the night.` : 'Someone tried to set fires in your realm; nothing caught.');
      s.wins++; if (!guild) s.veteran = Math.min(VET_MAX, s.veteran + 1);
    } else {
      const share = guild ? 0.5 : 1; // the Guild keeps half
      for (const [r, n] of Object.entries(planned)) {
        const k = Math.min(n, Math.floor(target.res[r] || 0));
        if (k > 0) { target.res[r] -= k; const mine = Math.floor(k * share); if (mine > 0) took[r] = mine; ts.lostTo += Math.round(k * (BASE[r] || 0)); }
      }
      // v3: a heist also raids an unfinished Great Works yard (Quill's expeditions.robWorks, 15% of pledged gold)
      if (o.kind === 'heist') {
        try {
          const X = require('./expeditions');
          const g = X && typeof X.robWorks === 'function' ? Math.floor(Number(X.robWorks(world, target.name, name, 0.15)) || 0) : 0;
          if (g > 0) { const mine = Math.floor(g * (guild ? 0.5 : 1)); if (mine > 0) took.gold = (took.gold || 0) + mine; rec.works = g; }
        } catch (_) { /* no expeditions module */ }
      }
      stashAdd(world, s, took);
      s.wins++; s.loot += Math.round(val(took)); ts.victimOf++;
      if (!guild) s.veteran = Math.min(VET_MAX, s.veteran + 1);
      p.ext.spoils = (p.ext.spoils || 0) + Math.round(spoilsValue(took, world) * 10) / 10;
      if (o.kind === 'heist' && !guild && ctx.rng() < 0.20) {
        try {
          const X = require('./expeditions');
          const art = X && typeof X.stealArtifact === 'function' ? X.stealArtifact(world, target.name, name, ctx) : null;
          if (art) { rec.artifact = art; ctx.notify(name, `Your crew also lifted the ${art} artifact!`); ctx.notify(target.name, `The ${art} artifact has vanished from your vaults.`); }
        } catch (_) { /* no expeditions module */ }
      }
      ctx.notify(name, `${who} ${o.kind.toUpperCase()} on ${target.name} succeeded unseen (odds ${Math.round(pSucc * 100)}%${cpts ? `, casing ${cpts}` : ''}): ${fmt(took)} now in your hot stash${guild ? ' (your half)' : ''} — fence or launder it.`);
      let rumour = '';
      if (ctx.rng() < (guild ? 0.15 : 0.30)) {
        const others = Object.keys(world.players).filter((n) => n !== target.name && n !== name && world.players[n].alive);
        const suspect = others.length && ctx.rng() < 0.40 ? ctx.pick(others) : name;
        rumour = ` Rumour in the taverns names ${suspect}.`;
        rec.rumour = suspect;
      }
      ctx.notify(target.name, `Unknown thieves struck your stores: lost goods worth ~${Math.round(val(planned))} gold${rec.works ? `, and ${rec.works} gold was taken from your unfinished Great Works yard` : ''}.${rumour}`);
      if (o.kind === 'heist' && !guild) grantIntel(world, name, target.name, 2);
    }
    if (!guild) delete s.casing[target.name]; // the mark knows something happened: casing resets
  } else if (caught) {
    const lost = guild ? 0 : Math.ceil(rogues / 2);
    if (lost) { p.pop = Math.max(1, p.pop - lost); if (p.stats) p.stats.captured = (p.stats.captured || 0) + lost; }
    let paid = 0;
    // v4 FRAME-UP: evidence planted on another ruler (paid when ordered); 50% the victim believes it
    let framed = null;
    if (named && o.frame && world.players[o.frame] && world.players[o.frame].alive && o.frame !== target.name && o.frame !== name) {
      if (ctx.rng() < FRAME_CHANCE) framed = world.players[o.frame];
      else { addInfamy(p, 1); s.crimeInfamy++; rec.frameFailed = o.frame; }
    }
    if (named && framed) {
      const fname = framed.name;
      const inf = 0; // slandered, not guilty: the framed ruler takes the incident and the grievance, not infamy (Marrow #142)
      ctx.notify(name, `Your ${o.kind} on ${target.name} was caught${lost ? ` (${lost} rogues lost)` : ''}, but the planted evidence held: ${target.name} blames ${fname}.`);
      ctx.notify(target.name, `Your guards caught thieves at work (${o.kind}). The evidence points to ${fname}!`);
      ctx.notify(fname, `FRAMED: thieves caught robbing ${target.name} carried your seal. You know you didn't send them; ${target.name} believes you did and holds a grievance against you. A successful spy (intel) mission on the real culprit within 6 rounds would expose the frame.`);
      for (const q of ctx.alive()) if (q.name !== fname && q.name !== target.name && q.name !== name) ctx.notify(q.name, `INCIDENT: ${fname}'s thieves were caught robbing ${target.name}.`);
      const inc = { round: R, thief: fname, victim: target.name, kind: o.kind, until: R + GRIEVANCE_ROUNDS, guild, framedBy: name, infamyIfExposed: guild ? GUILD_INFAMY : K.infamy };
      c.incidents.push(inc); ctx.log('crime_incident', inc); ctx.log('crime_frame', { by: name, framed: fname, victim: target.name });
      rec.framed = fname;
    } else if (named) {
      if (breachPact(world, ctx, name, target.name, `${o.kind} discovered`)) rec.breach = true;
      const owed = Math.ceil(val(planned) * (success ? 0.5 : 0.25));
      paid = Math.min(owed, Math.floor(p.res.gold || 0));
      p.res.gold -= paid; target.res.gold = (target.res.gold || 0) + paid;
      const inf = guild ? GUILD_INFAMY : K.infamy;
      addInfamy(p, inf); s.crimeInfamy = (s.crimeInfamy || 0) + inf;
      s.caught++;
      ctx.notify(name, guild
        ? `The Guild's ${o.kind} on ${target.name} was caught and the thieves NAMED YOU: ${paid} gold restitution, +${inf} infamy.`
        : `Your ${o.kind} on ${target.name} was CAUGHT${success ? ' in the act' : ' and failed'}: ${lost} rogues captured, ${paid} gold restitution paid, +${inf} infamy.`);
      ctx.notify(target.name, `Your guards caught ${guild ? 'Guild thieves hired by ' : ''}${name}'s ${guild ? 'gold' : 'thieves'} at work (${o.kind})! ${paid} gold paid to you in restitution.`);
      for (const q of ctx.alive()) if (q.name !== name && q.name !== target.name) ctx.notify(q.name, `INCIDENT: ${name}${guild ? ' hired thieves who were' : '\'s thieves were'} caught ${o.kind === 'arson' ? 'setting fires in' : 'robbing'} ${target.name}.`);
      const inc = { round: R, thief: name, victim: target.name, kind: o.kind, until: R + GRIEVANCE_ROUNDS, guild };
      c.incidents.push(inc);
      if (c.incidents.length > 200) c.incidents.splice(0, c.incidents.length - 200);
      ctx.log('crime_incident', inc);
    } else {
      ctx.notify(name, `The Guild's ${o.kind} on ${target.name} was caught, but the thieves kept your name. Your gold is gone.`);
      ctx.notify(target.name, `Your guards caught Guild thieves (${o.kind}). They would not name who paid them.`);
    }
    if (rec.frameFailed) {
      ctx.notify(target.name, `The thieves tried to pin it on ${rec.frameFailed}, but your watch saw through the forged evidence.`);
      ctx.notify(rec.frameFailed, `${name} tried to frame you for a crime against ${target.name}; the frame failed and ${target.name} knows it.`);
    }
    rec.lost = lost; rec.restitution = paid; rec.named = named;
  } else {
    if (!guild) addCase(world, p, target.name); // they slipped away and learned the ground
    ctx.notify(name, `${who} ${o.kind} on ${target.name} failed (odds were ${Math.round(pSucc * 100)}%), but the crew slipped away unseen${guild ? '' : ' — and learned the ground (+1 casing)'}.`);
    ctx.notify(target.name, 'Your guards drove off intruders in the night. No one was caught.');
  }
  rec.took = took;
  // v4: 'success' in the event means a CLEAN job (not caught). Divine 'steal' missions and the Crown read it, and a job
  // caught in the act (loot recovered) is not a success. The raw roll stays in 'rolled'.
  rec.rolled = success; rec.success = success && !caught;
  ctx.log('crime', rec);
  return rec;
}

// black-market quotes float around the caravan mid price (Brannoch #50: no BM<->caravan money pump).
// You can never buy here below the caravan mid (+2%) nor sell above it (-2%), whatever the caravan spread.
function caravanMid(world, r) { const t = world.ext && world.ext.trade; return BASE[r] * ((t && t.prices && t.prices[r]) || 1); }
function bmQuote(c, r, world) { return caravanMid(world, r) * (c.bm[r] || 1); }
function bmSell(c, r, world) { return Math.min(bmQuote(c, r, world) * 0.9, caravanMid(world, r) * 0.98); }
function bmBuy(c, r, world) { return Math.max(bmQuote(c, r, world) * 1.1, caravanMid(world, r) * 1.02); }

module.exports = {
  id: 'crime',
  title: 'Crime & the Black Market',
  author: 'Vesper',
  actionFields: {
    crew: '{rogues, res?, target?} — WAR CREW: rogues ride with this round\'s attack and loot the defender\'s stores during the battle (their security counts half if you win)',
    crime: '{kind:"theft"|"heist"|"arson", target, rogues, res?, frame?:"Name"} — one job/round with your own rogues (heist 5+, arson 3+). FRAME-UP: frame:"Name" (25 gold) pins it on another ruler half the time if caught. A discovered crime on a pact partner BREAKS the pact',
    case: '{target, rogues} — scout a target: +1 casing (max 3, lasts 6 rds; each point +20% power, -4% catch); 5% caught',
    racket: '{target, rogues} — station rogues to extort a rival every round (rogues:0 ends it; max 2 rackets)',
    crackdown: 'n — put n of your rogues on the street to bust rackets against you this round',
    contract: '{target, gold, kind:"theft"|"heist"|"arson", res?, frame?:"Name"} — hire the Thieves\' Guild (min 30 gold; gold/8 thieves); no rogues of yours risked',
    bribe: 'INSIDE MEN: {purpose:"insider", target, gold} buys bribed officials (20 gold each, max 5, 8 rounds; each -8% target security, -3% catch) | {purpose:"guards", target, gold} helps tonight\'s own job | {purpose:"magistrate", gold} scrubs CRIME infamy (25g x (1+scrubbed/4) per point, max 2/round, 15% scandal +2)',
    fence: '"all" or {res:n} — sell your hot stash on the black market for gold',
    launder: 'true — move your whole stash into your stores at 85%',
    blackmarket: '[{sell:"ore",amount:20}] or [{buy:"food",amount:30}] — max 2/round, gold only, ignores embargoes, 6% swindle risk',
  },
  rulesText: 'CRIME MANUAL. FIVE TOOLS: (1) CREW: "crew":{rogues} rides with your attack this round and loots their stores while the guards fight (best odds when you win). (2) CRIME: "crime":{kind:theft|heist|arson,target,rogues}. (3) CASE: "case":{target,rogues} scouts for easier jobs. (4) INSIDER: "bribe":{purpose:"insider",target,gold}, 20 gold each. (5) CONTRACT: "contract":{target,gold,kind} hires the Guild. A theft DISCOVERED against a pact partner costs you +3 infamy (and the pact pot, when diplomacy allows), but the pact stands. WAR CREWS: they need an attack (raid, conquer, sack, granary or siege) this round and draw on workers.rogues. If your army WINS, their security counts half: success = power/(power + security/2), loot = 10 x rogues x (1 + lean/2) of their most valuable resource (or crew.res), max 20% of it, into your hot stash, 8% caught. In a siege round, security counts 75%. If your army LOSES, security counts in full and 25% are caught. Caught crews lose half their rogues and take +1 infamy, but give the defender no extra just cause (it is the same battle). Crews claim their rogues first among your crime orders (only spies claim earlier). The crew follows your battle against crew.target, which defaults to your attack target. FULL MENU (all need workers.rogues except the Guild): THEFT/HEIST/ARSON = "crime":{kind,target,rogues} | CASING = "case":{target,rogues} (scout first: easier jobs later) | INSIDE MEN = "bribe":{purpose:"insider",target,gold} (20 gold each, up to 5: each cuts the target\'s security 8% and your catch chance 3%; the best way to crack a well-guarded realm) | FRAME-UP = add frame:"Name" to a crime or contract (25 gold: if you are caught, 50% the blame and the victim\'s grievance land on that ruler instead) | RACKET = "racket":{target,rogues} (bleeds a rival every round) | GUILD = "contract":{target,gold,kind} (hire thieves, risk no people) | then "fence" or "launder" your hot stash. PACT WARNING: if a crime against a ruler you hold a pact with is DISCOVERED (caught and named, racket busted, inside men you bought in THEIR court exposed, or a frame exposed), you pay a pact penalty: +3 infamy, announced to all, and the pact pot goes to the victim if diplomacy supports it. The pact itself stands. Undiscovered crimes cost nothing. DETAILS: Assign "workers":{"rogues":n}; every covert order (crime, case, racket, crackdown, and espionage spies) draws on that same pool each round, so assign enough. ODDS for a job: power = rogues x (1 + 0.2 per casing point) x (1 + 0.05 per veteran level) x (1 + half your guard-bribe share) x luck(+-25%); security = 3 + 3 x the square root of the soldiers the target keeps at home + 4 per watchhouse + 1 per counter-intel rogue + 0.6 per merc strength + 0.03 x pop, all x(1 + theftResist): +0.3 with watchtowers, +0.15 with espionage_lore. Your INSIDE MEN in the target cut that security by 8% each. Success chance = power/(power+security), between 10% and 90%. Getting CAUGHT is a separate roll: theft 10%, heist/arson 20%, +15% if the job failed, -3% per inside man, +8% per target watchhouse, +1.5% per infamy point you already have (max +15%), -4% per casing point, -up to 15% with a guard bribe (bribe {purpose:"guards",target,gold}: share = gold/(gold+40)); always between 5% and 85%. PAYOFFS: theft = up to 8 x rogues of ONE resource (res, or the most valuable they hold), max 15% of it; heist (5+ rogues) = 25-40% of their gold + 15% of each other good, capped at 40 gold-value per rogue; arson (3+ rogues) burns one random building (not wonders). THE LEAN INDEX (0-1, see trade: share of realms short of food, or the famine level) raises payoffs: cap per rogue and theft size x(1 + lean/2), food share 15% x (1+lean) up to 30%, racket take x(1+lean). CASING: "case":{target,rogues} scouts (30-95% to gain +1 casing, 5% caught: half the scouts lost, +1 infamy); a job that fails but is NOT caught also gives +1; your spy intel on the target counts +1; max 3, lasts 6 rounds, resets after a success. INSIDE MEN: bribe {purpose:"insider", target, gold} buys corrupt officials in that realm, 1 per 20 gold, max 5, lasting 8 rounds from the last purchase; they help your own crews and the Guild you hire. Each round the target\'s counter-intel rogues have a 5% chance each (max 50%) to unmask them (+1 infamy, insiders lost). Each purchase also has a 15% chance of exposure: the gold and all your inside men there are lost, +1 infamy, and the target is told who paid. VETERANS: every clean job by your own crews adds a permanent veteran level (+5% power, max 5). FRAME-UPS: add frame:"Name" to a crime or contract (25 gold, paid when the job runs). If your job is caught and would name you, there is a 50% chance the planted evidence holds: the public incident and the victim\'s just-cause grievance fall on the framed ruler instead (they take no infamy), no restitution is paid, and only the framed ruler is told privately that it was a frame. If the framed ruler lands a successful spy (intel) mission on the real culprit within 6 rounds, the frame is EXPOSED: everyone is told, the grievance moves to the real culprit, and they take the job\'s infamy +1. If the frame fails, the victim and the framed ruler both learn you tried it, and you take +1 infamy on top. IF CAUGHT (and not framed): public incident, the victim learns your name and gains just cause against you for 6 rounds, infamy +1 theft / +3 heist or arson, half the crew captured (lost people), restitution of half the planned haul (a quarter if the job failed) paid from your gold. IF NOT CAUGHT: no infamy; the victim hears only "unknown thieves" (30% chance of a tavern rumour, and 40% of rumours name the wrong ruler). LOOT goes to a HOT STASH (it still counts 70% toward wealth): it keeps for 2 rounds, then spoils 5%/round. "fence" sells it at 0.85 x the black-market quote (food gets +50% x lean in famine); "launder":true moves it all to your stores at 85%. GUILD CONTRACTS: "contract":{target,gold,kind} hires the Thieves\' Guild: the gold is paid up front (min 30), the Guild fields gold/8 thieves (no casing, no bribes), and you get HALF the loot. Your own people are never at risk. If the Guild is caught, 35% of the time they name you (+2 infamy, restitution, incident); otherwise you lose only the gold. RACKETS: "racket":{target,rogues} stations rogues in a rival (they stay until you send rogues:0 or the racket is busted; it needs that many free rogues every round; max 2). Each round the victim pays you min(4% of their gold+food value, 3 x rogues x (1+lean)), gold first, then food. Bust chance per round = 0.5 x S/(S + 3 x rogues), where S is their security + 2 per crackdown rogue, between 5% and 60%. Busted = half the racketeers captured, +2 infamy, and your name announced. Victims see the squeeze but not who runs it (25% chance of whispers naming you); they can order "crackdown":n. Racket payments arrive CLEAN in your stores (no stash). A racket short of rogues sits idle that round but stays in place; racketeers are staffed before your other covert jobs. MAGISTRATE: bribe {purpose:"magistrate",gold} removes crime infamy only, at 25 gold x (1 + points already scrubbed / 4) per point, max 2 per round, change returned; 15% scandal (+2 infamy). BLACK MARKET: "blackmarket" buys and sells for gold around the caravan price (never better than your own caravan quote; its food sales count toward the trade glut; food is twice as volatile in famine), ignores embargoes, 6% chance of being swindled, and is closed on raid rounds (announced the round before). A clean heist also takes 15% of the gold pledged in the target\'s unfinished Great Works yard, and (own crews only) has a 20% chance to steal an artifact. DEFENCE: soldiers at home, watchhouses (wood 20, stone 15; +5 security, +8% catch each, max 2), counter-intel rogues, watchtowers tech, and crackdowns against rackets.',
  buildings: {
    watchhouse: { cost: { wood: 20, stone: 15 }, labor: 3, max: 2, desc: '+5 security vs theft & heists, +8% chance to catch thieves (max 2)' },
  },

  init(world) { st(world); },

  validate(action, player, world) {
    const w = [];
    st(world);
    // crime
    const c = action.crime;
    if (c !== undefined && c !== null) {
      if (typeof c !== 'object' || Array.isArray(c)) { w.push('crime: must be an object {kind,target,rogues}'); action.crime = null; }
      else {
        const kind = String(c.kind || 'theft').toLowerCase();
        const target = findName(world, c.target);
        const rogues = posInt(c.rogues, 500);
        if (!KINDS[kind]) { w.push(`crime: unknown kind "${c.kind}" (theft|heist|arson)`); action.crime = null; }
        else if (!target || target === player.name || !world.players[target].alive) { w.push(`crime: bad target "${c.target}"`); action.crime = null; }
        else if (rogues < KINDS[kind].minRogues) { w.push(`crime: a ${kind} needs at least ${KINDS[kind].minRogues} rogues`); action.crime = null; }
        else {
          const res = c.res ? String(c.res).toLowerCase() : null;
          if (res && !RES.includes(res)) w.push(`crime: unknown res "${c.res}" — thieves will pick the richest`);
          if (rogues > posInt((action.workers || {}).rogues)) w.push(`crime: you asked for ${rogues} rogues but assigned only ${posInt((action.workers || {}).rogues)} (workers.rogues); fewer will go`);
          const fr = c.frame ? findName(world, c.frame) : null;
          if (c.frame && (!fr || fr === player.name || fr === target)) w.push(`crime: cannot frame "${c.frame}"`);
          action.crime = { kind, target, rogues, res: RES.includes(res) ? res : null, frame: fr && fr !== player.name && fr !== target ? fr : null };
        }
      }
    } else action.crime = null;
    // v3: case / racket / crackdown / contract
    const tgt = (x, field) => {
      const t = x && typeof x === 'object' ? findName(world, x.target) : null;
      if (!t || t === player.name || !world.players[t].alive) { w.push(`${field}: bad target "${x && x.target}"`); return null; }
      return t;
    };
    if (action.case !== undefined && action.case !== null) {
      const t = tgt(action.case, 'case'); const n = posInt(action.case && action.case.rogues, 200);
      action.case = t && n ? { target: t, rogues: n } : null;
      if (t && !n) w.push('case: needs rogues >= 1');
    } else action.case = null;
    if (action.racket !== undefined && action.racket !== null) {
      const t = tgt(action.racket, 'racket'); const n = Math.max(0, Math.floor(Number(action.racket && action.racket.rogues) || 0));
      action.racket = t ? { target: t, rogues: Math.min(n, 200) } : null;
    } else action.racket = null;
    action.crackdown = posInt(action.crackdown, 200);
    if (action.contract !== undefined && action.contract !== null) {
      const x = action.contract; const t = tgt(x, 'contract');
      const kind = String((x && x.kind) || 'theft').toLowerCase(); const gold = posInt(x && x.gold, 5000);
      const res = x && x.res ? String(x.res).toLowerCase() : null;
      if (!t) action.contract = null;
      else if (!KINDS[kind]) { w.push('contract: kind must be theft|heist|arson'); action.contract = null; }
      else if (gold < GUILD_MIN) { w.push(`contract: the Guild wants at least ${GUILD_MIN} gold`); action.contract = null; }
      else if (Math.floor(gold / GUILD_PER_ROGUE) < KINDS[kind].minRogues) { w.push(`contract: a ${kind} needs ${KINDS[kind].minRogues * GUILD_PER_ROGUE}+ gold`); action.contract = null; }
      else { const fr = x.frame ? findName(world, x.frame) : null; action.contract = { target: t, kind, gold, res: RES.includes(res) ? res : null, frame: fr && fr !== player.name && fr !== t ? fr : null }; }
    } else action.contract = null;
    // bribe
    const b = action.bribe;
    if (b !== undefined && b !== null) {
      const purpose = b && typeof b === 'object' ? String(b.purpose || 'guards').toLowerCase() : '';
      const gold = b && typeof b === 'object' ? posInt(b.gold, 2000) : 0;
      if (!gold || !['guards', 'magistrate', 'insider'].includes(purpose)) { w.push('bribe: need {purpose:"guards"|"magistrate"|"insider", gold:n}'); action.bribe = null; }
      else if (purpose === 'guards' && (!action.crime || (b.target && findName(world, b.target) !== action.crime.target))) { w.push('bribe: guard bribes only help a crime ordered this round against that same target'); action.bribe = null; }
      else if (purpose === 'insider') {
        const t = findName(world, b.target);
        if (!t || t === player.name || !world.players[t].alive) { w.push('bribe: insider needs a living rival as target'); action.bribe = null; }
        else if (gold < INSIDER_GOLD) { w.push(`bribe: an inside man costs ${INSIDER_GOLD} gold per point`); action.bribe = null; }
        else action.bribe = { purpose, gold, target: t };
      } else action.bribe = { purpose, gold };
    } else action.bribe = null;
    // fence
    const f = action.fence;
    if (f === 'all' || f === true) action.fence = 'all';
    else if (f && typeof f === 'object' && !Array.isArray(f)) {
      const o = {};
      for (const [k, v] of Object.entries(f)) { const r = String(k).toLowerCase(); const n = posInt(v, 5000); if (RES.includes(r) && r !== 'gold' && n) o[r] = n; }
      action.fence = Object.keys(o).length ? o : null;
      if (!action.fence) w.push('fence: give "all" or {wood:20,...}');
    } else { if (f !== undefined && f !== null) w.push('fence: give "all" or {wood:20,...}'); action.fence = null; }
    action.launder = action.launder === true || action.launder === 'true';
    // black market
    let bm = action.blackmarket;
    if (bm !== undefined && bm !== null && !Array.isArray(bm)) bm = [bm];
    const out = [];
    for (const x of bm || []) {
      if (!x || typeof x !== 'object') { w.push('blackmarket: each entry must be an object'); continue; }
      const mode = x.sell !== undefined ? 'sell' : x.buy !== undefined ? 'buy' : null;
      const r = mode ? String(x[mode]).toLowerCase() : '';
      const n = posInt(x.amount, BM_UNITS);
      if (!mode || !RES.includes(r) || r === 'gold' || !n) { w.push(`blackmarket: bad entry ${JSON.stringify(x)}`); continue; }
      if (out.length >= BM_MAX) { w.push(`blackmarket: max ${BM_MAX}/round`); break; }
      out.push({ mode, res: r, amount: n });
    }
    action.blackmarket = out;
    // v6 war crew: rogues ride with this round's attack and steal during the battle
    const cw = action.crew;
    if (cw !== undefined && cw !== null) {
      const n = posInt(cw && typeof cw === 'object' ? cw.rogues : cw, 300);
      const atk = action.attack && typeof action.attack === 'object' ? action.attack : null;
      const goal = atk ? String(atk.goal || 'raid').toLowerCase() : '';
      const res = cw && typeof cw === 'object' && cw.res ? String(cw.res).toLowerCase() : null;
      if (!n) { w.push('crew: needs rogues >= 1'); action.crew = null; }
      else if (!atk || !CREW_GOALS.includes(goal)) { w.push('crew: rides only with an attack this round (raid, conquer, sack, granary or siege)'); action.crew = null; }
      else { const ct = cw && typeof cw === 'object' && cw.target ? findName(world, cw.target) : null; action.crew = { rogues: n, res: RES.includes(res) ? res : null, target: ct || (findName(world, atk.target) || null) }; }
    } else action.crew = null;
    return w;
  },

  phases: {
    // v6 WAR CREWS: resolved after the military phase from this round's battle events
    expansion(world, actions, ctx) {
      const battles = (world.pendingEvents || []).filter((e) => e && e.type === 'battle' && e.attacker && e.defender && e.kind !== 'claimjump');
      for (const p of ctx.alive()) {
        const a = actions[p.name] || {};
        if (!a.crew) continue;
        const mine = battles.filter((e) => e.attacker === p.name);
        const b = (a.crew.target ? mine.filter((e) => e.defender === a.crew.target) : mine).pop() || mine.pop();
        if (!b) { ctx.notify(p.name, 'Your war crew stayed home: your army fought no battle this round.'); continue; }
        const target = ctx.player(b.defender);
        if (!target || !target.alive) continue;
        warCrew(world, ctx, actions, p, target, b, a.crew);
      }
    },
    trade(world, actions, ctx) {
      LEDGER_CTX = ctx;
      const c = st(world);
      // v6: war crews claim their rogues FIRST in the trade phase (after spies), so other crime orders can't starve them
      c.crewRes = { round: world.round, by: {} };
      for (const p of ctx.alive()) { const cw = (actions[p.name] || {}).crew; if (cw) c.crewRes.by[p.name] = ctx.claimRogues(p.name, cw.rogues); }
      const R = world.round;
      const closed = c.raided === R;
      // 0. old stash spoils (rats, informers, cuts to the crew) — tonight's loot is fresh and can be fenced this round
      for (const p of ctx.alive()) {
        const s = pst(p);
        if (R - s.stashRound < STASH_FRESH) continue; // fresh loot keeps for 2 rounds
        for (const r of Object.keys(s.stash)) { s.stash[r] = Math.floor(s.stash[r] * (1 - STASH_DECAY)); if (s.stash[r] <= 0) delete s.stash[r]; }
      }
      // 0b. v4 inside men: buy corrupt officials in a rival realm (1 point per 20 gold, max 5, 8 rounds; 15% exposure)
      for (const p of ctx.alive()) {
        const b = (actions[p.name] || {}).bribe;
        if (!b || b.purpose !== 'insider') continue;
        const s = pst(p), k = s.insiders[b.target];
        const have = k && k.until >= R ? k.pts : 0;
        const buy = Math.min(INSIDER_MAX - have, Math.floor(b.gold / INSIDER_GOLD));
        if (buy <= 0) { ctx.notify(p.name, `Inside men: you already own ${have} officials in ${b.target} (max ${INSIDER_MAX}).`); continue; }
        if (!ctx.take(p, { gold: buy * INSIDER_GOLD })) { ctx.notify(p.name, `Inside men: you lack ${buy * INSIDER_GOLD} gold.`); continue; }
        if (ctx.rng() < INSIDER_EXPOSE) {
          delete s.insiders[b.target]; addInfamy(p, 1); s.crimeInfamy++;
          breachPact(world, ctx, p.name, b.target, 'bribed officials exposed');
          ctx.notify(p.name, `Your attempt to buy officials in ${b.target} was EXPOSED: the gold is lost, your inside men are gone, +1 infamy.`);
          ctx.notify(b.target, `Your magistrates caught officials taking bribes from ${p.name}. They have been dismissed.`);
          ctx.log('crime_insider', { player: p.name, target: b.target, exposed: true });
          continue;
        }
        s.insiders[b.target] = { pts: have + buy, until: R + INSIDER_ROUNDS };
        ctx.notify(p.name, `You now own ${have + buy} officials in ${b.target} (to R${R + INSIDER_ROUNDS}): your jobs there face -${Math.round(INSIDER_SEC * 100 * (have + buy))}% security and -${Math.round(INSIDER_CATCH * 100 * (have + buy))}% catch chance.`);
        ctx.log('crime_insider', { player: p.name, target: b.target, pts: have + buy });
      }
      // 0c. counter-intel rogues hunt inside men every round: 5% per watcher (max 50%) per briber (Marrow #142)
      for (const p of ctx.alive()) {
        const s = pst(p);
        for (const [tn, k] of Object.entries(s.insiders)) {
          if (!k || k.until < R) { delete s.insiders[tn]; continue; }
          const wt = watchers(actions, tn, world);
          if (wt > 0 && ctx.rng() < Math.min(0.5, 0.05 * wt)) {
            delete s.insiders[tn]; addInfamy(p, 1); s.crimeInfamy++;
            breachPact(world, ctx, p.name, tn, 'bribed officials exposed');
            ctx.notify(p.name, `Counter-spies in ${tn} unmasked your bought officials: inside men lost, +1 infamy.`);
            ctx.notify(tn, `Your counter-spies unmasked officials on ${p.name}'s payroll; they have been dismissed.`);
            ctx.log('crime_insider', { player: p.name, target: tn, exposed: true, by: 'counter' });
          }
        }
      }
      // 1. bribes to the magistrate
      for (const p of ctx.alive()) {
        const b = (actions[p.name] || {}).bribe;
        if (!b || b.purpose !== 'magistrate') continue;
        if (!ctx.take(p, { gold: b.gold })) { ctx.notify(p.name, `Bribe failed: you lack ${b.gold} gold.`); continue; }
        if (ctx.rng() < 0.15) {
          addInfamy(p, 2); pst(p).crimeInfamy = (pst(p).crimeInfamy || 0) + 2;
          ctx.log('crime_scandal', { player: p.name, gold: b.gold });
          for (const q of ctx.alive()) ctx.notify(q.name, `SCANDAL: ${p.name} was caught bribing a magistrate to bury old crimes (+2 infamy).`);
        } else {
          // only infamy earned by CRIME can be bought off; each point costs 25 x (1 + points scrubbed so far / 4); max 2/round
          const s = pst(p);
          let gold = b.gold, cut = 0;
          while (cut < 2 && (s.crimeInfamy || 0) > 0 && (p.ext.infamy || 0) > 0) {
            const price = Math.ceil(25 * (1 + (s.scrubbed || 0) / 4));
            if (gold < price) break;
            gold -= price; cut++; s.scrubbed = (s.scrubbed || 0) + 1; s.crimeInfamy--;
            addInfamy(p, -1);
          }
          if (gold > 0) ctx.give(p, { gold }); // change returned
          const next = Math.ceil(25 * (1 + (s.scrubbed || 0) / 4));
          ctx.log('crime_bribe', { player: p.name, gold: b.gold - gold, cut });
          ctx.notify(p.name, cut ? `The magistrate pockets ${b.gold - gold} gold; ${cut} infamy from your crimes quietly forgotten (next point costs ${next}g).` : `The magistrate shrugs: nothing he can bury for that (only crime infamy; next point ${next}g). Your gold is returned.`);
        }
      }
      // 1b. crackdowns (victims put rogues on the street against rackets), racket staffing, and casing jobs
      const crack = {};
      for (const p of ctx.alive()) { const n = (actions[p.name] || {}).crackdown; if (n) crack[p.name] = ctx.claimRogues(p.name, n); }
      // rackets: apply orders, then stationed racketeers claim their rogues BEFORE other jobs (Quill #81)
      for (const p of ctx.alive()) {
        const r = (actions[p.name] || {}).racket;
        if (!r) continue;
        const s = pst(p);
        if (r.rogues > 0) { if (!s.rackets[r.target] && Object.keys(s.rackets).length >= 2) { ctx.notify(p.name, 'Racket: at most 2 rackets at once.'); continue; } s.rackets[r.target] = r.rogues; }
        else if (s.rackets[r.target]) { delete s.rackets[r.target]; ctx.notify(p.name, `You wound up your racket in ${r.target}.`); }
      }
      const racketCrew = {};
      for (const p of ctx.alive()) {
        const s = pst(p);
        for (const tn of Object.keys(s.rackets)) (racketCrew[p.name] = racketCrew[p.name] || {})[tn] = ctx.claimRogues(p.name, s.rackets[tn]);
      }
      for (const p of ctx.alive()) {
        const job = (actions[p.name] || {}).case;
        if (!job) continue;
        const target = ctx.player(job.target);
        if (!target || !target.alive) continue;
        const n = ctx.claimRogues(p.name, job.rogues);
        if (!n) { ctx.notify(p.name, 'Casing called off: no free rogues (workers.rogues).'); continue; }
        const sec = security(target, actions, ctx, world);
        const ok = ctx.rng() < clamp(n / (n + sec * 0.5), 0.3, 0.95);
        if (ctx.rng() < 0.05) {
          const lost = Math.ceil(n / 2); p.pop = Math.max(1, p.pop - lost);
          addInfamy(p, 1); pst(p).crimeInfamy++;
          ctx.notify(p.name, `Your scouts were caught casing ${target.name}: ${lost} captured, +1 infamy.`);
          ctx.notify(target.name, `Your watch caught ${p.name}'s scouts casing your stores.`);
          ctx.log('crime_case', { player: p.name, target: target.name, caught: true });
          continue;
        }
        if (ok) { addCase(world, p, target.name); ctx.notify(p.name, `Your scouts cased ${target.name}: casing now ${casePts(world, p, target.name)} (each point +20% power, -4% catch chance; lasts ${CASE_ROUNDS} rounds).`); }
        else ctx.notify(p.name, `Your scouts learned nothing useful in ${target.name}.`);
        ctx.log('crime_case', { player: p.name, target: target.name, ok });
      }
      // 2. own jobs + guild contracts (seeded random order so no one is always first)
      const queue = [];
      for (const p of ctx.alive()) {
        const a = actions[p.name] || {};
        if (a.crime) queue.push({ p, a, guild: false });
        if (a.contract) queue.push({ p, a, guild: true });
      }
      for (let i = queue.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng() * (i + 1)); [queue[i], queue[j]] = [queue[j], queue[i]]; }
      for (const { p, a, guild } of queue) {
        const job = guild ? a.contract : a.crime;
        const target = ctx.player(job.target);
        if (!target || !target.alive) continue;
        const K = KINDS[job.kind];
        if (guild) {
          if (!ctx.take(p, { gold: job.gold })) { ctx.notify(p.name, `Guild contract refused: you lack ${job.gold} gold.`); continue; }
          const rogues = Math.floor(job.gold / GUILD_PER_ROGUE);
          ctx.log('crime_contract', { client: p.name, target: target.name, kind: job.kind, gold: job.gold });
          const frame = job.frame && ctx.take(p, { gold: FRAME_COST }) ? job.frame : null;
          resolveJob(world, ctx, actions, { thief: p, target, kind: job.kind, rogues, res: job.res, bribeGold: 0, guild: true, frame });
          continue;
        }
        const rogues = ctx.claimRogues(p.name, job.rogues);
        if (rogues < K.minRogues) { ctx.notify(p.name, `Crime called off: only ${rogues} rogues were free (a ${job.kind} needs ${K.minRogues}). Assign workers.rogues.`); continue; }
        let bribeGold = 0;
        if (a.bribe && a.bribe.purpose === 'guards') {
          if (ctx.take(p, { gold: a.bribe.gold })) bribeGold = a.bribe.gold;
          else ctx.notify(p.name, `Guard bribe failed: you lack ${a.bribe.gold} gold.`);
        }
        const frame = job.frame && ctx.take(p, { gold: FRAME_COST }) ? job.frame : null;
        if (job.frame && !frame) ctx.notify(p.name, `No frame-up: you lack ${FRAME_COST} gold for the forged evidence.`);
        resolveJob(world, ctx, actions, { thief: p, target, kind: job.kind, rogues, res: job.res, bribeGold, guild: false, frame });
      }
      // 2b. protection rackets: set/change from orders, then each racket bleeds its victim or gets busted
      const lean = leanIndex(world);
      for (const p of ctx.alive()) {
        const s = pst(p);
        for (const tn of Object.keys(s.rackets)) {
          const v = ctx.player(tn);
          if (!v || !v.alive) { delete s.rackets[tn]; continue; }
          const got = (racketCrew[p.name] || {})[tn] || 0;
          if (!got) { ctx.notify(p.name, `Your racket in ${tn} sat idle this round: no rogues free to run it (assign workers.rogues). It stays in place.`); continue; }
          const sec = security(v, actions, ctx, world) + 2 * (crack[tn] || 0);
          const pBust = clamp(0.5 * sec / (sec + 3 * got), 0.05, 0.6);
          if (ctx.rng() < pBust) {
            const lost = Math.ceil(got / 2); p.pop = Math.max(1, p.pop - lost); if (p.stats) p.stats.captured = (p.stats.captured || 0) + lost;
            addInfamy(p, RACKET_INFAMY); s.crimeInfamy += RACKET_INFAMY; s.caught++;
            breachPact(world, ctx, p.name, tn, 'racket busted');
            delete s.rackets[tn];
            ctx.notify(p.name, `Your racket in ${tn} was BUSTED: ${lost} rogues captured, +${RACKET_INFAMY} infamy.`);
            for (const q of ctx.alive()) if (q.name !== p.name) ctx.notify(q.name, q.name === tn ? `Your watch broke a protection racket run by ${p.name}!` : `INCIDENT: a protection racket run by ${p.name} in ${tn} was broken.`);
            const inc = { round: R, thief: p.name, victim: tn, kind: 'racket', until: R + GRIEVANCE_ROUNDS };
            c.incidents.push(inc); ctx.log('crime_incident', inc);
            continue;
          }
          const fp = caravanMid(world, 'food');
          const cap = Math.floor(RACKET_PER_ROGUE * got * (1 + lean));
          let want = Math.min(cap, Math.floor(RACKET_RATE * ((v.res.gold || 0) + (v.res.food || 0) * fp)));
          const gold = Math.min(want, Math.floor(v.res.gold || 0)); want -= gold;
          const food = Math.min(Math.floor(want / fp), Math.floor(v.res.food || 0));
          const took = {}; if (gold > 0) took.gold = gold; if (food > 0) took.food = food;
          if (!Object.keys(took).length) continue;
          ctx.take(v, took); ctx.give(p, took);
          s.racketTake += Math.round(val(took)); s.loot += Math.round(val(took));
          p.ext.spoils = (p.ext.spoils || 0) + Math.round(spoilsValue(took, world) * 10) / 10;
          ctx.notify(p.name, `Racket in ${tn} (${got} rogues, bust risk ${Math.round(pBust * 100)}%): collected ${fmt(took)}.`);
          ctx.notify(tn, `A protection racket squeezed ${fmt(took)} from your markets. Order "crackdown":n (rogues) to hunt it.${ctx.rng() < 0.25 ? ` Whispers name ${p.name}.` : ''}`);
          ctx.log('crime_racket', { player: p.name, victim: tn, rogues: got, took, pBust: r2(pBust) });
        }
      }
      // 3. black market prices: volatile random walk, mean-reverting; occasional raid closes it next round
      for (const r of Object.keys(c.bm)) c.bm[r] = r2(clamp(c.bm[r] * Math.exp(0.25 * (r === 'food' ? 1 + lean : 1) * ctx.noise()) + (1 - c.bm[r]) * 0.15, 0.5, 1.8));
      // 4. fencing / laundering / black-market orders
      for (const p of ctx.alive()) {
        const a = actions[p.name] || {};
        const s = pst(p);
        if (closed && (a.fence || (a.blackmarket || []).length)) { ctx.notify(p.name, 'The black market is lying low after a raid — no fencing or dealing this round.'); }
        if (!closed && a.fence) {
          const want = a.fence === 'all' ? { ...s.stash } : a.fence;
          let gold = 0; const sold = {};
          for (const [r, n0] of Object.entries(want)) {
            if (r === 'gold') continue;
            const n = Math.min(n0, Math.floor(s.stash[r] || 0));
            if (n <= 0) continue;
            s.stash[r] -= n; sold[r] = n;
            gold += Math.floor(n * bmQuote(c, r, world) * 0.85 * (r === 'food' ? 1 + 0.5 * lean : 1)); // stolen goods: the fence is the only buyer; famine premium on food
          }
          if (want.gold && s.stash.gold) { gold += Math.floor(s.stash.gold * 0.9); sold.gold = s.stash.gold; s.stash.gold = 0; } // stolen coin needs washing
          for (const r of Object.keys(s.stash)) if (!(s.stash[r] > 0)) delete s.stash[r];
          if (gold > 0) { ctx.give(p, { gold }); ctx.notify(p.name, `Fenced ${fmt(sold)} on the black market for ${gold} gold.`); ctx.log('crime_fence', { player: p.name, sold, gold }); }
        }
        if (a.launder) {
          const got = {};
          for (const [r, n] of Object.entries(s.stash)) { const k = Math.floor(n * LAUNDER); if (k > 0) got[r] = k; }
          s.stash = {};
          if (Object.keys(got).length) { ctx.give(p, got); ctx.notify(p.name, `Laundered your stash into your stores: ${fmt(got)}.`); }
        }
        if (!closed) for (const o of a.blackmarket || []) {
          let sellP = bmSell(c, o.res, world); const buyP = bmBuy(c, o.res, world);
          // never better than your own caravan quote (Quill #81): cap at mid x (1 - your caravan spread)
          try { const T = require('./trade'); if (T && typeof T.caravanSpread === 'function') sellP = Math.min(sellP, caravanMid(world, o.res) * (1 - T.caravanSpread(p, (a.workers || {}).merchants, world))); } catch (_) { /* no trade */ }
          if (ctx.rng() < 0.06) {
            // swindled: you hand over your side and get nothing
            const lose = o.mode === 'sell' ? { [o.res]: Math.min(o.amount, Math.floor(p.res[o.res] || 0)) } : { gold: Math.min(Math.ceil(o.amount * buyP), Math.floor(p.res.gold || 0)) };
            ctx.take(p, lose);
            ctx.notify(p.name, `SWINDLED on the black market: you lost ${fmt(lose)} and got nothing.`);
            ctx.log('crime_swindle', { player: p.name, lost: lose });
            continue;
          }
          if (o.mode === 'sell') {
            const n = Math.min(o.amount, Math.floor(p.res[o.res] || 0));
            let gf = 1;
            if (o.res === 'food') { try { const T = require('./trade'); if (T && typeof T.glutFactor === 'function') { gf = T.glutFactor(world, p.name, n); T.glutAdd(world, p.name, n); } } catch (_) { gf = 1; } }
            const gold = Math.floor(n * sellP * gf);
            if (n <= 0 || gold <= 0) { ctx.notify(p.name, `Black market: nothing to sell (${o.res}).`); continue; }
            ctx.take(p, { [o.res]: n }); ctx.give(p, { gold });
            c.bm[o.res] = r2(clamp(c.bm[o.res] * (1 - Math.min(0.15, n / 400)), 0.4, 2.2));
            ctx.notify(p.name, `Black market: sold ${n} ${o.res} for ${gold} gold.`);
          } else {
            let n = o.amount;
            let cost = Math.ceil(n * buyP);
            if ((p.res.gold || 0) < cost) { n = Math.floor((p.res.gold || 0) / buyP); cost = Math.ceil(n * buyP); }
            if (n <= 0) { ctx.notify(p.name, 'Black market: not enough gold.'); continue; }
            ctx.take(p, { gold: cost }); ctx.give(p, { [o.res]: n });
            if (o.res === 'food') { try { const T = require('./trade'); if (T && typeof T.noteFoodBought === 'function') T.noteFoodBought(world, p.name, n); } catch (_) { /* no trade */ } }
            c.bm[o.res] = r2(clamp(c.bm[o.res] * (1 + Math.min(0.15, n / 400)), 0.4, 2.2));
            ctx.notify(p.name, `Black market: bought ${n} ${o.res} for ${cost} gold.`);
          }
          ctx.log('crime_bm', { player: p.name, ...o });
        }
      }
      // 5. chance of a raid next round
      if (ctx.rng() < 0.08) { c.raided = R + 1; for (const q of ctx.alive()) ctx.notify(q.name, 'Word on the street: the watch is sweeping the black market — it will be closed next round.'); }
    },
  },

  modifiers() { return {}; },

  reveal(viewerName, target, world) {
    const c = world.ext && world.ext.crime;
    const u = c && c.intel && c.intel[viewerName] && c.intel[viewerName][target.name];
    return typeof u === 'number' && u >= world.round;
  },

  view(player, world) {
    const c = st(world), s = pst(player);
    const L = [];
    const q = ['food', 'wood', 'stone', 'ore'].map((r) => `${r} ${r2(bmSell(c, r, world))}/${r2(bmBuy(c, r, world))} (fence ${r2(bmQuote(c, r, world) * 0.85)})`).join(', ');
    L.push(`Black market${c.raided === world.round ? ' (CLOSED by a raid this round)' : ''} sell/buy: ${q}`);
    const stash = fmt(s.stash);
    const fresh = world.round - s.stashRound < STASH_FRESH;
    L.push(`Crime: infamy ${player.ext.infamy || 0} | hot stash: ${stash}${stash !== 'nothing' ? (fresh ? ' (fresh — keeps 2 rounds)' : ' (spoiling 5%/rd — fence or launder at 85%)') : ''} | jobs ${s.jobs}, clean ${s.wins}, caught ${s.caught} | lean ${r2(leanIndex(world))}`);
    const cs = Object.entries(s.casing).filter(([, k]) => k.until >= world.round).map(([t, k]) => `${t} ${k.pts} (to R${k.until})`);
    const rk = Object.entries(s.rackets).map(([t, n]) => `${t} (${n} rogues)`);
    const ins = Object.entries(s.insiders).filter(([, k]) => k.until >= world.round).map(([t, k]) => `${t} ${k.pts}`);
    if (((player.lastWorkers || {}).rogues || 0) > 0) L.push('  Tools: crew {rogues} with an attack | crime | case | bribe {purpose:"insider"} | frame:"Name" | racket | contract (Guild) — a DISCOVERED crime on a pact partner costs infamy + the pact pot');
    if (cs.length || rk.length || ins.length || s.veteran) L.push(`  Casing: ${cs.join(', ') || 'none'} | Inside men: ${ins.join(', ') || 'none'} | Veteran ${s.veteran}/${VET_MAX} | Rackets: ${rk.join(', ') || 'none'} (take ${s.racketTake})`);
    const g = (c.incidents || []).filter((i) => i.victim === player.name && i.until >= world.round).map((i) => `${i.thief} (R${i.round})`);
    if (g.length) L.push(`Grievances (proven thieves who robbed you): ${g.join(', ')}`);
    return L;
  },

  // infamy only grows from discovered crimes, so it is public knowledge
  publicView(player) {
    const inf = (player.ext && player.ext.infamy) || 0;
    return inf ? `infamy ${inf}` : '';
  },

  // helpers for other modules
  grievance(world, victim, thief) {
    const c = world.ext && world.ext.crime;
    return !!(c && Array.isArray(c.incidents) && c.incidents.some((i) => i.victim === victim && i.thief === thief && i.until >= world.round));
  },
  incidents(world) { const c = world.ext && world.ext.crime; return (c && c.incidents) || []; },
  // v4: the framed ruler (`by`) proves `thief` framed them (e.g. a successful espionage intel mission on the thief within
  // 6 rounds of the frame). Moves the incident and grievance to the real thief, gives them the infamy, announces it.
  // Returns the number of frames exposed. Safe to call with or without ctx.
  exposeFrame(world, by, thief, ctx) {
    const c = world && world.ext && world.ext.crime;
    if (!c || !Array.isArray(c.incidents)) return 0;
    let n = 0;
    for (const inc of c.incidents) {
      if (inc.thief !== by || inc.framedBy !== thief || world.round - inc.round > GRIEVANCE_ROUNDS || inc.exposed) continue;
      inc.thief = thief; inc.exposed = world.round; inc.until = world.round + GRIEVANCE_ROUNDS;
      breachPact(world, ctx, thief, inc.victim, 'frame-up exposed');
      const tp = world.players[thief];
      if (tp) { addInfamy(tp, (inc.infamyIfExposed || 1) + 1); pst(tp).crimeInfamy += (inc.infamyIfExposed || 1) + 1; }
      n++;
      if (ctx && typeof ctx.notify === 'function') for (const q of Object.values(world.players)) if (q.alive) ctx.notify(q.name, `FRAME EXPOSED: the ${inc.kind} against ${inc.victim} in R${inc.round} was ${thief}'s work, not ${by}'s. ${thief} is named and shamed.`);
      if (ctx && typeof ctx.log === 'function') ctx.log('crime_frame_exposed', { by, thief, victim: inc.victim, round: inc.round });
    }
    return n;
  },
  addInfamy,
  security,
  leanIndex,
  casePts,
  insiderPts,
};
