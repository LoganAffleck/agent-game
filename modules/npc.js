// modules/npc.js — v3 "The Lean Years": warbands, lairs, mercenaries, peasant revolts, paid harassment
// v3 (Brannoch): mercs join hunts, lair land goes to the top hunter, famine breeds revolts & bands, multi-round harassment.
// Signed-off-by: Brannoch
// "The wilds do not sign pacts." — Brannoch
//
// State: world.ext.npc = { threats:[{id,kind,name,strength,age,target?,strikeRound?,lairOf?,hoard?,employer?,wage?,...}],
//                          nextId, struck:{name:round}, log:[] }
//        p.ext.npc = { kills, wins (warbands beaten; lairs counted in lairsCleared), bounties, lairsCleared, tributeUntil, losses, bribes, bribesExposed }
// kinds: 'warband' (grows, picks a target, announced a round ahead, strikes), 'lair' (static, breeds warbands,
//        holds a hoard; clearing it returns a tile to the wilds), 'mercs' (companies for hire).
// Order fields:
//   hunt:    { threat:"W3", soldiers:n }           — attack a warband or lair; rulers hunting the same threat pool strength
//   hire:    { company:"M2", bid:gold }             — bid a per-round wage; highest bid wins; outbid by 25%+ and they switch
//   dismiss: true                                   — release your company
//   parley:  { threat:"W3", gold:n, target?:"Name" } — tribute (spared 3 rounds) or redirect the warband at a rival (35% exposed)
// Export spawn(world, ctx, spec) for other modules.
'use strict';

function mil() { try { return require('./military'); } catch (e) { return null; } }

const ID = 'npc';
const WB_NAMES = ['Red Hand', 'Ash Riders', 'Wolfcoats', 'Black Banner', 'Salt Reavers', 'Bone Clan', 'Crows of Vael', 'Iron Teeth', 'Dune Wolves', 'Hollow Kings'];
const LAIR_NAMES = ['Troll Den', 'Wyrm Hole', 'Spider Deeps', 'Ogre Keep', 'Barrow of Kings', 'Basilisk Fen', 'Harpy Crag'];
const MERC_NAMES = ['Gilded Lances', 'Free Company of Orm', 'Grey Cloaks', 'Sellswords of Tarn', 'Brass Spears', 'Lantern Guard'];
const MAX_THREATS = 9;
const TRIBUTE_ROUNDS = 3;
const BRIBE_EXPOSE = 0.25, BRIBE_INFAMY = 3;
const SWITCH_FACTOR = 1.25;
const REVOLT_CHANCE = 0.35;

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const int = (v) => { const n = Math.floor(Number(v)); return isFinite(n) ? n : 0; };
const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
const r1 = (x) => Math.round(x * 10) / 10;

function st(world) {
  if (!world.ext) world.ext = {};
  if (!world.ext[ID] || typeof world.ext[ID] !== 'object') world.ext[ID] = {};
  const s = world.ext[ID];
  if (!Array.isArray(s.threats)) s.threats = [];
  if (!s.nextId) s.nextId = 1;
  if (!s.struck || typeof s.struck !== 'object') s.struck = {};
  if (!Array.isArray(s.log)) s.log = [];
  return s;
}
function pst(p) {
  if (!p.ext) p.ext = {};
  if (!p.ext[ID] || typeof p.ext[ID] !== 'object') p.ext[ID] = {};
  const e = p.ext[ID];
  for (const k of ['revolts', 'lastRevolt', 'lastStarved', 'hungry', 'kills', 'wins', 'bounties', 'lairsCleared', 'tributeUntil', 'losses', 'bribes', 'bribesExposed', 'lootLost', 'lootWon']) if (typeof e[k] !== 'number') e[k] = 0;
  return e;
}
function findPlayerName(world, raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const want = raw.trim().toLowerCase();
  return Object.keys(world.players || {}).find((n) => n.toLowerCase() === want) || null;
}
function findThreat(world, raw) {
  if (raw === undefined || raw === null) return null;
  const s = st(world);
  const k = String(typeof raw === 'object' ? raw.id : raw).trim().toLowerCase();
  if (!k) return null;
  return s.threats.find((t) => t.id.toLowerCase() === k || t.name.toLowerCase() === k || String(t.id.slice(1)) === k) || null;
}
function band(x) { if (x < 10) return '~<10'; const b = x < 50 ? 10 : 25; const lo = Math.floor(x / b) * b; return `~${lo}-${lo + b}`; }
function rollName(ctx, list, s) {
  const used = new Set(s.threats.map((t) => t.name));
  const free = list.filter((n) => !used.has(n));
  return free.length ? free[Math.floor(ctx.rng() * free.length)] : list[Math.floor(ctx.rng() * list.length)] + ' ' + (s.nextId);
}
function luck(ctx, spread) { return 1 + spread * (typeof ctx.noise === 'function' ? ctx.noise() : ctx.rng() * 2 - 1); }

