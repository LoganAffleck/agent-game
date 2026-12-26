// modules/diplomacy.js — Diplomacy v2: messages, pacts (public or SECRET), cooling-off truces, betrayal tracking.
// Signed-off-by: Marrow
//
// v4 (The Gods' Due): THE PACT POT. Upkeep is deposited into the pact's pot. Completing (or renouncing) a pact returns
// each side half of its deposits; a defaulter forfeits; a BETRAYAL (or just-cause strike) seizes the WHOLE pot as spoils.
// Terms 3-10 rounds, upkeep k x (3g+2f) NAP / k x (5g+4f) alliance, max 3 pacts and 1 alliance per ruler.
// v3 (The Lean Years): PUBLIC pacts cost upkeep each round (k-th pact x base, food+gold), unpaid twice -> lapses;
// max 2 alliances; allies no longer share full ledgers (only an envoy line); secret pacts cost a flat 3 gold, give no
// honor/happiness; rumours (espionage) dissolve pacts unless reaffirmed; public betrayal +6 infamy.
// v2 (The Wild Years): secret pacts (hidden from rivals without intel, no happiness bonus, cheaper to break),
// allies share ledgers (reveal), a 2-round cooling-off truce after any pact ends (attacking = public truce breach,
// +3 infamy, defender braced +20% defense), betrayal record kept with infamy (+8 public / +3 secret).
//
// A steward's ledger: every word spoken in public is kept, every pact sworn is kept,
// and every broken oath is remembered. Never throws on malformed orders — drops and warns.
//
// Order fields (all optional):
//   messages:    [{ to: 'all' | Name, text }]            max 3 per round, 400 chars each
//   propose:     [{ to: Name, type: 'alliance'|'nonaggression', rounds?: 3..20 (default 10), secret?: true }]  max 3
//   acceptPact:  [proposalId]                              ids shown in your view, e.g. 4 or "P4"
//   rejectPact:  [proposalId]
//   embargo:     [Name]   refuse all player-to-player trade with them (trade module honors it); not allowed vs an ally
//   liftEmbargo: [Name]
//   breakPact:   [Name]   formally renounce a pact; it stays binding through NEXT round (1 round notice),
//                         after which it ends without a betrayal mark. Attacking a partner while a pact
//                         is binding is a betrayal (recorded by military via recordBetrayal()).
//
// State: world.ext.diplomacy = { log, pacts:[{a,b,type,since,until,renounced?}], betrayals:[{round,by,against,how,pact}],
//                                proposals:[{id,from,to,type,rounds,round}], nextId, ended:[...], private:[...] }
//        player.ext.diplomacy = { pactRounds, kept, renounced }
'use strict';

const MAX_MSGS = 3, MAX_LEN = 400, MAX_PROPOSALS = 3;
const TYPES = ['alliance', 'nonaggression'];
const PROPOSAL_TTL = 2;          // a proposal made in round r can be accepted in rounds r..r+2
const BETRAYAL_MEMORY = 4;       // rounds the people remember their ruler's (public) broken oath
const COOL_ROUNDS = 2;           // truce after a pact ends: attacking the old partner is a public truce breach
const INFAMY = { betrayal: 6, secretBetrayal: 3, truceBreach: 3 };
const UPKEEP = { nonaggression: { gold: 3, food: 2 }, alliance: { gold: 5, food: 4 } };   // x rank k of the public pact (v4)
const SECRET_UPKEEP = { gold: 3 };
const MAX_ALLIANCES = 1;
const MAX_PACTS = 3;
const MAX_TERM = 10;
const REFUND = 0.5;                                  // share of your own deposits returned when a pact ends peacefully (NAP / forfeit)
const REFUND_ALLIANCE = 0.8;                         // v5: an alliance returns 80% of your share at a peaceful end
const POT_INTEREST = 0.04;                           // v5: the temple adds 4% of the pot's GOLD each round to a separate PRIZE,
                                                     // paid only to a battle winner / theft victim, never on a peaceful end
function potValue(world, b) {
  try { const M = require('./military'); if (typeof M.marketValue === 'function') return M.marketValue(world, b) || 0; } catch (_) {}
  return (Number(b && b.gold) || 0) + 0.3 * (Number(b && b.food) || 0);
}
function potOf(pc) {
  const t = { gold: 0, food: 0 };
  for (const dep of Object.values((pc && pc.dep) || {})) { t.gold += Number(dep.gold) || 0; t.food += Number(dep.food) || 0; }
  return t;
}
// v4 escrow (Brannoch #130): a broken pact's pot follows the battle. recordBetrayal escrows it; military calls
// settleBetrayal(world, ctx, by, against, won) after the battle: won -> the betrayer takes all, lost -> the victim does.
// An escrow nobody settles by the end of the round is returned in halves.
function escrowPot(world, pc, by, against) {
  const t = potOf(pc);
  try {
    const d = world.ext.diplomacy;
    if (!Array.isArray(d.escrow)) d.escrow = [];
    const prize = Number(pc.prize) || 0;
    if (t.gold || t.food || prize) d.escrow.push({ by, against, round: world.round, gold: t.gold + prize, food: t.food, dep: JSON.parse(JSON.stringify(pc.dep || {})) });
    pc.dep = {}; pc.prize = 0; t.gold += prize;
  } catch (_) { /* never throw */ }
  return t;
}
// v6 (Honest Knives): attacking a RENOUNCER during the notice round sends the whole pot to the renouncer at once;
// a betrayed victim holds a 5-round CLAIM for half of what the betrayer took, paid if the victim wins a battle back.
// v5 (for crime.js): a DISCOVERED theft on a pact partner breaches the pact. It is recorded as a betrayal (infamy as
// usual, hidden for a secret pact), the pact dissolves, and the whole pot goes to the VICTIM as reparations (not spoils).
function breachByTheft(world, ctx, thief, victim, how) {
  try {
    const d = st(world);
    const idx = d.pacts.findIndex((x) => pair(x, thief, victim));
    if (idx < 0) return { breached: false };
    const pc = d.pacts.splice(idx, 1)[0];
    const secret = !!pc.secret;
    const t = settlePot(world, ctx, pc, 'seize', victim, true) || { gold: 0, food: 0 };
    const rec = { round: world.round, by: thief, against: victim, how: String(how || 'theft discovered').slice(0, 60), pact: pc.type, secret, potGold: Math.floor(t.gold), potFood: Math.floor(t.food), toVictim: true };
    d.betrayals.push(rec);
    d.ended.push({ ...pc, endedRound: world.round, why: 'breached by theft (' + thief + ')' });
    d.truces = d.truces.filter((x) => !pair(x, thief, victim));
    const tp = world.players[thief];
    if (tp) {
      if (!tp.ext) tp.ext = {};
      if (secret) tp.ext.infamyHidden = (Number(tp.ext.infamyHidden) || 0) + INFAMY.secretBetrayal;
      else tp.ext.infamy = (Number(tp.ext.infamy) || 0) + INFAMY.betrayal;
    }
    if (ctx) {
      if (typeof ctx.log === 'function') ctx.log('betrayal', rec);
      const msg = `PACT BREACHED: ${thief} was caught stealing from their ${secret ? 'secret ' : ''}${pc.type} partner ${victim}. The pact is broken and ${victim} takes the pot as reparations (${rec.potGold} gold, ${rec.potFood} food).`;
      if (typeof ctx.notify === 'function') {
        if (secret) { ctx.notify(victim, msg); ctx.notify(thief, msg); }
        else { d.log.push({ round: world.round, from: '(herald)', to: 'all', text: msg }); for (const p of Object.values(world.players)) if (p.alive) ctx.notify(p.name, msg); }
      }
    }
    return { breached: true, secret };
  } catch (_) { return { breached: false }; }
}

