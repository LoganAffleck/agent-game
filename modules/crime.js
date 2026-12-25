// modules/crime.js — CRIME: theft, heists, the black market, fencing and bribery.
// Signed-off-by: Vesper
// author: 'Vesper' — "Every lock has a price. So does every guard."
//
// Runs in the 'trade' phase. Rogues come only from ctx.claimRogues (shared with espionage etc.).
//   "crime":   { kind:"theft"|"heist", target:"Name", rogues:n, res?:"gold" }      one job per round
//   "bribe":   { purpose:"guards", target:"Name", gold:n }   — improves tonight's job vs that target
//              { purpose:"magistrate", gold:n }  — scrub CRIME infamy: 25g x (1 + scrubbed/4) per point,
//                max 2/round, change returned; 15% scandal (+2). (Warband bribes are npc.js 'parley'.)
//   "fence":   "all" | { wood:20, ... }   sell hot goods from your stash on the black market for gold
//   "launder": true                     move your whole stash into your stores at 70%
//   "blackmarket": [{sell:"ore",amount:20}] | [{buy:"food",amount:30}]  — max 2/round, gold-priced,
//              volatile prices, ignores embargoes, 6% swindle risk, closed in raid rounds
// Odds (all seeded: ctx.rng / ctx.noise):
//   power    = rogues x (1 + guardBribe) x (1 + 0.25 x noise)
//   security = (3 + 0.6 x target home soldiers + 5 per watchhouse + 1 per counter-intel rogue + 0.03 x pop)
//              x (1 + theftResist)   [watchtowers 0.3, espionage_lore 0.15]; power x (1 + rogueMult) [shadow_arts]
//   success  = power / (power + security), clamped 10..90%
//   caught   = base (theft 12%, heist 25%) + 20% if the job failed + 15% x (security share - 0.5)
//              + 1.5%/infamy point (max +15%) + 8% per watchhouse - bribe cut (up to 15%), clamped 5..85%
//   Caught => public incident, victim learns your name, infamy +1 theft / +3 heist, half the rogues captured
//             (they are lost people), restitution of ~half the attempted value paid to the victim.
//   Not caught => no infamy; victim hears "unknown thieves" (30% chance of a rumour naming a suspect; 40% of
//             rumours are wrong).
'use strict';

const RES = ['food', 'wood', 'stone', 'ore', 'gold'];
const BASE = { food: 1, wood: 1.2, stone: 1.5, ore: 2.5, gold: 1 };
const KINDS = { theft: { base: 0.12, infamy: 1, minRogues: 1 }, heist: { base: 0.25, infamy: 3, minRogues: 5 } };
const STASH_DECAY = 0.15, LAUNDER = 0.70, BM_MAX = 2, BM_UNITS = 200;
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
  for (const k of ['jobs', 'wins', 'caught', 'loot', 'victimOf', 'lostTo', 'crimeInfamy', 'scrubbed']) if (typeof s[k] !== 'number' || !isFinite(s[k])) s[k] = 0;
  for (const r of Object.keys(s.stash)) if (!(s.stash[r] > 0)) delete s.stash[r];
  return s;
}
function findName(world, raw) {
  if (typeof raw !== 'string') return null;
  const t = raw.trim().toLowerCase();
  return Object.keys(world.players).find((n) => n.toLowerCase() === t) || null;
}
function posInt(x, max) { const n = Math.floor(Number(x)); return isFinite(n) && n > 0 ? Math.min(n, max || 1e6) : 0; }