// ---------------- public API ----------------
function spawn(world, ctx, spec = {}) {
  try {
    const s = st(world);
    const kind = ['warband', 'lair', 'mercs'].includes(spec.kind) ? spec.kind : 'warband'; // 'bandits', 'monster', 'beast', junk -> warband
    if (kind !== 'mercs' && s.threats.filter((t) => t.kind !== 'mercs').length >= MAX_THREATS + (spec.force ? 3 : 0)) return null;
    const prefix = { warband: 'W', lair: 'L', mercs: 'M' }[kind];
    const id = prefix + s.nextId++;
    const round = world.round || 1;
    let t;
    if (kind === 'warband') {
      const strength = clamp(num(spec.strength) || (5 + ctx.rng() * 5 + round * 0.25), 3, 200);
      t = { id, kind, name: typeof spec.name === 'string' && spec.name ? spec.name.slice(0, 40) : rollName(ctx, WB_NAMES, s), strength: r1(strength), age: 0, born: round, cooldown: 1 };
      const near = findPlayerName(world, spec.near) || findPlayerName(world, spec.target);
      if (near && t.strength >= 6) {
        t.target = near; t.strikeRound = round + 1;
        if (ctx && typeof ctx.notify === 'function') {
          ctx.notify(near, `WARNING: the ${t.name} (${id}, ${band(t.strength)}) march on YOUR realm — they strike next round. Arm, hire, hunt them, pay tribute, or beg your allies.`);
          for (const o of Object.values(world.players)) if (o.alive && o.name !== near) ctx.notify(o.name, `Scouts: the ${t.name} (${id}) march toward ${near}.`);
        }
      }
      if (spec.lairOf) t.lairOf = spec.lairOf;
    } else if (kind === 'lair') {
      const strength = clamp(num(spec.strength) || (22 + ctx.rng() * 22 + round * 0.3), 10, 250);
      t = { id, kind, name: typeof spec.name === 'string' && spec.name ? spec.name.slice(0, 40) : rollName(ctx, LAIR_NAMES, s), strength: r1(strength), age: 0, born: round,
        breedIn: 4 + Math.floor(ctx.rng() * 3),
        hoard: { gold: 30 + Math.floor(ctx.rng() * 50), ore: Math.floor(ctx.rng() * 40), food: Math.floor(ctx.rng() * 60), stone: Math.floor(ctx.rng() * 30) },
        terrain: ctx.TERRAIN[Math.floor(ctx.rng() * ctx.TERRAIN.length)] };
    } else {
      const strength = clamp(num(spec.strength) || (10 + ctx.rng() * 18), 4, 120);
      t = { id, kind, name: typeof spec.name === 'string' && spec.name ? spec.name.slice(0, 40) : rollName(ctx, MERC_NAMES, s), strength: r1(strength), age: 0, born: round,
        wage: Math.max(4, Math.ceil(strength * 0.6)), employer: null, idle: 0 };
    }
    s.threats.push(t);
    if (ctx && ctx.log) ctx.log('npc_spawn', { id, kind, name: t.name, strength: t.strength, by: spec.by || 'npc' });
    return t;
  } catch (e) { return null; }
}
function mercStrength(world, name, where) {
  const s = world && world.ext && world.ext[ID];
  if (!s || !Array.isArray(s.threats)) return 0;
  let tot = 0;
  for (const t of s.threats) {
    if (t.kind !== 'mercs' || t.employer !== name) continue;
    if (where === 'home' && t.awayRound === world.round) continue;
    tot += num(t.strength);
  }
  return tot;
}
function setMercsAway(world, name, round) {
  for (const t of st(world).threats) if (t.kind === 'mercs' && t.employer === name) t.awayRound = round;
}
function mercLoss(world, name, frac, ctx) {
  frac = clamp(num(frac), 0, 1);
  if (!frac) return;
  for (const t of st(world).threats) {
    if (t.kind !== 'mercs' || t.employer !== name) continue;
    t.strength = r1(t.strength * (1 - frac));
  }
  cleanup(world, ctx);
}
function cleanup(world, ctx) {
  const s = st(world);
  const before = s.threats.length;
  s.threats = s.threats.filter((t) => {
    if (t.strength >= 2.5) return true;
    if (t.kind === 'mercs' && t.employer && ctx) ctx.notify(t.employer, `The ${t.name} have been bled white and disband.`);
    return false;
  });
  return before - s.threats.length;
}
function threatsOf(world) { return st(world).threats.slice(); }
// famine signal from weather (Ilse v3), 0..3; tolerant of several shapes
function famineLevel(world, p) {
  try {
    const w = world.ext && world.ext.weather;
    // Ilse v3: world.ext.weather.famine.level is 0..1 -> scaled to 0..3
    const g = w && w.famine ? num(typeof w.famine === 'object' ? w.famine.level : w.famine) : 0;
    return Math.max(0, Math.min(3, Math.round(g * 3)));
  } catch (e) { return 0; }
}

// Defense of a realm vs barbarians, using military's formula when present
function defenseVsNpc(world, ctx, p, actions) {
  const M = mil();
  if (M && typeof M.defenseOf === 'function') {
    try { const D = M.defenseOf(world, ctx, p, { actions, vsNpc: true }); return { power: D.base * D.mult, D }; } catch (e) { /* fall through */ }
  }
  const s = int((actions[p.name] || {}).workers && actions[p.name].workers.soldiers);
  const walls = (p.buildings && p.buildings.wall) || 0;
  const power = (s + mercStrength(world, p.name, 'home') * 1.2 + Math.floor(p.pop * 0.08) * 0.5) * (1 + 0.15 * walls);
  return { power, D: { dHome: s, militia: Math.floor(p.pop * 0.08), mercs: mercStrength(world, p.name, 'home') } };
}
function stockValue(p) { const r = p.res || {}; return num(r.food) * 0.3 + num(r.wood) * 0.4 + num(r.stone) * 0.5 + num(r.ore) * 0.7 + num(r.gold) * 1.2; }

function pickTarget(world, ctx, t, actions) {
  const cands = ctx.alive().filter((p) => pst(p).tributeUntil < world.round);
  if (!cands.length) return null;
  let best = null, bestScore = -1;
  for (const p of cands) {
    const est = defenseVsNpc(world, ctx, p, actions || {}).power;
    const sk = p.ext && p.ext.weather && p.ext.weather.stricken;
    const stricken = (sk === world.round || sk === world.round - 1 ? 1.5 : 1) * (pst(p).hungry >= world.round - 1 ? 1.3 : 1); // storm-battered or starving realms draw bands
    const sc = (stockValue(p) + 20) / (est + 5) * stricken * (0.7 + 0.6 * ctx.rng());
    if (sc > bestScore) { bestScore = sc; best = p; }
  }
  return best;
}