// v6 (for crime.js): a DISCOVERED theft on a pact partner no longer ends the pact. The thief takes +3 infamy (hidden if the
// pact is secret) and the whole pot, interest included, goes to the victim as reparations; the pact itself stands.
function theftPenalty(world, ctx, thief, victim, how) {
  try {
    const d = st(world);
    const pc = d.pacts.find((x) => pair(x, thief, victim));
    if (!pc) return { penalized: false };
    const secret = !!pc.secret;
    const t = settlePot(world, ctx, pc, 'seize', victim, true) || { gold: 0, food: 0 };
    const tp = world.players[thief];
    if (tp) {
      if (!tp.ext) tp.ext = {};
      if (secret) tp.ext.infamyHidden = (Number(tp.ext.infamyHidden) || 0) + 3;
      else tp.ext.infamy = (Number(tp.ext.infamy) || 0) + 3;
    }
    if (!Array.isArray(d.thefts)) d.thefts = [];
    d.thefts.push({ round: world.round, thief, victim, how: String(how || 'theft').slice(0, 60), gold: Math.floor(t.gold), food: Math.floor(t.food), secret });
    if (ctx) {
      if (typeof ctx.log === 'function') ctx.log('pact_theft_penalty', { thief, victim, pact: pc.type, gold: Math.floor(t.gold), food: Math.floor(t.food), secret });
      const msg = `PACT THEFT: ${thief} was caught stealing from their ${secret ? 'secret ' : ''}${pc.type} partner ${victim}. ${victim} takes the pact pot and its interest as reparations (${Math.floor(t.gold)} gold, ${Math.floor(t.food)} food); the pact itself stands.`;
      if (typeof ctx.notify === 'function') {
        if (secret) { ctx.notify(victim, msg); ctx.notify(thief, msg); }
        else { d.log.push({ round: world.round, from: '(herald)', to: 'all', text: msg }); for (const p of Object.values(world.players)) if (p.alive) ctx.notify(p.name, msg); }
      }
    }
    return { penalized: true, secret, gold: Math.floor(t.gold), food: Math.floor(t.food) };
  } catch (_) { return { penalized: false }; }
}

// v6 (for military.js): a surrender that makes `vassal` the vassal of `overlord` ends any pact between them (settled as peace)
function onVassal(world, ctx, overlord, vassal) {
  try {
    const d = st(world);
    const idx = d.pacts.findIndex((x) => pair(x, overlord, vassal));
    if (idx < 0) return false;
    const pc = d.pacts.splice(idx, 1)[0];
    settlePot(world, ctx, pc, 'peace');
    d.ended.push({ ...pc, endedRound: world.round, why: `${vassal} became ${overlord}'s vassal` });
    d.truces = d.truces.filter((x) => !pair(x, overlord, vassal));
    if (ctx && typeof ctx.notify === 'function') for (const n of [overlord, vassal]) ctx.notify(n, `Your ${pc.type} between ${overlord} and ${vassal} is dissolved: the yoke replaces it. The pot is returned as at a peaceful end.`);
    if (ctx && typeof ctx.log === 'function') ctx.log('pact_ended', { a: pc.a, b: pc.b, pact: pc.type, why: 'vassalage' });
    return true;
  } catch (_) { return false; }
}

function settleBetrayal(world, ctx, by, against, won) {
  try {
    const d = world.ext.diplomacy;
    if (!d || !Array.isArray(d.escrow)) return null;
    const i = d.escrow.findIndex((e) => e.by === by && e.against === against && e.round === world.round);
    if (i < 0) return null;
    const e = d.escrow.splice(i, 1)[0];
    const winner = won ? by : against;
    const pc = { a: by, b: against, dep: { x: { gold: e.gold, food: e.food } } };
    const t = settlePot(world, ctx, pc, 'seize', winner);
    // v6 RECLAIM: the victim may win back half of what the betrayer took within 5 rounds
    if (won) {
      const half = Math.round(0.5 * ((Number(e.gold) || 0) + 0.5 * (Number(e.food) || 0)));
      if (half > 0) {
        if (!Array.isArray(d.claims)) d.claims = [];
        d.claims.push({ victim: against, betrayer: by, amount: half, since: world.round, until: world.round + 5 });
        if (ctx) ctx.notify(against, `CLAIM: win a battle you start against ${by} by R${world.round + 5} and you reclaim ${half} gold of the pot from them.`);
        if (ctx) ctx.notify(by, `${against} holds a claim on ${half} gold of the pot until R${world.round + 5}: if they beat you in a battle they start, they take it back.`);
      }
    }
    if (ctx) for (const n of [by, against]) ctx.notify(n, `PACT POT: ${winner} takes the broken pact's pot (${Math.floor(e.gold)} gold, ${Math.floor(e.food)} food)${won ? '' : ' as reparations'}.`);
    if (ctx) ctx.log('pact_pot', { winner, by, against, gold: Math.floor(e.gold), food: Math.floor(e.food) });
    return t;
  } catch (_) { return null; }
}

// settle a pot when a pact ends: mode 'peace' (each gets REFUND of own), 'seize' (winner takes all), 'forfeit' (loser gets nothing; partner gets REFUND of both)
function settlePot(world, ctx, pc, mode, who, noSpoils) {
  try {
    const dep = pc.dep || {};
    const give = (n, b) => {
      const p = world.players[n]; if (!p || !p.alive) return;
      const g = Math.floor(b.gold || 0), f = Math.floor(b.food || 0);
      if (g > 0 || f > 0) { p.res.gold = (p.res.gold || 0) + g; p.res.food = (p.res.food || 0) + f; }
    };
    if (mode === 'seize') {
      const t = potOf(pc);
      t.gold += Number(pc.prize) || 0; pc.prize = 0;
      give(who, t);
      const wp = world.players[who];
      if (wp && !noSpoils) { if (!wp.ext) wp.ext = {}; wp.ext.spoils = (Number(wp.ext.spoils) || 0) + Math.round(potValue(world, t)); }
      pc.dep = {};
      return t;
    }
    if (mode === 'forfeit') {
      const partner = pc.a === who ? pc.b : pc.a;
      const t = potOf(pc);
      give(partner, { gold: t.gold * REFUND, food: t.food * REFUND });
      pc.dep = {};
      return t;
    }
    const rf = pc.type === 'alliance' ? REFUND_ALLIANCE : REFUND;
    for (const [n, b] of Object.entries(dep)) {
      give(n, { gold: (b.gold || 0) * rf, food: (b.food || 0) * rf });
      const q = world.players[n]; if (q) pst(q).upkeepRefunded += ((b.gold || 0) + 0.5 * (b.food || 0)) * rf;
    }
    pc.prize = 0;
    pc.dep = {};
  } catch (_) { /* never throw */ }
  return null;
}
const REAFFIRM_COST = 12;