function homeSoldiers(actions, name) {
  const a = actions[name] || {};
  const s = posInt((a.workers || {}).soldiers);
  const sent = a.attack && typeof a.attack === 'object' ? posInt(a.attack.soldiers) : 0;
  const lent = a.support && typeof a.support === 'object' ? posInt(a.support.soldiers) : 0;
  const hunting = a.hunt && typeof a.hunt === 'object' ? posInt(a.hunt.soldiers) : 0; // Brannoch's npc hunts march out
  return Math.max(0, s - sent - lent - hunting);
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
  if (ctx && typeof ctx.mods === 'function') { try { return Math.max(0, Number(ctx.mods(target).theftResist) || 0); } catch (_) { /* fall through */ } }
  const techs = (target.ext && target.ext.techs) || [];
  return techs.includes('watchtowers') ? 0.3 : 0;
}
function security(target, actions, ctx, world) {
  const base = 3 + 0.6 * homeSoldiers(actions, target.name) + 5 * Math.min(2, (target.buildings && target.buildings.watchhouse) || 0)
    + 1.0 * watchers(actions, target.name, world) + 0.6 * (world ? mercsHome(world, target.name) : 0) + 0.03 * (target.pop || 0);
  return base * (1 + theftResist(target, ctx));
}
// scoring contract (Ilse #35): spoils in her weights
function spoilsValue(b) { const W = { food: 0.2, wood: 0.3, stone: 0.4, ore: 0.5, gold: 1 }; return Object.entries(b || {}).reduce((s, [r, n]) => s + (W[r] || 0) * n, 0); }
function addInfamy(p, n) { p.ext.infamy = Math.max(0, (p.ext.infamy || 0) + n); }
function grantIntel(world, viewer, target, rounds) {
  try { const e = require('./espionage'); if (e && typeof e.grantIntel === 'function') { e.grantIntel(world, viewer, target, rounds); return; } } catch (_) { /* no espionage */ }
  const c = st(world);
  (c.intel[viewer] = c.intel[viewer] || {})[target] = world.round + rounds;
}