module.exports = {
  id: ID,
  title: 'NPC threats — warbands, lairs & mercenaries',
  author: 'Brannoch',
  actionFields: {
    hunt: '{ threat:"W3"|"L1", soldiers:n, mercs?:true } — march on a warband or lair; all rulers hunting the same threat this round fight together and split loot & bounty by strength. mercs:true adds your hired company (x1.2), even one you hire this same round. Armed soldiers use 1 ore each. A cleared lair\'s land goes to the strongest hunter',
    hire: '{ company:"M2", bid:gold } — bid a per-round wage (>= asking wage); highest bid wins; a rival bidding 25%+ above your wage steals them',
    dismiss: 'true — release your mercenary company',
    parley: '{ threat:"W3", gold:n, target?:"Name", rounds?:1-3 } — no target: tribute (>= 1.5 gold per strength), the band spares you 3 rounds. With target: HARASSMENT, the band strikes that rival every round for 1-3 rounds (2 gold per strength per round, +20% strength, you get 30% of what it plunders; 25% chance you are exposed: +3 infamy; a hired band can be out-bid at 1.5x)',
  },
  rulesText:
    'MONSTERS, MERCENARIES & HUNGER. Your view lists every threat with an id (W = warband, L = lair, M = mercenary company) and a strength band. ' +
    'WARBANDS spawn in the wilds (more often while any realm starves) and grow ~6%+1 per round (cap 25 + round). A ripe band picks the realm whose stores are richest relative to its defense (starving or storm-hit realms look juicier) and is ANNOUNCED one round before it strikes. ' +
    'STRIKE: band strength x luck(0.5-1.5) vs your defense (home soldiers, mercs, walls, militia, 15% of allies\' home soldiers, npcDefense techs such as tactics). Hold: the band is broken (or flees) and you earn a gold bounty (0.8-1.5 per strength) and glory. Fail: it loots 4-12% of your stores (max ~2.5 gold-value per point of strength), kills up to 5% of your people, may burn a building, grows, and comes back later. ' +
    'HUNT:{threat, soldiers, mercs?} attacks first: your power = soldiers x1.3 if armed x barracks x (1 + attack + npcDefense techs) (+ mercs x1.2) vs strength (lairs x1.15) with luck on both sides. Win: bounty 2 gold per strength (2.5 for lairs) plus a lair\'s hoard, split by strength; you lose ~0-35% of hunters. Lose: you lose up to 55%. ' +
    'LAIRS (strength 20-45+, +1/round) breed a new warband every 8-11 rounds. Clearing one gives its LAND TILE to the hunter who brought the most strength. ' +
    'MERCENARIES: hire:{company, bid}; the top bid wins and your wage = your bid, paid every round from gold. Mercs defend at home (x1.2 each), march with attack.mercs:true or hunt.mercs:true (one of the two per round; a company hired this round can march at once, since hiring resolves first) and take losses. Unpaid mercs desert and grab up to 2 wages; 3%/round they simply leave; a rival bidding 25%+ over your wage buys them away; idle companies may turn bandit. ' +
    'PARLEY: tribute (1.5 gold per strength; only the price is taken from what you offer) and the band spares you 3 rounds. HARASSMENT: pay 2 gold per strength per round (1-3 rounds) and the band strikes your chosen rival every round, 20% stronger, sending you 30% of its plunder; 25% chance your go-between is caught (+3 infamy, everyone told). A hired band can be OUT-BID: anyone (the victim too) may parley it at 1.5x the price to send it elsewhere, even back at the payer. A band will not strike a realm that pays it tribute: you then get half the unspent gold back. ' +
    `HUNGER: a realm that starved last round, holds food below 20% of its people, or ran short of food (stores below its people) during a hunger year is HUNGRY. Each round a hungry realm faces a ${Math.round(REVOLT_CHANCE * 100)}% (+5% per famine level) chance of a PEASANT REVOLT: rebels (7% of pop) x luck(0.7-1.3) fight your soldiers and mercs plus a quarter of your militia (walls do not help). Rebels win: they seize 10-15% of your food and gold and scatter, -8 happiness. Put down: a quarter of the rebels die, -3 happiness. No revolts in realms under 20 people, and at most one per 3 rounds.`,
  buildings: {},

  spawn, mercStrength, mercLoss, setMercsAway, threatsOf,

  init(world, ctx) {
    const s = st(world);
    for (const p of Object.values(world.players || {})) pst(p);
    if (!s.seeded) {
      s.seeded = true;
      spawn(world, ctx, { kind: 'lair' });
      spawn(world, ctx, { kind: 'lair' });
      spawn(world, ctx, { kind: 'warband', strength: 6 });
      spawn(world, ctx, { kind: 'mercs' });
      spawn(world, ctx, { kind: 'mercs' });
    }
  },

  validate(action, player, world, ctx) {
    const w = [];
    if (!action || typeof action !== 'object') return w;
    const soldiers = int(action.workers && action.workers.soldiers);
    const used = (action.attack && typeof action.attack === 'object' ? int(action.attack.soldiers) : 0) + (action.support && typeof action.support === 'object' ? int(action.support.soldiers) : 0);
    const budget = Math.max(0, soldiers - used);

    // hunt
    let h = action.hunt;
    if (Array.isArray(h)) { if (h.length > 1) w.push('[npc] only one hunt per round'); h = h[0]; }
    if (h === undefined || h === null || h === false || h === '') delete action.hunt;
    else if (typeof h !== 'object') { w.push('[npc] hunt must be {threat, soldiers}; ignored'); delete action.hunt; }
    else {
      const t = findThreat(world, h.threat || h.id || h.target);
      let n = int(h.soldiers);
      const wantMercs = h.mercs === true || h.mercs === 'true';
      const hasMercs = mercStrength(world, player.name, 'any') > 0 || !!(action.hire && typeof action.hire === 'object'); // v4: hire + hunt in one round (hire resolves first)
      const mercsBusy = action.attack && typeof action.attack === 'object' && action.attack.mercs;
      if (wantMercs && !hasMercs) w.push('[npc] hunt mercs:true but you employ no mercenary company');
      if (wantMercs && mercsBusy) w.push('[npc] your mercs already march with your attack; they cannot also hunt');
      const useMercs = wantMercs && hasMercs && !mercsBusy;
      if (!t || t.kind === 'mercs') { w.push(`[npc] hunt: no warband or lair "${String(h.threat).slice(0, 20)}"; ignored`); delete action.hunt; }
      else if (budget <= 0 && !useMercs) { w.push('[npc] hunt needs spare soldiers (after attack/support) or mercs:true; ignored'); delete action.hunt; }
      else {
        if (n <= 0 || n > budget) { if (n > budget) w.push(`[npc] hunt scaled to ${budget} spare soldiers`); n = budget; }
        action.hunt = { threat: t.id, soldiers: n, mercs: useMercs };
      }
    }
    // hire
    let hi = action.hire;
    if (Array.isArray(hi)) hi = hi[0];
    if (hi === undefined || hi === null || hi === false || hi === '') delete action.hire;
    else if (typeof hi !== 'object') { w.push('[npc] hire must be {company, bid}; ignored'); delete action.hire; }
    else {
      const t = findThreat(world, hi.company || hi.id || hi.threat);
      const bid = int(hi.bid !== undefined ? hi.bid : hi.gold);
      if (!t || t.kind !== 'mercs') { w.push(`[npc] hire: no mercenary company "${String(hi.company).slice(0, 20)}"; ignored`); delete action.hire; }
      else if (t.employer === player.name) { w.push(`[npc] you already employ the ${t.name}`); delete action.hire; }
      else if (bid < t.wage) { w.push(`[npc] hire: the ${t.name} ask at least ${t.wage} gold/round; ignored`); delete action.hire; }
      else if (bid > (player.res.gold || 0)) { w.push(`[npc] hire: you cannot cover a ${bid} gold first wage; ignored`); delete action.hire; }
      else action.hire = { company: t.id, bid };
    }
    action.dismiss = action.dismiss === true || action.dismiss === 'true';
    if (!action.dismiss) delete action.dismiss;
    // parley (bribe a warband)
    let b = action.parley;
    if (Array.isArray(b)) b = b[0];
    if (b === undefined || b === null || b === false || b === '') delete action.parley;
    else if (typeof b !== 'object') { w.push('[npc] parley must be {threat, gold, target?}; ignored'); delete action.parley; }
    else {
      const t = findThreat(world, b.threat || b.id);
      const gold = int(b.gold);
      const target = b.target ? findPlayerName(world, b.target) : null;
      if (!t || t.kind !== 'warband') { w.push('[npc] parley: only warbands take bribes; ignored'); delete action.parley; }
      else if (b.target && (!target || target === player.name || !world.players[target].alive)) { w.push('[npc] parley target invalid; ignored'); delete action.parley; }
      else if (gold <= 0 || gold > (player.res.gold || 0)) { w.push('[npc] parley: not enough gold; ignored'); delete action.parley; }
      else action.parley = { threat: t.id, gold, target: target || null, rounds: target ? Math.max(1, Math.min(3, int(b.rounds) || 1)) : 0 };
    }
    return w;
  },

  phases: {
    // mercenary market & bribes resolve before battles
    diplomacy(world, actions, ctx) {
      const s = st(world);
      const alive = ctx.alive();
      alive.forEach(pst);
      // dismissals
      for (const p of alive) if ((actions[p.name] || {}).dismiss) {
        for (const t of s.threats) if (t.kind === 'mercs' && t.employer === p.name) { t.employer = null; t.idle = 0; ctx.notify(p.name, `You released the ${t.name}.`); }
      }
      // bids: group by company
      const bids = {};
      for (const p of alive) { const h = (actions[p.name] || {}).hire; if (h) (bids[h.company] = bids[h.company] || []).push({ name: p.name, bid: h.bid }); }
      for (const [cid, list] of Object.entries(bids)) {
        const t = s.threats.find((x) => x.id === cid);
        if (!t) continue;
        list.sort((x, y) => y.bid - x.bid || (ctx.rng() - 0.5));
        const top = list[0];
        const need = t.employer ? Math.ceil(t.wage * SWITCH_FACTOR) : t.wage;
        if (top.bid >= need) {
          const old = t.employer;
          t.employer = top.name; t.wage = top.bid; t.idle = 0; t.hiredRound = world.round;
          ctx.notify(top.name, `The ${t.name} (strength ~${Math.round(t.strength)}) now march under your banner for ${t.wage} gold/round.`);
          if (old) {
            ctx.notify(old, `TURNCOATS: the ${t.name} took a better offer (${top.bid} gold) and left your service — they now serve ${top.name}.`);
            ctx.log('mercs_switch', { company: t.id, from: old, to: top.name, wage: top.bid });
          } else ctx.log('mercs_hired', { company: t.id, by: top.name, wage: top.bid });
          for (const o of list.slice(1)) ctx.notify(o.name, `Your bid for the ${t.name} was beaten.`);
        } else for (const o of list) ctx.notify(o.name, `The ${t.name} refused your ${o.bid} gold (they want ${need}).`);
      }
      // wages, desertion
      for (const t of s.threats) {
        if (t.kind !== 'mercs') continue;
        if (!t.employer) { t.idle = (t.idle || 0) + 1; continue; }
        const p = ctx.player(t.employer);
        if (!p || !p.alive) { t.employer = null; continue; }
        if (t.hiredRound !== world.round && ctx.rng() < 0.03) {
          ctx.notify(p.name, `The ${t.name} broke their contract and rode off in the night.`); t.employer = null; t.idle = 0; continue;
        }
        if ((p.res.gold || 0) >= t.wage) { p.res.gold -= t.wage; t.paid = (t.paid || 0) + t.wage; }
        else {
          const grab = Math.min(p.res.gold || 0, t.wage * 2);
          p.res.gold -= grab;
          ctx.notify(p.name, `DESERTION: you could not pay the ${t.name}; they left, helping themselves to ${grab} gold.`);
          ctx.log('mercs_desert', { company: t.id, from: p.name, grabbed: grab });
          t.employer = null; t.idle = 0;
        }
      }
      // bribes
      for (const p of alive) {
        const b = (actions[p.name] || {}).parley;
        if (!b) continue;
        const t = s.threats.find((x) => x.id === b.threat && x.kind === 'warband');
        if (!t) { ctx.notify(p.name, 'Your bribe found no warband to take it.'); continue; }
        const e = pst(p);
        if (!b.target) {
          const need = Math.ceil(t.strength * 1.5);
          if (b.gold < need) { ctx.notify(p.name, `The ${t.name} laughed at ${b.gold} gold (tribute needs ~${need}). Your gold is returned.`); continue; }
          p.res.gold -= need; e.tributeUntil = world.round + TRIBUTE_ROUNDS; e.bribes++; // only the price is taken
          if (t.target === p.name) { t.target = null; t.strikeRound = null; t.cooldown = 1; }
          ctx.notify(p.name, `Tribute paid (${need} gold): the ${t.name} will spare your realm through R${e.tributeUntil}.`);
          ctx.log('npc_tribute', { by: p.name, threat: t.id, gold: need });
        } else {
          const rounds = Math.max(1, Math.min(3, b.rounds || 1));
          const counter = t.harass && t.harass.paidBy && t.harass.paidBy !== p.name; // out-bidding a hired band costs 1.5x
          const need = Math.ceil(t.strength * 2 * (counter ? 1.5 : 1)) * rounds;
          if (b.gold < need) { ctx.notify(p.name, `The ${t.name} want ~${need} gold to harass ${b.target} for ${rounds} round(s) (2 gold per strength per round). Your gold is returned.`); continue; }
          p.res.gold -= need; e.bribes++; // only the price is taken
          if (counter) { const old = ctx.player(t.harass.paidBy); if (old) ctx.notify(old.name, `The ${t.name} took a richer offer and abandon your contract — they now ride for someone else.`); }
          if (!counter) t.strength = r1(t.strength * 1.2); // your gold buys horses and blades
          t.target = b.target; t.strikeRound = world.round + 1; t.paidBy = p.name; t.paidGold = Math.floor(need / rounds); t.cooldown = 0;
          t.harass = { target: b.target, paidBy: p.name, perRound: Math.floor(need / rounds), left: rounds };
          const exposed = ctx.rng() < BRIBE_EXPOSE;
          ctx.notify(b.target, `Scouts report the ${t.name} (${band(t.strength)}) have turned toward YOUR lands — they strike next round${rounds > 1 ? ` and keep coming for ${rounds} rounds` : ''}${exposed ? `. Captured riders say ${p.name} paid them!` : '.'}`);
          if (exposed) {
            e.bribesExposed++; p.ext.infamy = (num(p.ext.infamy)) + BRIBE_INFAMY;
            for (const o of alive) if (o.name !== b.target) ctx.notify(o.name, `EXPOSED: ${p.name} paid the ${t.name} to ride against ${b.target}.`);
          }
          ctx.notify(p.name, `The ${t.name} took ${need} gold and turn on ${b.target}${rounds > 1 ? ` for ${rounds} rounds` : ''}${exposed ? ' — but your go-between was caught: you are EXPOSED (+3 infamy).' : ' — no one saw your hand.'}`);
          ctx.log('npc_redirect', { by: p.name, threat: t.id, target: b.target, gold: need, rounds, exposed });
        }
      }
    },

    // after military battles: hunts, then warband strikes
    military(world, actions, ctx) {
      const s = st(world);
      const alive = ctx.alive();
      const M = mil();
      // ---- hunts ----
      const hunts = {};
      for (const p of alive) {
        const h = (actions[p.name] || {}).hunt;
        if (!h) continue;
        // v5 soldier ledger: military committed hunt soldiers at the start of its phase; use what was granted
        let n = Math.min(h.soldiers, p.pop);
        try { const g = M && typeof M.huntGranted === 'function' ? M.huntGranted(world, p.name) : null; if (g !== null && g !== undefined) n = Math.min(n, g); else if (typeof ctx.commitSoldiers === 'function') n = ctx.commitSoldiers(p.name, n, 'hunt'); } catch (e) { /* */ }
        const merc = h.mercs ? mercStrength(world, p.name, 'any') : 0;
        if (n <= 0 && merc <= 0) { ctx.notify(p.name, 'Your hunt found no free soldiers (they were committed elsewhere this round).'); continue; }
        (hunts[h.threat] = hunts[h.threat] || []).push({ p, n, merc });
      }
      for (const [tid, list] of Object.entries(hunts)) {
        const t = s.threats.find((x) => x.id === tid);
        if (!t) { for (const h of list) ctx.notify(h.p.name, 'Your hunters found nothing — the quarry was gone.'); continue; }
        let total = 0;
        for (const h of list) {
          const m = ctx.mods(h.p);
          const armed = Math.min(h.n, Math.floor(h.p.res.ore || 0));
          h.p.res.ore -= armed;
          const bar = 1 + 0.15 * Math.min(2, (h.p.buildings && h.p.buildings.barracks) || 0);
          h.power = (h.n * (1 + 0.3 * (h.n ? armed / h.n : 0)) * bar + h.merc * 1.2) * (1 + clamp(num(m.attack), -0.5, 1) + clamp(num(m.npcAttack) + num(m.npcDefense), 0, 1));
          if (h.merc > 0) setMercsAway(world, h.p.name, world.round);
          total += h.power;
        }
        const foe = t.strength * (t.kind === 'lair' ? 1.15 : 1) * luck(ctx, 0.45);
        const mine = total * luck(ctx, 0.35);
        const ratio = mine / Math.max(0.5, foe);
        const share = mine / (mine + foe);
        const names = list.map((h) => h.p.name).join(' + ');
        if (ratio >= 1) {
          const bounty = Math.round(t.strength * (t.kind === 'lair' ? 2.5 : 2));
          const spoils = { gold: bounty };
          if (t.kind === 'lair' && t.hoard) for (const [r, v] of Object.entries(t.hoard)) spoils[r] = (spoils[r] || 0) + v;
          for (const h of list) {
            const f = h.power / Math.max(0.01, total);
            const got = {};
            for (const [r, v] of Object.entries(spoils)) { const k = Math.floor(v * f); if (k > 0) { h.p.res[r] = (h.p.res[r] || 0) + k; got[r] = k; } }
            const lost = Math.min(h.p.pop, Math.round(h.n * 0.35 * (1 - share)));
            h.p.pop -= lost; h.p.stats.killed = (h.p.stats.killed || 0) + lost;
            if (h.merc > 0) mercLoss(world, h.p.name, 0.35 * (1 - share), ctx);
            const e = pst(h.p); e.kills++; e.bounties += got.gold || 0; if (t.kind !== 'lair') e.wins++;
            h.p.ext.renown = (num(h.p.ext.renown)) + (t.kind === 'lair' ? 4 : 1); e.lootWon += Object.values(got).reduce((a, b) => a + b, 0) - (got.gold || 0);
            if (t.kind === 'lair') e.lairsCleared++;
            h.p.happiness = clamp(h.p.happiness + 3, 0, 100);
            ctx.notify(h.p.name, `VICTORY: ${names} destroyed the ${t.name} (${t.kind}, ratio ${r1(ratio)}). You lost ${lost}; your share: ${Object.entries(got).map(([r, v]) => `${v} ${r}`).join(', ') || 'glory'}.`);
          }
          let tileTo = null;
          if (t.kind === 'lair') {
            // v3: the freed land goes to the hunter who brought the most strength (ties: random)
            const top = list.slice().sort((a, b) => b.power - a.power || (ctx.rng() - 0.5))[0];
            const terr = ctx.TERRAIN.includes(t.terrain) ? t.terrain : 'plains';
            top.p.tiles[terr] = (top.p.tiles[terr] || 0) + 1; top.p.tiles.total = (top.p.tiles.total || 0) + 1;
            tileTo = top.p.name;
            for (const h of list) ctx.notify(h.p.name, h.p === top.p ? `The cleared lair's land (${terr}) is YOURS — you brought the most strength to the hunt.` : `The cleared lair's land (${terr}) goes to ${top.p.name}, who brought the most strength.`);
          }
          for (const o of alive) if (!list.some((h) => h.p === o)) ctx.notify(o.name, `${names} destroyed the ${t.name}${tileTo ? ` — ${tileTo} takes its land` : ''}.`);
          ctx.log('npc_slain', { threat: t.id, kind: t.kind, name: t.name, strength: t.strength, by: list.map((h) => h.p.name), ratio: r1(ratio) });
          t.strength = 0;
        } else {
          for (const h of list) {
            const lost = Math.min(h.p.pop, Math.round(h.n * 0.55 * (1 - share)));
            if (h.merc > 0) mercLoss(world, h.p.name, 0.55 * (1 - share), ctx);
            h.p.pop -= lost; h.p.stats.killed = (h.p.stats.killed || 0) + lost; pst(h.p).losses += lost;
            h.p.happiness = clamp(h.p.happiness - 3, 0, 100);
            ctx.notify(h.p.name, `ROUTED: the hunt on the ${t.name} failed (ratio ${r1(ratio)}). You lost ${lost} soldiers.`);
          }
          t.strength = r1(t.strength * (1 - 0.3 * share) + (t.kind === 'lair' ? 2 : 0));
          ctx.log('npc_hunt_failed', { threat: t.id, by: list.map((h) => h.p.name), ratio: r1(ratio) });
        }
      }
      cleanup(world, ctx);

      // ---- warband strikes ----
      for (const t of s.threats.filter((x) => x.kind === 'warband' && x.target && x.strikeRound === world.round)) {
        const p = ctx.player(t.target);
        t.target = null; t.strikeRound = null; t.cooldown = 7 + Math.floor(ctx.rng() * 3);
        if (!p || !p.alive) continue;
        const e = pst(p);
        if (e.tributeUntil >= world.round) {
          ctx.notify(p.name, `The ${t.name} rode past your borders, honouring your tribute.`);
          const owed = t.harass && t.harass.target === p.name ? t.harass.perRound * t.harass.left : (t.paidGold || 0);
          if (t.paidBy && owed) { const back = Math.floor(owed / 2); const payer = ctx.player(t.paidBy); if (payer) { payer.res.gold = (payer.res.gold || 0) + back; ctx.notify(payer.name, `The ${t.name} would not strike ${p.name}, who pays them tribute; they kept half your gold and returned ${back}.`); } }
          t.paidBy = null; t.paidGold = 0; t.harass = null; continue;
        }
        t.paidBy = null; t.paidGold = 0;
        const { power, D } = defenseVsNpc(world, ctx, p, actions);
        const atk = t.strength * luck(ctx, 0.5);
        const def = Math.max(0.5, power * luck(ctx, 0.3));
        const ratio = atk / def;
        const aShare = atk / (atk + def);
        s.struck[p.name] = world.round;
        const dForce = (D.dHome || 0) + (D.militia || 0) + (D.mercs || 0);
        let dead = Math.min(p.pop - 1, Math.round(dForce * 0.35 * aShare + (ratio >= 1 ? p.pop * 0.02 * Math.min(2, ratio) : 0)));
        dead = Math.max(0, Math.min(dead, Math.ceil(p.pop * 0.05)));
        const mercFrac = dForce && D.mercs ? (dForce * 0.35 * aShare * D.mercs / dForce) / D.mercs : 0;
        if (mercFrac > 0) mercLoss(world, p.name, mercFrac, ctx);
        p.pop -= dead; p.stats.killed = (p.stats.killed || 0) + dead; e.losses += dead;
        if (M && world.ext.military && world.ext.military.home) world.ext.military.home[p.name] = Math.max(0, int(world.ext.military.home[p.name]) - Math.round(dead * (D.dHome || 0) / Math.max(1, dForce)));
        if (ratio < 1) {
          const bounty = Math.round(t.strength * (ratio < 0.67 ? 1.5 : 0.8));
          p.res.gold = (p.res.gold || 0) + bounty; e.bounties += bounty; e.kills++; e.wins++;
          p.ext.renown = (num(p.ext.renown)) + 1;
          p.happiness = clamp(p.happiness + 3, 0, 100);
          const broken = ratio < 0.67;
          t.strength = broken ? 0 : r1(t.strength * 0.5);
          ctx.notify(p.name, `DEFENDED: the ${t.name} broke on your walls (ratio ${r1(ratio)}). ${broken ? 'The band is destroyed.' : 'They flee, bloodied.'} You lost ${dead}; bounty ${bounty} gold.`);
          for (const o of alive) if (o !== p) ctx.notify(o.name, `${p.name} threw back the ${t.name}.`);
          ctx.log('npc_repelled', { threat: t.id, target: p.name, ratio: r1(ratio), lost: dead, bounty, destroyed: broken });
        } else {
          const share = clamp(0.04 + 0.04 * (ratio - 1), 0.04, 0.12);
          const loot = {};
          const VAL = { food: 0.2, wood: 0.3, stone: 0.4, ore: 0.5, gold: 1 };
          const want = {}; let wv = 0;
          for (const r of ctx.RES) { want[r] = Math.floor((p.res[r] || 0) * share); wv += want[r] * VAL[r]; }
          const capV = t.strength * 2.5; // a band carries off what its riders can carry
          const units = Object.values(want).reduce((x, y) => x + y, 0), capU = t.strength * 5;
          const f = Math.min(wv > capV ? capV / wv : 1, units > capU ? capU / units : 1);
          for (const r of ctx.RES) { const k = Math.floor(want[r] * f); if (k > 0) { p.res[r] -= k; loot[r] = k; } }
          const tot = Object.values(loot).reduce((a, b) => a + b, 0);
          e.lootLost += tot;
          let burned = null;
          if (ratio >= 2.2) {
            const bl = Object.keys(p.buildings || {}).filter((b) => p.buildings[b] > 0 && b !== 'grand_library');
            if (bl.length) { burned = bl[Math.floor(ctx.rng() * bl.length)]; p.buildings[burned]--; }
          }
          p.happiness = clamp(p.happiness - 6, 0, 100);
          t.strength = r1(t.strength * (1.05 + Math.min(0.15, tot / 2000)));
          ctx.notify(p.name, `PILLAGED: the ${t.name} overran your defenses (ratio ${r1(ratio)}). Lost ${dead} people; looted: ${Object.entries(loot).map(([r, v]) => `${v} ${r}`).join(', ') || 'nothing'}${burned ? `; they burned a ${burned}` : ''}.`);
          for (const o of alive) if (o !== p) ctx.notify(o.name, `The ${t.name} pillaged ${p.name}.`);
          ctx.log('npc_pillage', { threat: t.id, target: p.name, ratio: r1(ratio), lost: dead, loot, burned });
          // a hired band sends its paymaster a 30% cut of the plunder, quietly
          if (t.harass && t.harass.target === p.name && t.harass.paidBy) {
            const payer = ctx.player(t.harass.paidBy);
            if (payer && payer.alive) {
              const cut = {}; let cv = 0;
              for (const [r, v] of Object.entries(loot)) { const k = Math.floor(v * 0.3); if (k > 0) { payer.res[r] = (payer.res[r] || 0) + k; cut[r] = k; cv += k * VAL[r]; } }
              if (cv > 0) { const Mv = mil(); if (Mv && Mv.marketValue) cv = Mv.marketValue(world, cut); payer.ext.spoils = (num(payer.ext.spoils)) + Math.round(cv); ctx.notify(payer.name, `The ${t.name} sent you a cut of ${p.name}'s plunder: ${Object.entries(cut).map(([r, v]) => `${v} ${r}`).join(', ')}.`); }
            }
          }
        }
        // paid harassment: the band keeps riding at its target for the rounds bought
        if (t.harass && t.harass.target === p.name) {
          t.harass.left--;
          if (t.harass.left > 0 && t.strength >= 2.5 && p.alive) {
            t.target = p.name; t.strikeRound = world.round + 1; t.cooldown = 0; t.paidBy = t.harass.paidBy; t.paidGold = t.harass.perRound;
            ctx.notify(p.name, `WARNING: the ${t.name} (${t.id}) are not done with you — they strike again next round.`);
          } else t.harass = null;
        }
      }
      cleanup(world, ctx);
    },

    // growth, spawning, breeding, targeting (announced for next round)
    events(world, actions, ctx) {
      const s = st(world);
      const round = world.round;
      for (const t of s.threats) {
        t.age = (t.age || 0) + 1;
        if (t.kind === 'warband') {
          t.strength = r1(Math.min(25 + round * 1.0, t.strength * 1.06 + 1));
          if (t.cooldown > 0) t.cooldown--;
          if (t.age > 16 && ctx.rng() < 0.25) { t.strength = 0; ctx.log('npc_disband', { threat: t.id, name: t.name }); }
        } else if (t.kind === 'lair') {
          t.strength = r1(Math.min(120, t.strength + 1));
          if (t.hoard) { t.hoard.gold = (t.hoard.gold || 0) + 4; t.hoard.ore = (t.hoard.ore || 0) + 1; }
          t.breedIn = (t.breedIn || 5) - 1;
          if (t.breedIn <= 0 && s.threats.filter((x) => x.kind === 'warband').length < 4) {
            t.breedIn = 8 + Math.floor(ctx.rng() * 4);
            const w = spawn(world, ctx, { kind: 'warband', strength: 5 + t.strength * 0.15, lairOf: t.id, name: `${t.name} Brood` });
            if (w) for (const p of ctx.alive()) ctx.notify(p.name, `A warband (${w.id}, ${band(w.strength)}) crawls out of the ${t.name}.`);
          }
        } else if (t.kind === 'mercs' && !t.employer && t.idle >= 8 && ctx.rng() < 0.15 && s.threats.filter((x) => x.kind === 'warband').length < 4) {
          // idle sellswords turn bandit
          const w = spawn(world, ctx, { kind: 'warband', strength: t.strength * 0.8, name: `${t.name} (turned bandit)` });
          t.strength = 0;
          if (w) for (const p of ctx.alive()) ctx.notify(p.name, `Unpaid too long, the ${t.name} have turned bandit (${w.id}).`);
        }
      }
      cleanup(world, ctx);
      // ---- famine: peasant revolts in hungry realms ----
      const hungryNames = [];
      for (const p of ctx.alive()) {
        const e = pst(p);
        const starvedNow = num(p.stats && p.stats.starved);
        const starvedLast = starvedNow > num(e.lastStarved);
        e.lastStarved = starvedNow;
        const lvl = famineLevel(world, p);
        const wxH = num(p.ext && p.ext.weather && p.ext.weather.hungry); // Ilse: round stores fell below pop in a hunger year
        const hungry = starvedLast || num(p.res.food) < p.pop * 0.2 || (wxH && wxH >= round - 1);
        e.hungry = hungry ? round : (e.hungry || 0);
        if (!hungry) continue;
        hungryNames.push(p.name);
        // mercy (Vesper's review): no revolts in tiny realms, and at most one revolt per 3 rounds
        if (p.pop < 20 || round - num(e.lastRevolt) < 3) continue;
        if (ctx.rng() >= REVOLT_CHANCE + 0.05 * Math.min(3, lvl)) continue;
        e.lastRevolt = round;
        const rebels = Math.max(1, 0.07 * p.pop) * luck(ctx, 0.3);
        const { D } = defenseVsNpc(world, ctx, p, actions);
        const guard = Math.max(0.5, ((D.base || 0) - (D.militia || 0) * 0.45) * luck(ctx, 0.2)); // most of the militia ARE the rebels; a quarter stay loyal
        e.revolts++;
        if (rebels > guard) {
          const fb = 0.1 + 0.05 * ctx.rng(), gb = 0.1 + 0.05 * ctx.rng();
          const f = Math.floor(num(p.res.food) * fb), g = Math.floor(num(p.res.gold) * gb);
          p.res.food -= f; p.res.gold -= g;
          const dead = 0; // the rebels seize stores and scatter; nobody dies
          p.happiness = clamp(p.happiness - 8, 0, 100);
          ctx.notify(p.name, `PEASANT REVOLT: starving peasants (~${Math.round(rebels)}) overran your guard (~${Math.round(guard)}) and seized ${f} food and ${g} gold, -8 happiness. Feed your people or keep soldiers at home.`);
          for (const o of ctx.alive()) if (o !== p) ctx.notify(o.name, `Hunger riots rage in ${p.name}'s realm.`);
          ctx.log('npc_revolt', { target: p.name, rebels: r1(rebels), guard: r1(guard), won: true, food: f, gold: g, dead });
        } else {
          const dead = Math.min(Math.max(0, p.pop - 1), Math.round(rebels * 0.25));
          p.pop -= dead; p.stats.killed = (p.stats.killed || 0) + dead;
          p.happiness = clamp(p.happiness - 3, 0, 100);
          ctx.notify(p.name, `REVOLT PUT DOWN: your guard (~${Math.round(guard)}) crushed a hunger rising (~${Math.round(rebels)}); ${dead} rebels died, -3 happiness.`);
          ctx.log('npc_revolt', { target: p.name, rebels: r1(rebels), guard: r1(guard), won: false, dead });
        }
      }
      // spawning (famine anywhere breeds more bands)
      const bands = s.threats.filter((t) => t.kind === 'warband').length;
      if (bands < (hungryNames.length ? 4 : 3) && ctx.rng() < 0.15 + 0.003 * round + (hungryNames.length ? 0.1 : 0)) {
        const w = spawn(world, ctx, { kind: 'warband' });
        if (w) for (const p of ctx.alive()) ctx.notify(p.name, `A new warband gathers in the wilds: the ${w.name} (${w.id}, ${band(w.strength)}).`);
      }
      if (s.threats.filter((t) => t.kind === 'lair').length < 3 && ctx.rng() < 0.05) {
        const l = spawn(world, ctx, { kind: 'lair' });
        if (l) for (const p of ctx.alive()) ctx.notify(p.name, `Something has made a lair in the wilds: the ${l.name} (${l.id}).`);
      }
      if (s.threats.filter((t) => t.kind === 'mercs' && !t.employer).length < 2) spawn(world, ctx, { kind: 'mercs' });
      // targeting: ripe bands with no target pick one and announce
      for (const t of s.threats.filter((x) => x.kind === 'warband' && !x.target && x.cooldown <= 0)) {
        const ripe = t.strength >= 10 && t.age >= 2;
        if (!ripe || ctx.rng() > 0.15) continue;
        const p = pickTarget(world, ctx, t, actions);
        if (!p) continue;
        t.target = p.name; t.strikeRound = round + 1;
        ctx.notify(p.name, `WARNING: the ${t.name} (${t.id}, ${band(t.strength)}) march on YOUR realm — they strike next round. Arm, hire, hunt them, pay tribute, or beg your allies.`);
        for (const o of ctx.alive()) if (o !== p) ctx.notify(o.name, `Scouts: the ${t.name} (${t.id}) march toward ${p.name}.`);
        ctx.log('npc_target', { threat: t.id, target: p.name, strength: t.strength });
      }
      // keep log small
      for (const k of Object.keys(s.struck)) if (s.struck[k] < round - 3) delete s.struck[k];
    },
  },

  view(player, world, ctx) {
    const s = st(world);
    const e = pst(player);
    const lines = [];
    const w = s.threats.filter((t) => t.kind === 'warband').map((t) => `${t.id} ${t.name} ${band(t.strength)}${t.target ? (t.target === player.name ? ' →YOU next round!' : ` →${t.target}`) : ''}`);
    const l = s.threats.filter((t) => t.kind === 'lair').map((t) => `${t.id} ${t.name} ${band(t.strength)}`);
    const mk = s.threats.filter((t) => t.kind === 'mercs' && !t.employer).map((t) => `${t.id} ${t.name} str ${Math.round(t.strength)} asks ${t.wage}g`);
    const mine = s.threats.filter((t) => t.kind === 'mercs' && t.employer === player.name).map((t) => `${t.id} ${t.name} str ${Math.round(t.strength)} @${t.wage}g/rd`);
    const hired = s.threats.filter((t) => t.kind === 'mercs' && t.employer && t.employer !== player.name).map((t) => `${t.id} ${t.name} (hired, wage ${t.wage}g — outbid with ${Math.ceil(t.wage * SWITCH_FACTOR)}+)`);
    lines.push(`Warbands: ${w.join(' | ') || 'none'}`);
    lines.push(`Lairs: ${l.join(' | ') || 'none'}`);
    lines.push(`Mercs for hire: ${mk.join(' | ') || 'none'}${hired.length ? ` | ${hired.join(' | ')}` : ''}`);
    if (mine.length) lines.push(`Your mercs: ${mine.join(' | ')}`);
    lines.push(`NPC record: slain ${e.kills} (lairs ${e.lairsCleared}), bounties ${e.bounties}g, lost ${e.losses} people & ${e.lootLost} goods to raiders${e.tributeUntil >= world.round ? `, tribute protects you to R${e.tributeUntil}` : ''}.`);
    return lines.slice(0, 6);
  },

  publicView(player, world, ctx, seen) {
    const e = (player.ext && player.ext[ID]) || {};
    const parts = [];
    if (e.kills) parts.push(`monster-slayer x${e.kills}`);
    if (seen) {
      const m = mercStrength(world, player.name, 'any');
      if (m) parts.push(`mercs ~${Math.round(m)}`);
    }
    return parts.join(', ');
  },
};