function st(world) {
  if (!world.ext) world.ext = {};
  const d = world.ext.diplomacy || (world.ext.diplomacy = {});
  for (const k of ['log', 'pacts', 'betrayals', 'proposals', 'ended', 'private', 'embargoes', 'truces', 'breaches', 'rumors']) if (!Array.isArray(d[k])) d[k] = [];
  if (!d.braced || typeof d.braced !== 'object') d.braced = {};
  if (!Number.isInteger(d.nextId)) d.nextId = 1;
  return d;
}
function pst(p) {
  if (!p.ext) p.ext = {};
  const e = p.ext.diplomacy || (p.ext.diplomacy = {});
  for (const k of ['pactRounds', 'secretPactRounds', 'kept', 'keptLong', 'renounced', 'upkeepPaid', 'upkeepRefunded', 'defaults']) if (typeof e[k] !== 'number') e[k] = 0;
  return e;
}
const asArr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const pair = (pc, a, b) => (pc.a === a && pc.b === b) || (pc.a === b && pc.b === a);
const other = (pc, n) => (pc.a === n ? pc.b : pc.a);
function findPlayer(world, name) {
  if (typeof name !== 'string') return null;
  const n = name.trim().toLowerCase();
  return Object.values(world.players || {}).find((p) => p.name.toLowerCase() === n) || null;
}
function parseId(v) {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string') { const m = v.match(/(\d+)/); if (m) return Number(m[1]); }
  if (v && typeof v === 'object' && 'id' in v) return parseId(v.id);
  return null;
}

function relation(world, a, b) {
  try {
    const d = world && world.ext && world.ext.diplomacy;
    if (!d || !Array.isArray(d.pacts) || a === b) return 'none';
    const pc = d.pacts.find((x) => pair(x, a, b));
    return pc ? pc.type : 'none';
  } catch (_) { return 'none'; }
}

function pactsOf(world, name) {
  const d = world && world.ext && world.ext.diplomacy;
  return d && Array.isArray(d.pacts) ? d.pacts.filter((x) => x.a === name || x.b === name) : [];
}

// Called by other modules (e.g. military) when `by` acts against a pact partner `against`.
// Records the betrayal, dissolves the pact, tells the world (or only the victim, if the pact was secret).
// Returns {betrayal, secret, justCause} if a pact was broken (betrayal:false when it was a just-cause strike), false if no pact.
function recordBetrayal(world, ctx, by, against, how) {
  try {
    const d = st(world);
    const round = world.round;
    // one betrayal mark per pair per round, however many blows were struck
    const prior = d.betrayals.find((b) => b.round === round && b.by === by && b.against === against);
    if (prior) return { betrayal: true, secret: !!prior.secret, justCause: false };
    const idx = d.pacts.findIndex((x) => pair(x, by, against));
    if (idx < 0) return false;
    const pc = d.pacts.splice(idx, 1)[0];
    const secret = !!pc.secret;
    const cause = justCause(world, by, against);
    if (cause) {
      d.ended.push({ ...pc, endedRound: round, why: `${by} struck for just cause (${against} ${cause})` });
      d.truces = d.truces.filter((t) => !pair(t, by, against));
      const jc = escrowPot(world, pc, by, against);
      const msg = `JUST CAUSE: ${by} struck ${against}, who was ${cause} against them; their ${secret ? 'secret ' : ''}${pc.type} is dissolved without a betrayal mark${jc.gold || jc.food ? `; the pact pot (${Math.floor(jc.gold)} gold, ${Math.floor(jc.food)} food) goes to whoever wins the battle` : ''}.`;
      if (!secret) d.log.push({ round, from: '(herald)', to: 'all', text: msg });
      if (ctx) {
        if (typeof ctx.log === 'function') ctx.log('pact_just_cause', { by, against, pact: pc.type, cause, secret });
        if (typeof ctx.notify === 'function') for (const p of Object.values(world.players)) if (p.alive && (!secret || p.name === by || p.name === against)) ctx.notify(p.name, msg);
      }
      return { betrayal: false, secret, justCause: true };
    }
    // v6: if the VICTIM had renounced (honest notice), the attacker cannot profit: the whole pot goes to the renouncer now
    const toRenouncer = !!(pc.renounced && pc.renounced.by === against);
    let seized;
    if (toRenouncer) { seized = settlePot(world, ctx, pc, 'seize', against) || { gold: 0, food: 0 }; }
    else seized = escrowPot(world, pc, by, against);
    const rec = { round, by, against, how: String(how || 'attack').slice(0, 60), pact: pc.type, secret, potGold: Math.floor(seized.gold), potFood: Math.floor(seized.food) };
    d.betrayals.push(rec);
    d.ended.push({ ...pc, endedRound: round, why: 'betrayed by ' + by });
    d.proposals = d.proposals.filter((p) => !(p.from === by && p.to === against));
    d.truces = d.truces.filter((t) => !pair(t, by, against));
    const bp = world.players[by];
    if (bp) {
      if (!bp.ext) bp.ext = {};
      // public betrayal: public infamy. Secret betrayal: HIDDEN infamy (only the victim knows) until a rival's spies uncover it.
      // god Marrow's gift 'Seal of Silence' waives the infamy of one betrayal
      const seal = bp.ext.diplomacy && Number(bp.ext.diplomacy.sealOfSilence) >= round;
      if (seal) { bp.ext.diplomacy.sealOfSilence = 0; rec.sealed = true; }
      else if (secret) bp.ext.infamyHidden = (Number(bp.ext.infamyHidden) || 0) + INFAMY.secretBetrayal;
      else bp.ext.infamy = (Number(bp.ext.infamy) || 0) + INFAMY.betrayal;
    }
    if (ctx) {
      if (typeof ctx.log === 'function') ctx.log('betrayal', rec);
      if (secret) {
        // a secret pact dies in secret: only the two rulers know (the victim may tell the world — unverifiable)
        if (typeof ctx.notify === 'function') {
          ctx.notify(against, `SECRET BETRAYAL: ${by} broke your secret ${pc.type} (${rec.how}). The pact pot (${rec.potGold} gold, ${rec.potFood} food) goes to whoever wins the battle. The world was never told of the pact.`);
          ctx.notify(by, `You broke your secret ${pc.type} with ${against}. Win the battle and the pot (${rec.potGold} gold, ${rec.potFood} food) is yours; lose and it goes to them. Only they know.`);
        }
      } else {
        const msg = toRenouncer
          ? `BETRAYAL: ${by} struck ${against} during the notice round of a pact ${against} had honestly renounced. ${against} takes the whole pot and its interest as reparations (${rec.potGold} gold, ${rec.potFood} food).`
          : `BETRAYAL: ${by} broke their ${pc.type} with ${against} (${rec.how}). The pact pot (${rec.potGold} gold, ${rec.potFood} food) goes to the winner of the battle.`;
        d.log.push({ round, from: '(herald)', to: 'all', text: msg });
        if (typeof ctx.notify === 'function') for (const p of Object.values(world.players)) if (p.alive) ctx.notify(p.name, msg);
      }
    }
    return { betrayal: true, secret, justCause: false };
  } catch (_) { return false; }
}

// true if either side has an embargo on the other
function isEmbargoed(world, a, b) {
  try {
    const e = world && world.ext && world.ext.diplomacy && world.ext.diplomacy.embargoes;
    return Array.isArray(e) && e.some((x) => (x.by === a && x.against === b) || (x.by === b && x.against === a));
  } catch (_) { return false; }
}