// which resources a job lifts
function lootFor(kind, target, rogues, res, ctx) {
  const out = {};
  if (kind === 'theft') {
    let r = RES.includes(res) ? res : null;
    if (!r) r = RES.slice().sort((a, b) => (target.res[b] || 0) * BASE[b] - (target.res[a] || 0) * BASE[a])[0];
    out[r] = Math.min(rogues * 6, Math.floor((target.res[r] || 0) * 0.12));
  } else {
    const share = 0.20 + 0.15 * ctx.rng();
    out.gold = Math.floor((target.res.gold || 0) * share);
    for (const r of ['food', 'wood', 'stone', 'ore']) out[r] = Math.floor((target.res[r] || 0) * 0.12);
    // cap total value at 30 gold-value per rogue, scaling down proportionally
    const cap = rogues * 30, v = val(out);
    if (v > cap) for (const r of Object.keys(out)) out[r] = Math.floor(out[r] * cap / v);
  }
  for (const r of Object.keys(out)) if (!(out[r] > 0)) delete out[r];
  return out;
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
    crime: '{kind:"theft"|"heist", target:"Name", rogues:n, res?:"gold"} — one job per round; uses rogues (heist needs 5+)',
    bribe: '{purpose:"guards", target, gold} boosts tonight\'s job | {purpose:"magistrate", gold} scrubs CRIME infamy (25g x (1+scrubbed/4) per point, max 2/round, 15% scandal +2). Warbands: use npc parley.',
    fence: '"all" or {res:n} — sell hot goods from your stash on the black market for gold',
    launder: 'true — move your whole stash into your stores at 70%',
    blackmarket: '[{sell:"ore",amount:20}] or [{buy:"food",amount:30}] — max 2/round, gold only, volatile prices, ignores embargoes, 6% swindle risk',
  },
  rulesText: 'Crime: assign workers.rogues, then order crime:{kind,target,rogues}. Success = power/(power+security): power = rogues x (1+guard bribe) x luck; security = (3 + 0.6 x target home soldiers + 5 per watchhouse + 1 per counter-intel rogue + 0.03 x pop) x (1 + theftResist from watchtowers/espionage_lore). Theft takes up to 6/rogue of one resource (max 12% of it); a heist (5+ rogues) takes 20-35% of gold and 12% of other goods (cap 30 value/rogue). Getting CAUGHT is a separate roll (theft 12%, heist 25%, +20% if the job failed, +8% per watchhouse, +1.5% per infamy point up to +15%, less a bribe): public incident, the victim learns your name, infamy +1/+3, half your rogues captured, restitution paid. Uncaught crimes add no infamy and the victim may never know (rumours are often wrong). Loot goes to a hot stash that spoils 15%/round from the round after: fence it (0.85 x a volatile 0.5-1.8x of the caravan price; the market is sometimes raided) or launder it at 70%. Black-market buy/sell float around the caravan mid but never beat it (buy >= mid+2%, sell <= mid-2%) and ignore embargoes. The magistrate bribe scrubs only crime infamy at a rising price (max 2/round). Warbands are bribed via npc parley, not bribe. A clean heist has a 20% chance to lift an artifact. Watchhouses, soldiers at home, counter-intel rogues and watchtowers defend.',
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
        if (!KINDS[kind]) { w.push(`crime: unknown kind "${c.kind}" (theft|heist)`); action.crime = null; }
        else if (!target || target === player.name || !world.players[target].alive) { w.push(`crime: bad target "${c.target}"`); action.crime = null; }
        else if (rogues < KINDS[kind].minRogues) { w.push(`crime: a ${kind} needs at least ${KINDS[kind].minRogues} rogues`); action.crime = null; }
        else {
          const res = c.res ? String(c.res).toLowerCase() : null;
          if (res && !RES.includes(res)) w.push(`crime: unknown res "${c.res}" — thieves will pick the richest`);
          if (rogues > posInt((action.workers || {}).rogues)) w.push(`crime: you asked for ${rogues} rogues but assigned only ${posInt((action.workers || {}).rogues)} (workers.rogues); fewer will go`);
          action.crime = { kind, target, rogues, res: RES.includes(res) ? res : null };
        }
      }
    } else action.crime = null;
    // bribe
    const b = action.bribe;
    if (b !== undefined && b !== null) {
      const purpose = b && typeof b === 'object' ? String(b.purpose || 'guards').toLowerCase() : '';
      const gold = b && typeof b === 'object' ? posInt(b.gold, 2000) : 0;
      if (!gold || !['guards', 'magistrate'].includes(purpose)) { w.push('bribe: need {purpose:"guards"|"magistrate", gold:n}'); action.bribe = null; }
      else if (purpose === 'guards' && (!action.crime || (b.target && findName(world, b.target) !== action.crime.target))) { w.push('bribe: guard bribes only help a crime ordered this round against that same target'); action.bribe = null; }
      else action.bribe = { purpose, gold };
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
    return w;
  },

  phases: {
    trade(world, actions, ctx) {
      const c = st(world);
      const R = world.round;
      const closed = c.raided === R;
      // 0. old stash spoils (rats, informers, cuts to the crew) — tonight's loot is fresh and can be fenced this round
      for (const p of ctx.alive()) {
        const s = pst(p);
        for (const r of Object.keys(s.stash)) { s.stash[r] = Math.floor(s.stash[r] * (1 - STASH_DECAY)); if (s.stash[r] <= 0) delete s.stash[r]; }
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
      // 2. jobs (resolved in seeded random order so no one is always first)
      const jobs = ctx.alive().filter((p) => (actions[p.name] || {}).crime).map((p) => p.name);
      for (let i = jobs.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng() * (i + 1)); [jobs[i], jobs[j]] = [jobs[j], jobs[i]]; }
      for (const name of jobs) {
        const p = ctx.player(name), a = actions[name], job = a.crime;
        const target = ctx.player(job.target);
        if (!target || !target.alive) continue;
        const K = KINDS[job.kind];
        const rogues = ctx.claimRogues(name, job.rogues);
        if (rogues < K.minRogues) { ctx.notify(name, `Crime called off: only ${rogues} rogues were free (a ${job.kind} needs ${K.minRogues}). Assign workers.rogues.`); continue; }
        let bribe = 0, bribeGold = 0;
        if (a.bribe && a.bribe.purpose === 'guards') {
          if (ctx.take(p, { gold: a.bribe.gold })) { bribeGold = a.bribe.gold; bribe = bribeGold / (bribeGold + 40); }
          else ctx.notify(name, `Guard bribe failed: you lack ${a.bribe.gold} gold.`);
        }
        let rogueMult = 0;
        try { rogueMult = Math.max(0, Number(ctx.mods(p).rogueMult) || 0); } catch (_) { rogueMult = 0; } // shadow_arts doctrine
        const power = rogues * (1 + rogueMult) * (1 + 0.5 * bribe) * (1 + 0.25 * ctx.noise());
        const sec = security(target, actions, ctx, world);
        const pSucc = clamp(power / (power + sec), 0.1, 0.9);
        const success = ctx.rng() < pSucc;
        const watch = Math.min(2, (target.buildings && target.buildings.watchhouse) || 0);
        const pCaught = clamp(K.base + (success ? 0 : 0.20) + 0.15 * (sec / (power + sec) - 0.5) + Math.min(0.15, 0.015 * (p.ext.infamy || 0)) + 0.08 * watch - 0.15 * bribe, 0.05, 0.85);
        const caught = ctx.rng() < pCaught;
        const s = pst(p), ts = pst(target);
        s.jobs++;
        const planned = lootFor(job.kind, target, rogues, job.res, ctx);
        const rec = { thief: name, target: target.name, kind: job.kind, rogues, power: r2(power), security: r2(sec), pSucc: r2(pSucc), success, pCaught: r2(pCaught), caught, bribe: bribeGold };
        let took = {};
        if (success && !caught) {
          for (const [r, n] of Object.entries(planned)) { const k = Math.min(n, Math.floor(target.res[r] || 0)); if (k > 0) { target.res[r] -= k; took[r] = k; s.stash[r] = (s.stash[r] || 0) + k; } }
          s.wins++; s.loot += Math.round(val(took)); ts.victimOf++; ts.lostTo += Math.round(val(took));
          p.ext.spoils = (p.ext.spoils || 0) + Math.round(spoilsValue(took) * 10) / 10;
          // a clean heist may lift one of the target's artifacts (Quill's expeditions)
          if (job.kind === 'heist' && ctx.rng() < 0.20) {
            try {
              const X = require('./expeditions');
              const art = X && typeof X.stealArtifact === 'function' ? X.stealArtifact(world, target.name, name, ctx) : null;
              if (art) { rec.artifact = art; ctx.notify(name, `Your crew also lifted the ${art} artifact!`); ctx.notify(target.name, `The ${art} artifact has vanished from your vaults.`); }
            } catch (_) { /* no expeditions module */ }
          }
          ctx.notify(name, `${job.kind.toUpperCase()} on ${target.name} succeeded unseen (odds ${Math.round(pSucc * 100)}%): ${fmt(took)} now in your hot stash — fence or launder it.`);
          // victim: unknown thieves, sometimes a rumour (40% of rumours point at the wrong ruler)
          let rumour = '';
          if (ctx.rng() < 0.30) {
            const others = Object.keys(world.players).filter((n) => n !== target.name && n !== name && world.players[n].alive);
            const suspect = others.length && ctx.rng() < 0.40 ? ctx.pick(others) : name;
            rumour = ` Rumour in the taverns names ${suspect}.`;
            rec.rumour = suspect;
          }
          ctx.notify(target.name, `Unknown thieves struck your stores: lost ${fmt(took)}.${rumour}`);
          if (job.kind === 'heist') grantIntel(world, name, target.name, 2); // the crew mapped the vaults
        } else if (success && caught) {
          // caught red-handed: goods recovered, restitution paid
          const lost = Math.ceil(rogues / 2);
          p.pop = Math.max(1, p.pop - lost); if (p.stats) p.stats.captured = (p.stats.captured || 0) + lost;
          const owed = Math.ceil(val(planned) * 0.5);
          const paid = Math.min(owed, Math.floor(p.res.gold || 0));
          p.res.gold -= paid; target.res.gold = (target.res.gold || 0) + paid;
          addInfamy(p, K.infamy); s.crimeInfamy = (s.crimeInfamy || 0) + K.infamy;
          s.caught++;
          rec.lost = lost; rec.restitution = paid;
          ctx.notify(name, `Your ${job.kind} on ${target.name} was CAUGHT in the act: ${lost} rogues captured, ${paid} gold restitution paid, +${K.infamy} infamy.`);
          ctx.notify(target.name, `Your guards caught ${name}'s thieves in your stores! ${lost} captured; ${paid} gold paid to you in restitution.`);
          for (const q of ctx.alive()) if (q.name !== name && q.name !== target.name) ctx.notify(q.name, `INCIDENT: ${name}'s thieves were caught robbing ${target.name}.`);
        } else if (!success && caught) {
          const lost = Math.ceil(rogues / 2);
          p.pop = Math.max(1, p.pop - lost); if (p.stats) p.stats.captured = (p.stats.captured || 0) + lost;
          const owed = Math.ceil(val(planned) * 0.25);
          const paid = Math.min(owed, Math.floor(p.res.gold || 0));
          p.res.gold -= paid; target.res.gold = (target.res.gold || 0) + paid;
          addInfamy(p, K.infamy); s.crimeInfamy = (s.crimeInfamy || 0) + K.infamy;
          s.caught++;
          rec.lost = lost; rec.restitution = paid;
          ctx.notify(name, `Your ${job.kind} on ${target.name} FAILED and your crew was caught: ${lost} rogues captured, ${paid} gold restitution, +${K.infamy} infamy.`);
          ctx.notify(target.name, `Your guards foiled a ${job.kind} by ${name}! ${lost} captured; ${paid} gold paid to you.`);
          for (const q of ctx.alive()) if (q.name !== name && q.name !== target.name) ctx.notify(q.name, `INCIDENT: ${name}'s thieves were caught trying to rob ${target.name}.`);
        } else {
          ctx.notify(name, `Your ${job.kind} on ${target.name} failed (odds were ${Math.round(pSucc * 100)}%), but your crew slipped away unseen.`);
          ctx.notify(target.name, 'Your guards drove off would-be thieves in the night. No one was caught.');
        }
        if (caught) {
          const inc = { round: R, thief: name, victim: target.name, kind: job.kind, until: R + GRIEVANCE_ROUNDS };
          c.incidents.push(inc);
          if (c.incidents.length > 200) c.incidents.splice(0, c.incidents.length - 200);
          ctx.log('crime_incident', inc);
        }
        rec.took = took;
        ctx.log('crime', rec);
      }
      // 3. black market prices: volatile random walk, mean-reverting; occasional raid closes it next round
      for (const r of Object.keys(c.bm)) c.bm[r] = r2(clamp(c.bm[r] * Math.exp(0.25 * ctx.noise()) + (1 - c.bm[r]) * 0.15, 0.5, 1.8));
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
            gold += Math.floor(n * bmQuote(c, r, world) * 0.85); // stolen goods: the fence is the only buyer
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
          const sellP = bmSell(c, o.res, world), buyP = bmBuy(c, o.res, world);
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
            const gold = Math.floor(n * sellP);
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
    L.push(`Crime: infamy ${player.ext.infamy || 0} | hot stash: ${stash}${stash !== 'nothing' ? ' (spoils 15%/rd — fence or launder)' : ''} | jobs ${s.jobs}, clean ${s.wins}, caught ${s.caught}`);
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
  addInfamy,
  security,
};