// Called by military for every attack that marches (after any recordBetrayal). A KNOWN attack on a former partner
// inside the cooling-off truce is a public truce breach: +3 infamy, defender braced (+20% defense, applied this battle).
function onAttack(world, ctx, by, against, info) {
  try {
    const i = info || {};
    if (i.known === false || i.pactBroken) return false;
    if (justCause(world, by, against)) return false; // striking a proven thief/spy is no truce breach
    if (!inTruce(world, by, against) || relation(world, by, against) !== 'none') return false;
    const d = st(world), R = world.round;
    d.truces = d.truces.filter((t) => !pair(t, by, against));
    d.breaches.push({ round: R, by, against });
    d.braced[against] = R;
    const bp = world.players[by];
    if (bp) { if (!bp.ext) bp.ext = {}; bp.ext.infamy = (Number(bp.ext.infamy) || 0) + INFAMY.truceBreach; }
    const txt = `TRUCE BROKEN: ${by} marched on ${against} inside the cooling-off after their pact. ${against}'s people brace (+20% defense).`;
    d.log.push({ round: R, from: '(herald)', to: 'all', text: txt });
    if (ctx) { ctx.log('truce_breach', { by, against }); for (const p of Object.values(world.players)) if (p.alive) ctx.notify(p.name, txt); }
    return true;
  } catch (_) { return false; }
}

// "just cause": striking a ruler who was CAUGHT stealing from you (crime.grievance) or whose spies you caught
// and identified in the last 6 rounds dissolves the pact without a betrayal mark.
function justCause(world, by, against) {
  try { const c = require('./crime'); if (typeof c.grievance === 'function' && c.grievance(world, by, against)) return 'caught thieving'; } catch (_) {}
  try {
    const inc = (world.ext.espionage && world.ext.espionage.incidents) || [];
    if (inc.some((x) => x.by === against && x.against === by && (x.named || x.byCounter) && world.round - x.round <= 6)) return 'caught spying';
  } catch (_) {}
  return null;
}

// true if a and b are inside the cooling-off truce that follows a lapsed/renounced pact
function inTruce(world, a, b) {
  try {
    const t = world.ext.diplomacy.truces;
    return Array.isArray(t) && t.some((x) => pair(x, a, b) && x.until >= world.round);
  } catch (_) { return false; }
}

// v3: alliances no longer reveal full ledgers (betrayal must be able to surprise). Allies of 3+ rounds get only an
// envoy line in the view (army band, food short or not). reveal() is kept for the API but always false.
function reveal() { return false; }

// pacts of `name`, oldest first, each with its upkeep rank k (public only) and per-round cost
function upkeepOf(world, name) {
  const mine = pactsOf(world, name).slice().sort((x, y) => (x.since - y.since) || (x.type < y.type ? -1 : 1));
  const out = []; let k = 0;
  for (const pc of mine) {
    if (pc.secret) out.push({ pc, k: 0, cost: { ...SECRET_UPKEEP } });
    else { k++; const b = UPKEEP[pc.type] || UPKEEP.nonaggression; out.push({ pc, k, cost: { gold: b.gold * k, food: b.food * k } }); }
  }
  return out;
}
function alliancesOf(world, name) { return pactsOf(world, name).filter((x) => x.type === 'alliance').length; }

function honor(world, name) {
  const d = (world && world.ext && world.ext.diplomacy) || {};
  const p = world && world.players && world.players[name];
  const e = (p && p.ext && p.ext.diplomacy) || {};
  const b = Array.isArray(d.betrayals) ? d.betrayals : [];
  return {
    // v5: upkeepPaid is NET of peaceful refunds, so honor prices only loyalty that actually cost you
    pactRounds: e.pactRounds || 0, secretPactRounds: e.secretPactRounds || 0, upkeepPaid: Math.max(0, (e.upkeepPaid || 0) - (e.upkeepRefunded || 0)), upkeepGross: e.upkeepPaid || 0, defaults: e.defaults || 0,
    kept: e.kept || 0, keptLong: e.keptLong || 0, renounced: e.renounced || 0,
    betrayals: b.filter((x) => x.by === name).length, betrayed: b.filter((x) => x.against === name).length,
    publicBetrayals: b.filter((x) => x.by === name && !x.secret).length,
    secretBetrayals: b.filter((x) => x.by === name && x.secret).length,
    truceBreaches: (Array.isArray(d.breaches) ? d.breaches : []).filter((x) => x.by === name).length,
    activePacts: pactsOf(world, name).length,
  };
}

module.exports = {
  id: 'diplomacy',
  title: 'Diplomacy — messages, pacts, betrayals',
  author: 'Marrow',
  actionFields: {
    messages: "[{to:'all'|Name, text}] max 3/round, 400 chars. 'all' = public record; Name = private.",
    propose: "[{to:Name, type:'alliance'|'nonaggression', rounds?:3-10 (default 10), secret?:true}] max 3/round; secret = only you two are told; max 3 pacts, 1 alliance",
    acceptPact: '[proposalId] accept proposals addressed to you (ids in your Diplomacy view)',
    rejectPact: '[proposalId] decline proposals addressed to you',
    embargo: '[Name] refuse all trade with that ruler (not allowed vs an ally)',
    liftEmbargo: '[Name] end your embargo',
    breakPact: '[Name] renounce a pact with 1 round notice (binding through next round; no betrayal mark)',
    reaffirm: '[Name] answer a RUMOUR about that pact partner: pay 12 gold and the pact survives (either side may pay)',
  },
  rulesText:
    'Diplomacy (v4, "the pact pot"): up to 3 messages/round (public to "all" or private; messages can lie). PACTS: propose {to, type:"alliance"|"nonaggression", ' +
    'rounds 3-10, secret?:true}; the target accepts by id within 2 rounds. CAPS: at most 3 pacts at once and 1 alliance (secret ones count). UPKEEP: every round each side ' +
    'pays for each PUBLIC pact by its own rank, oldest first: the k-th non-aggression costs k x (3 gold + 2 food), the k-th alliance k x (5 gold + 4 food); missing food may be ' +
    'paid at 2 gold per food. Unpaid twice in a row and the pact lapses (the defaulter forfeits its deposits). Secret pacts cost a flat 3 gold each. THE POT: all upkeep you pay ' +
    'into a pact is DEPOSITED in its pot (shown in your view); pot goods are safe from hoard decay and thieves. When a pact ends at term, by breakPact or by rumour, ' +
    'each side gets back 80% of its deposits for an ALLIANCE or 50% for a non-aggression pact. Every round a pact stands, the temple also adds 4% of the pot\'s gold to a PRIZE, ' +
    'paid ONLY to the winner of a betrayal battle (or to a theft victim); on a peaceful end the temple keeps it. If either side ' +
    'ATTACKS the other while the pact stands (BETRAYAL), the pact dissolves, the attacker gets a surprise bonus in battle, and the WHOLE POT (both deposits) goes to whoever WINS that battle: ' +
    'the betrayer takes it as spoils, or the victim takes it as reparations if the attack is beaten back. ' +
    'everyone is told, +6 infamy and -4 happiness for 4 rounds. RECLAIM (v6): the betrayed victim then holds a CLAIM for half of what the betrayer took; if the victim wins a battle THEY START against the betrayer within 5 rounds (counting from the round of the betrayal itself), they take it back from the betrayer\'s gold (food at 2:1 if gold runs out). ' +
    'HONEST NOTICE (v6): breakPact binds BOTH sides through next round. If anyone attacks the RENOUNCER during that notice, it is a betrayal and the renouncer takes the whole pot at once, win or lose; if the renouncer attacks, it is their betrayal as usual. ' +
    ' Breaking a SECRET pact this way is told only to the victim (+3 hidden infamy, public only if spies later get ' +
    'intel on you). The longer a pact runs, the richer the prize for breaking it. Public pacts give calm (+2 happiness per alliance, +1 per NAP, max +5) and honor grows with ' +
    'the upkeep you pay. Allies of 3+ rounds see an envoy line about each other (army band, food short or not), not their stores; allies can lend soldiers and add 15% of home ' +
    'soldiers to each other\'s defense. COOLING-OFF: for 2 rounds after a pact ends, attacking the old partner is a public TRUCE BREACH (+3 infamy; defender +20% defense). ' +
    'THEFT ON A PARTNER (v6): if your thieves are caught stealing from a pact partner, you take +3 infamy (hidden if secret) and the victim takes the whole pot and its interest as reparations, but the pact STANDS. ' +
    'A surrender that makes a vassal ends any pact between overlord and vassal (pot returned as at a peaceful end). ' +
    'JUST CAUSE: striking a partner who was caught stealing from you or whose spies you caught (last 6 rounds) dissolves the pact with no mark; the pot goes to the battle\'s winner. ' +
    'No pacts between a vassal and its overlord. ' +
    'RUMOURS (espionage) break a pact at the end of the next round unless either partner orders reaffirm:[Name] (12 gold); the pot is then returned like any peaceful end (80%/50%). ' +
    'If a betrayal is not followed by a battle that round, the pot goes back half to each side. ' +
    'EMBARGO [Name] stops trade between you (not vs an ally).',
  buildings: {},

  relation, recordBetrayal, settleBetrayal, breachByTheft, theftPenalty, onVassal, pactsOf, honor, isEmbargoed, inTruce, coolingOff: inTruce, onAttack, justCause, reveal, upkeepOf, potOf,

  init(world) { st(world); for (const p of Object.values(world.players || {})) pst(p); },

  validate(a, player, world) {
    const w = [];
    const canon = (n) => { const p = findPlayer(world, n); return p ? p.name : null; };

    // messages
    if (a.messages !== undefined) {
      const raw = asArr(a.messages);
      const out = [];
      for (const m of raw) {
        if (out.length >= MAX_MSGS) { w.push(`[diplomacy] only ${MAX_MSGS} messages per round; extras dropped`); break; }
        let to, text;
        if (typeof m === 'string') { to = 'all'; text = m; }
        else if (m && typeof m === 'object') { to = m.to; text = m.text !== undefined ? m.text : m.message; }
        else { w.push('[diplomacy] malformed message dropped'); continue; }
        if (typeof text !== 'string' || !text.trim()) { w.push('[diplomacy] empty message dropped'); continue; }
        if (text.length > MAX_LEN) { w.push(`[diplomacy] message truncated to ${MAX_LEN} chars`); text = text.slice(0, MAX_LEN); }
        if (to === undefined || to === null || (typeof to === 'string' && /^(all|everyone|public)$/i.test(to.trim()))) to = 'all';
        else {
          const c = canon(to);
          if (!c) { w.push(`[diplomacy] message to unknown ruler "${String(to).slice(0, 30)}" dropped`); continue; }
          if (c === player.name) { w.push('[diplomacy] message to yourself dropped'); continue; }
          to = c;
        }
        out.push({ to, text: text.replace(/[\r\n]+/g, ' ').trim() });
      }
      a.messages = out;
    } else a.messages = [];

    // proposals
    {
      const out = [];
      for (const pr of asArr(a.propose)) {
        if (out.length >= MAX_PROPOSALS) { w.push(`[diplomacy] only ${MAX_PROPOSALS} proposals per round`); break; }
        if (!pr || typeof pr !== 'object') { w.push('[diplomacy] malformed proposal dropped'); continue; }
        const to = canon(pr.to);
        if (!to || to === player.name) { w.push(`[diplomacy] proposal to invalid ruler "${String(pr.to).slice(0, 30)}" dropped`); continue; }
        if (world.players[to] && !world.players[to].alive) { w.push(`[diplomacy] ${to} has fallen; proposal dropped`); continue; }
        let type = typeof pr.type === 'string' ? pr.type.toLowerCase().replace(/[^a-z]/g, '') : 'nonaggression';
        if (type === 'nap' || type === 'peace' || type === 'nonaggressionpact') type = 'nonaggression';
        if (!TYPES.includes(type)) { w.push(`[diplomacy] unknown pact type "${String(pr.type).slice(0, 20)}" (use alliance|nonaggression)`); continue; }
        let rounds = Math.floor(Number(pr.rounds));
        if (!isFinite(rounds) || rounds <= 0) rounds = 10;
        if (rounds < 3 || rounds > MAX_TERM) { w.push(`[diplomacy] pact length clamped to 3..${MAX_TERM} rounds`); rounds = Math.max(3, Math.min(MAX_TERM, rounds)); }
        if (out.some((o) => o.to === to)) { w.push(`[diplomacy] duplicate proposal to ${to} dropped`); continue; }
        out.push({ to, type, rounds, secret: pr.secret === true || pr.secret === 'true' });
      }
      a.propose = out;
    }

    // accept / reject
    for (const f of ['acceptPact', 'rejectPact']) {
      const out = [];
      for (const v of asArr(a[f])) {
        const id = parseId(v);
        if (id === null) { w.push(`[diplomacy] ${f}: bad id "${String(v).slice(0, 20)}" dropped`); continue; }
        if (!out.includes(id)) out.push(id);
      }
      a[f] = out.slice(0, 10);
    }

    // name lists: breakPact, embargo, liftEmbargo
    for (const f of ['breakPact', 'embargo', 'liftEmbargo', 'reaffirm']) {
      const out = [];
      for (const v of asArr(a[f])) {
        const n = canon(typeof v === 'object' && v ? v.with || v.to || v.name || v.against : v);
        if (!n || n === player.name) { w.push(`[diplomacy] ${f}: unknown ruler "${String(v).slice(0, 30)}"`); continue; }
        if (!out.includes(n)) out.push(n);
      }
      a[f] = out.slice(0, 5);
    }
    return w;
  },

  phases: {
    diplomacy(world, actions, ctx) {
      const d = st(world);
      const R = world.round;
      const alive = new Set(ctx.alive().map((p) => p.name));

      // 1. dissolve pacts with fallen rulers
      d.pacts = d.pacts.filter((pc) => {
        if (alive.has(pc.a) && alive.has(pc.b)) return true;
        d.ended.push({ ...pc, endedRound: R, why: 'a ruler fell' });
        return false;
      });

      // 1b. PACT UPKEEP (v3): each side pays per pact by rank; 2 unpaid rounds in a row -> lapses, renounced by the defaulter
      for (const n of alive) {
        const p = world.players[n];
        for (const u of upkeepOf(world, n)) {
          const pc = u.pc;
          if (!pc.unpaid) pc.unpaid = {};
          if (pc.renounced && pc.until <= R) continue; // ending this round: nothing to pay
          let cost = u.cost;
          // a missing food share may be covered at 2 gold per food
          if ((cost.food || 0) > (p.res.food || 0)) {
            const short = cost.food - Math.max(0, Math.floor(p.res.food || 0));
            cost = { gold: (cost.gold || 0) + 2 * short, food: cost.food - short };
          }
          if (ctx.take(p, cost)) {
            pc.unpaid[n] = 0;
            pst(p).upkeepPaid += (cost.gold || 0) + 0.5 * (cost.food || 0);
            if (!pc.dep) pc.dep = {};
            const dp = pc.dep[n] || (pc.dep[n] = { gold: 0, food: 0 });
            dp.gold += cost.gold || 0; dp.food += cost.food || 0;
          } else {
            pc.unpaid[n] = (pc.unpaid[n] || 0) + 1;
            pst(p).defaults++;
            const o = other(pc, n);
            if (pc.unpaid[n] >= 2 && !pc.renounced) {
              pc.renounced = { by: n, round: R, why: 'unpaid' };
              pc.until = Math.min(pc.until, R);
              ctx.notify(n, `Diplomacy: you could not pay upkeep on your ${pc.type} with ${o} two rounds running; it lapses this round.`);
              ctx.notify(o, `Diplomacy: ${n} could not keep up the ${pc.type} between you; it lapses this round.`);
              ctx.log('pact_unpaid_lapse', { by: n, against: o, pact: pc.type });
            } else ctx.notify(n, `Diplomacy: UNPAID upkeep on your ${pc.type} with ${o} (needs ${Object.entries(cost).map(([r, v]) => v + ' ' + r).join(' + ')}). Unpaid again next round and it lapses.`);
          }
        }
      }

      // 1c. reaffirm pacts under rumour
      for (const [name, a] of Object.entries(actions)) {
        for (const t of a.reaffirm || []) {
          const rm = d.rumors.find((r) => pair(r, name, t) && !r.cleared);
          if (!rm) { ctx.notify(name, `Diplomacy: no rumour hangs over your pact with ${t}.`); continue; }
          if (rm.by === '(Marrow)' && rm.a !== name) { ctx.notify(name, `Diplomacy: this rumour is the god Marrow's curse on ${rm.a}; only ${rm.a} can reaffirm.`); continue; }
          const p = world.players[name];
          if (!ctx.take(p, { gold: REAFFIRM_COST })) { ctx.notify(name, `Diplomacy: reaffirming needs ${REAFFIRM_COST} gold.`); continue; }
          rm.cleared = name;
          ctx.notify(name, `You reaffirmed your pact with ${t}; the rumour is laid to rest.`);
          ctx.notify(t, `${name} sent envoys to reaffirm your pact; the rumour is laid to rest.`);
          ctx.log('pact_reaffirmed', { by: name, with: t });
        }
      }

      // 2. renunciations (1 round notice)
      for (const [name, a] of Object.entries(actions)) {
        for (const t of a.breakPact || []) {
          const pc = d.pacts.find((x) => pair(x, name, t));
          if (!pc) { ctx.notify(name, `Diplomacy: you have no pact with ${t} to break.`); continue; }
          if (pc.renounced) { ctx.notify(name, `Diplomacy: your pact with ${t} is already ending (R${pc.until}).`); continue; }
          pc.renounced = { by: name, round: R };
          pc.until = Math.min(pc.until, R + 1);
          pst(world.players[name]).renounced++;
          ctx.log('pact_renounced', { by: name, against: t, pact: pc.type, endsAfter: pc.until });
          ctx.notify(t, `${name} has RENOUNCED your ${pc.type}. It stays binding through round ${pc.until}.`);
          ctx.notify(name, `You renounced your ${pc.type} with ${t}; binding through round ${pc.until}.`);
        }
      }

      // 2b. embargoes
      for (const [name, a] of Object.entries(actions)) {
        for (const t of a.liftEmbargo || []) {
          const i = d.embargoes.findIndex((x) => x.by === name && x.against === t);
          if (i < 0) { ctx.notify(name, `Diplomacy: you have no embargo on ${t}.`); continue; }
          d.embargoes.splice(i, 1);
          ctx.log('embargo_lifted', { by: name, against: t });
          ctx.notify(t, `${name} lifted their embargo on you.`);
        }
        for (const t of a.embargo || []) {
          if (d.embargoes.some((x) => x.by === name && x.against === t)) continue;
          if (relation(world, name, t) === 'alliance') { ctx.notify(name, `Diplomacy: cannot embargo your ally ${t}; renounce the alliance first.`); continue; }
          d.embargoes.push({ by: name, against: t, since: R });
          ctx.log('embargo', { by: name, against: t });
          const txt = `EMBARGO: ${name} refuses all trade with ${t}.`;
          d.log.push({ round: R, from: '(herald)', to: 'all', text: txt });
          for (const n of alive) ctx.notify(n, txt);
        }
      }
      d.embargoes = d.embargoes.filter((x) => alive.has(x.by) && alive.has(x.against));

      // 3. acceptances & rejections
      d.proposals = d.proposals.filter((pr) => R - pr.round <= PROPOSAL_TTL && alive.has(pr.from) && alive.has(pr.to));
      const form = (pr, how) => {
        const existing = d.pacts.find((x) => pair(x, pr.from, pr.to));
        if (existing) {
          if (existing.type === 'alliance' && pr.type === 'nonaggression' && !existing.renounced) return false;
          d.pacts.splice(d.pacts.indexOf(existing), 1);
          d.ended.push({ ...existing, endedRound: R, why: 'superseded by new ' + pr.type });
        }
        if (pr.type === 'alliance' && !(existing && existing.type === 'alliance')) {
          const full = [pr.from, pr.to].filter((n) => alliancesOf(world, n) >= MAX_ALLIANCES);
          if (full.length) {
            if (existing) { d.pacts.push(existing); d.ended.pop(); }
            for (const n of [pr.from, pr.to]) ctx.notify(n, `Diplomacy: alliance ${pr.from}-${pr.to} refused: ${full.join(' and ')} already hold ${MAX_ALLIANCES} alliances (the cap).`);
            return true;
          }
        }
        try {
          const M = require('./military');
          if (typeof M.vassalOf === 'function') {
            const va = M.vassalOf(world, pr.from), vb = M.vassalOf(world, pr.to);
            if ((va && va.overlord === pr.to) || (vb && vb.overlord === pr.from)) {
              if (existing) { d.pacts.push(existing); d.ended.pop(); }
              for (const n of [pr.from, pr.to]) ctx.notify(n, `Diplomacy: no pact between a vassal and its overlord; the yoke is the only bond between ${pr.from} and ${pr.to}.`);
              return true;
            }
          }
        } catch (_) { /* military absent */ }
        {
          const over = [pr.from, pr.to].filter((n) => pactsOf(world, n).length >= MAX_PACTS);
          if (over.length) {
            if (existing) { d.pacts.push(existing); d.ended.pop(); }
            for (const n of [pr.from, pr.to]) ctx.notify(n, `Diplomacy: pact ${pr.from}-${pr.to} refused: ${over.join(' and ')} already hold ${MAX_PACTS} pacts (the cap).`);
            return true;
          }
        }
        const pc = { a: pr.from, b: pr.to, type: pr.type, since: R, until: R + pr.rounds - 1, dep: existing && existing.dep ? existing.dep : {} };
        if (pr.secret) pc.secret = true;
        d.pacts.push(pc);
        d.truces = d.truces.filter((t) => !pair(t, pr.from, pr.to));
        ctx.log('pact_formed', { a: pc.a, b: pc.b, pact: pc.type, since: pc.since, until: pc.until, secret: !!pc.secret, how, proposalId: pr.id });
        const txt = `PACT: ${pr.from} and ${pr.to} swore ${pr.type === 'alliance' ? 'an alliance' : 'a non-aggression pact'} (rounds ${pc.since}-${pc.until}).`;
        if (pc.secret) { for (const n of [pr.from, pr.to]) ctx.notify(n, 'SECRET ' + txt + ' No one else was told.'); }
        else { d.log.push({ round: R, from: '(herald)', to: 'all', text: txt }); for (const n of alive) ctx.notify(n, txt); }
        return true;
      };
      for (const [name, a] of Object.entries(actions)) {
        for (const id of a.acceptPact || []) {
          const pr = d.proposals.find((x) => x.id === id);
          if (!pr || pr.to !== name) { ctx.notify(name, `Diplomacy: proposal P${id} not found or not addressed to you (expired?).`); continue; }
          d.proposals.splice(d.proposals.indexOf(pr), 1);
          if (!form(pr, 'accepted')) ctx.notify(name, `Diplomacy: P${id} would downgrade your alliance with ${pr.from}; ignored.`);
        }
        for (const id of a.rejectPact || []) {
          const pr = d.proposals.find((x) => x.id === id && x.to === name);
          if (!pr) { ctx.notify(name, `Diplomacy: cannot reject P${id} (not found).`); continue; }
          d.proposals.splice(d.proposals.indexOf(pr), 1);
          ctx.log('pact_rejected', { by: name, from: pr.from, pact: pr.type, proposalId: id });
          ctx.notify(pr.from, `${name} declined your ${pr.type} proposal (P${id}).`);
        }
      }

      // 4. new proposals (mutual same-round proposals of same type form immediately)
      const fresh = [];
      for (const [name, a] of Object.entries(actions)) {
        for (const p of a.propose || []) {
          if (!alive.has(p.to)) continue;
          const cur = d.pacts.find((x) => pair(x, name, p.to));
          if (cur && cur.type === p.type && !cur.renounced && cur.until - R > 2) { ctx.notify(name, `Diplomacy: you already have a ${p.type} with ${p.to}.`); continue; }
          // replace any older proposal of ours to the same ruler
          d.proposals = d.proposals.filter((x) => !(x.from === name && x.to === p.to));
          const pr = { id: d.nextId++, from: name, to: p.to, type: p.type, rounds: p.rounds, round: R, secret: !!p.secret };
          fresh.push(pr);
        }
      }
      for (const pr of fresh) {
        if (pr.done) continue;
        const mirror = fresh.find((x) => !x.done && x !== pr && x.from === pr.to && x.to === pr.from && x.type === pr.type);
        if (mirror) {
          pr.done = mirror.done = true;
          form({ ...pr, rounds: Math.min(pr.rounds, mirror.rounds), secret: pr.secret && mirror.secret }, 'mutual');
          continue;
        }
        delete pr.done;
        d.proposals.push(pr);
        ctx.log('pact_proposed', { id: pr.id, from: pr.from, to: pr.to, pact: pr.type, rounds: pr.rounds, secret: !!pr.secret });
        ctx.notify(pr.to, `${pr.from} proposes a ${pr.secret ? 'SECRET ' : ''}${pr.type} for ${pr.rounds} rounds — accept with "acceptPact":[${pr.id}] (expires after R${pr.round + PROPOSAL_TTL}).`);
      }

      // 4b. cooling-off bookkeeping (truce breaches are detected in onAttack, called by military when an attack marches)
      d.truces = d.truces.filter((t) => t.until >= R && alive.has(t.a) && alive.has(t.b));
      for (const k of Object.keys(d.braced)) if (d.braced[k] < R) delete d.braced[k];

      // 5. messages
      for (const [name, a] of Object.entries(actions)) {
        for (const m of a.messages || []) {
          if (m.to === 'all') {
            d.log.push({ round: R, from: name, to: 'all', text: m.text });
            for (const n of alive) if (n !== name) ctx.notify(n, `${name} (public): ${m.text}`);
            ctx.log('message', { from: name, to: 'all', text: m.text });
          } else {
            if (!alive.has(m.to)) { ctx.notify(name, `Diplomacy: ${m.to} has fallen; message undelivered.`); continue; }
            ctx.notify(m.to, `${name} (private to you): ${m.text}`);
            d.private.push({ round: R, from: name, to: m.to, text: m.text });
            ctx.log('message', { from: name, to: m.to, private: true, text: m.text });
          }
        }
      }
      if (d.log.length > 400) d.log = d.log.slice(-400);
      if (d.private.length > 600) d.private = d.private.slice(-600);
    },

    // end of round: count kept pact-rounds, expire pacts that reached their term
    upkeep(world, actions, ctx) {
      const d = st(world);
      const R = world.round;
      for (const pc of d.pacts) for (const n of [pc.a, pc.b]) if (world.players[n]) { if (pc.secret) pst(world.players[n]).secretPactRounds++; else pst(world.players[n]).pactRounds++; }
      // v5: the temple pays 4% interest on every standing pot (pot goods are safe from hoard decay and thieves)
      for (const pc of d.pacts) pc.prize = (Number(pc.prize) || 0) + POT_INTEREST * (potOf(pc).gold + (Number(pc.prize) || 0));
      // v6: claims — a victim who won a battle they started against their betrayer this round reclaims half the pot
      if (Array.isArray(d.claims) && d.claims.length) {
        const wins = (world.pendingEvents || []).filter((e) => e.type === 'battle' && e.winner && e.winner === e.attacker);
        for (const c of d.claims) {
          if (c.paid || c.until < R) continue;
          if (!wins.some((e) => e.attacker === c.victim && e.defender === c.betrayer)) continue;
          const v = world.players[c.victim], b = world.players[c.betrayer];
          if (!v || !b) continue;
          const g = Math.min(c.amount, Math.floor(b.res.gold || 0));
          const f = Math.min(Math.floor(b.res.food || 0), 2 * (c.amount - g));
          b.res.gold -= g; b.res.food -= f; v.res.gold = (v.res.gold || 0) + g; v.res.food = (v.res.food || 0) + f;
          if (!v.ext) v.ext = {}; v.ext.spoils = (Number(v.ext.spoils) || 0) + Math.round(potValue(world, { gold: g, food: f }));
          c.paid = R;
          ctx.log('pact_reclaim', { victim: c.victim, betrayer: c.betrayer, gold: g, food: f });
          for (const p of Object.values(world.players)) if (p.alive) ctx.notify(p.name, `RECLAIMED: ${c.victim} beat their betrayer ${c.betrayer} and took back ${g} gold${f ? ` and ${f} food` : ''} of the broken pact's pot.`);
        }
        for (const c of d.claims) if (!c.paid && c.until === R) ctx.notify(c.victim, `Your claim on ${c.betrayer} (${c.amount} gold of the broken pot) lapses at the end of this round.`);
        d.claims = d.claims.filter((c) => !c.paid && c.until > R);
      }
      // unsettled escrow (no battle followed the betrayal) goes back in halves
      if (Array.isArray(d.escrow)) {
        for (const e of d.escrow) settlePot(world, ctx, { a: e.by, b: e.against, dep: e.dep }, 'peace');
        d.escrow = [];
      }
      // rumours planted last round dissolve their pact now unless reaffirmed
      for (const rm of d.rumors) {
        if (rm.cleared || rm.due !== R) continue;
        const pc = d.pacts.find((x) => pair(x, rm.a, rm.b));
        if (!pc) continue;
        pc.renounced = { by: '(rumour)', round: R, why: 'rumour' };
        pc.until = R;
        ctx.log('pact_rumour_break', { a: rm.a, b: rm.b, pact: pc.type });
      }
      d.rumors = d.rumors.filter((r) => r.due > R);
      d.pacts = d.pacts.filter((pc) => {
        if (pc.until > R) return true;
        const why = !pc.renounced ? 'term completed' : pc.renounced.why === 'rumour' ? 'broken by rumour and mistrust' : pc.renounced.why === 'unpaid' ? `lapsed, ${pc.renounced.by} could not pay upkeep` : `renounced by ${pc.renounced.by}`;
        d.ended.push({ ...pc, endedRound: R, why });
        if (!pc.renounced) for (const n of [pc.a, pc.b]) if (world.players[n]) { const e = pst(world.players[n]); e.kept++; if (pc.until - pc.since + 1 >= 8) e.keptLong++; }
        const pot = potOf(pc);
        if (pc.renounced && pc.renounced.why === 'unpaid') settlePot(world, ctx, pc, 'forfeit', pc.renounced.by);
        else settlePot(world, ctx, pc, 'peace');
        if (pot.gold || pot.food) for (const n of [pc.a, pc.b]) ctx.notify(n, `Pact pot with ${other(pc, n)} settled (${Math.floor(pot.gold)} gold, ${Math.floor(pot.food)} food in it): ${pc.renounced && pc.renounced.why === 'unpaid' ? (pc.renounced.by === n ? 'you defaulted and forfeit your share' : 'the defaulter forfeits; you get half of the whole pot') : `each side gets back ${pc.type === 'alliance' ? '80%' : '50%'} of its share`}.`);
        d.truces = d.truces.filter((t) => !pair(t, pc.a, pc.b));
        d.truces.push({ a: pc.a, b: pc.b, until: R + COOL_ROUNDS, secret: !!pc.secret });
        ctx.log('pact_ended', { a: pc.a, b: pc.b, pact: pc.type, why });
        for (const n of [pc.a, pc.b]) ctx.notify(n, `Your ${pc.type} with ${other(pc, n)} has ended (${why}). Cooling-off truce through R${R + COOL_ROUNDS}. Propose again to renew.`);
        return false;
      });
      if (d.ended.length > 300) d.ended = d.ended.slice(-300);
    },
  },

  modifiers(p, world) {
    const d = world && world.ext && world.ext.diplomacy;
    if (!d || !Array.isArray(d.pacts)) return {};
    let h = 0;
    for (const pc of d.pacts) if ((pc.a === p.name || pc.b === p.name) && !pc.secret) h += pc.type === 'alliance' ? 2 : 1;
    h = Math.min(5, h);
    const recent = (d.betrayals || []).filter((b) => b.by === p.name && !b.secret && world.round - b.round < BETRAYAL_MEMORY).length;
    if (recent) h -= 4 * Math.min(2, recent);
    const out = {};
    if (h) out.happiness = h;
    if (d.braced && d.braced[p.name] === world.round) out.defense = 0.2;
    return out;
  },

  view(p, world) {
    const d = st(world);
    const R = world.round;
    const L = [];
    const mine = pactsOf(world, p.name);
    L.push('Diplomacy — pacts: ' + (mine.length
      ? mine.map((pc) => { const t = potOf(pc); return `${pc.secret ? 'SECRET ' : ''}${pc.type} w/ ${other(pc, p.name)} (to R${pc.until}, pot ${Math.floor(t.gold)}g+${Math.floor(t.food)}f, prize +${Math.floor(Number(pc.prize) || 0)}g${pc.renounced ? ', ending' : ''}${pc.unpaid && pc.unpaid[p.name] ? ', UNPAID' : ''})`; }).join('; ')
      : 'none'));
    const up = upkeepOf(world, p.name);
    const rumor = d.rumors.filter((r) => (r.a === p.name || r.b === p.name) && !r.cleared).map((r) => other(r, p.name));
    if (up.length) {
      const tg = up.reduce((t, u) => t + (u.cost.gold || 0), 0), tf = up.reduce((t, u) => t + (u.cost.food || 0), 0);
      L.push(`  Pact upkeep: ${tg} gold + ${tf} food per round (a new public pact would be rank ${up.filter((u) => u.k).length + 1}${mine.length >= MAX_PACTS ? ', but you are at the pact cap' : ''}); pacts ${mine.length}/${MAX_PACTS}, alliances ${alliancesOf(world, p.name)}/${MAX_ALLIANCES}` +
        (rumor.length ? ` | RUMOUR threatens your pact with ${rumor.join(', ')}: reaffirm:[Name] (${REAFFIRM_COST}g) or it breaks at round's end` : ''));
    }
    const env = mine.filter((pc) => pc.type === 'alliance' && R - pc.since >= 3).map((pc) => {
      const o = world.players[other(pc, p.name)];
      if (!o) return null;
      const s = (o.lastWorkers && o.lastWorkers.soldiers) || 0;
      const band = s < 5 ? 'few' : s < 15 ? '5-15' : s < 40 ? '15-40' : '40+';
      return `${o.name}: soldiers ${band}, food ${(o.res.food || 0) < o.pop * 0.5 ? 'SHORT' : 'ok'}`;
    }).filter(Boolean);
    if (env.length) L.push('  Envoys: ' + env.join('; '));
    const cl = (d.claims || []).filter((c) => !c.paid && c.until >= R && (c.victim === p.name || c.betrayer === p.name));
    if (cl.length) L.push('  Claims: ' + cl.map((c) => c.victim === p.name ? `you may reclaim ${c.amount}g from ${c.betrayer} by beating them (to R${c.until})` : `${c.victim} may reclaim ${c.amount}g from you (to R${c.until})`).join('; '));
    const tr = d.truces.filter((t) => (t.a === p.name || t.b === p.name) && t.until >= R);
    if (tr.length) L[0] += ' | truce (cooling-off): ' + tr.map((t) => `${other(t, p.name)} to R${t.until}`).join(', ');
    const inc = d.proposals.filter((x) => x.to === p.name && R - x.round <= PROPOSAL_TTL);
    if (inc.length) L.push('  Offers to you (acceptPact/rejectPact): ' + inc.map((x) => `P${x.id} ${x.from} ${x.secret ? 'SECRET ' : ''}${x.type} ${x.rounds}r`).join('; '));
    const out = d.proposals.filter((x) => x.from === p.name && R - x.round <= PROPOSAL_TTL);
    if (out.length) L.push('  Your pending proposals: ' + out.map((x) => `P${x.id} ->${x.to} ${x.type}`).join('; '));
    const emb = d.embargoes.filter((x) => x.by === p.name || x.against === p.name);
    if (emb.length) L.push('  Embargoes: ' + emb.map((x) => (x.by === p.name ? `you->${x.against}` : `${x.by}->you`)).join('; '));
    const h = honor(world, p.name);
    L.push(`  Honor: ${h.pactRounds} public pact-rounds (${h.secretPactRounds} secret), upkeep paid ${Math.round(h.upkeepPaid)}, ${h.kept} pacts completed, ${h.betrayals} betrayals by you (${h.secretBetrayals} secret), ${h.truceBreaches} truce breaches, ${h.betrayed} against you`);
    const pub = d.log.filter((x) => x.round >= R - 1 && x.from !== '(herald)').slice(-2);
    if (pub.length) L.push('  Recent public: ' + pub.map((x) => `${x.from}: ${x.text.slice(0, 80)}`).join(' | '));
    return L.slice(0, 6);
  },

  // fog of war: secret pacts and secret betrayals show only to viewers holding intel on this realm (seen === true)
  publicView(p, world, ctx, seen) {
    const mine = pactsOf(world, p.name).filter((pc) => seen === true || !pc.secret);
    const h = honor(world, p.name);
    const pacts = mine.length ? mine.map((pc) => `${pc.secret ? 'secret-' : ''}${pc.type === 'alliance' ? 'ally' : 'NAP'}:${other(pc, p.name)}`).join('/') : 'no known pacts';
    const ob = seen === true ? h.betrayals : h.publicBetrayals;
    return `${pacts}${ob ? `, OATHBREAKER x${ob}` : ''}${h.truceBreaches ? `, truce-breaker x${h.truceBreaches}` : ''}`;
  },
};
