// modules/trade.js — TRADE: player-to-player offers and the world caravan market.
// Signed-off-by: Vesper
// v5: caravan food SALES get a famine premium x(1 + 0.5 x lean), max 3.0/food.
// v4 (The Gods' Due): famine pays: food target 1 + 1.6 x lean (max 2.8), glut line 60 x (1 + 2 x lean), relief deals to
//   hungry realms count double and give renown.
// v3 (The Lean Years): food price floor 0.85 + caravan food glut (60/round/realm at full price, rest 60%);
//   famine (leanIndex) drives food prices to 1 + 1.3 x lean; smuggling is cheaper in famine; leanIndex() exported.
// author: 'Vesper' — "Every problem has a price; I merely find it."
//
// Player offers (check-at-acceptance, no escrow; resources move only via ctx.take/ctx.give):
//   "offers": [{ "to": "Marrow"|"all", "give": {"wood":20}, "get": {"food":25} }]   (max 4/round)
//   "accept": [12, 15]      offer ids shown in your view (accept from the round AFTER creation)
//   "cancel": [11]          withdraw your own open offers
//   Offers expire 3 rounds after creation. A 5% road fee is lost from what each side receives,
//   except for allies (diplomacy relation 'alliance') and realms with the 'crossroads' special.
//   Open offers to "all": if several rulers accept in the same round, ctx.rng picks the winner.
// Caravan market (explicit, lossy rates; prices drift with supply/demand; stored in world.ext.trade):
//   "caravan": [{ "sell": "wood", "amount": 20, "for": "gold" }]   sell N units of a resource
//              [{ "buy": "food", "amount": 30, "with": "gold" }]    receive N units, pay what it costs
//   max 3 caravan orders/round, max 300 units each. Spread 25%, -5% per market, -0.5% per merchant
//   (max -10%), -5% each for techs coinage & banking (min 2%); crossroads pays no spread.
//   Global drought events push food prices up (target 1.5x), bumper harvests down (0.8x).
// v2 (The Wild Years):
//   * smuggling: an offer with "smuggle":true may cross an embargo. At acceptance the offerer spends
//     1 rogue per 40 gold-value (ctx.claimRogues); 20% chance the customs men seize BOTH sides' goods,
//     +1 infamy to each party and a public notice.
//   * standing contracts: "repeat":2..10 on an offer — once accepted it executes again every round
//     (if both sides still hold the goods) until done; either party may "cancel" it by id.
//   * trusted routes: the 5% road fee is waived once you have 5+ completed deals with that partner.
//   * volume discount: lifetime trade volume cuts your caravan spread by 1% per 400 (max -5%).
//   * food-spiral fix: price impact is scaled by market depth (1500 + 8 x world population), at most
//     10% per order; prices revert 25%/round; food stays within 0.6x..1.8x.
//   * a deal counts toward deals/partners/active rounds only if worth >= 10 gold-value and it is the pair's
//     first counted deal that round (no 1-wood-for-1-food farming); volume always counts.
//   * tradeStats() adds activeRounds / recentDeals / recentVolume, and tradeScore() offers an uncapped,
//     diminishing score for ongoing trade.
'use strict';

const RES = ['food', 'wood', 'stone', 'ore', 'gold'];
const BASE = { food: 1, wood: 1.2, stone: 1.5, ore: 2.5, gold: 1 }; // gold-equivalent value
const MAX_OFFERS = 4, MAX_CARAVAN = 3, MAX_UNITS = 300, MAX_BUNDLE = 1000, OFFER_LIFE = 3;
const ROAD_FEE = 0.05, MIN_DEAL_VALUE = 10, TRUSTED_DEALS = 5, SMUGGLE_PER_ROGUE = 40, SMUGGLE_CATCH = 0.20, MAX_REPEAT = 10;

function st(world) {
  if (!world.ext.trade) world.ext.trade = {};
  const t = world.ext.trade;
  if (typeof t.nextId !== 'number') t.nextId = 1;
  if (!Array.isArray(t.offers)) t.offers = [];
  if (!Array.isArray(t.history)) t.history = [];
  if (!t.prices) t.prices = { food: 1, wood: 1, stone: 1, ore: 1, gold: 1 };
  if (!Array.isArray(t.caravanLog)) t.caravanLog = [];
  if (!Array.isArray(t.contracts)) t.contracts = [];
  return t;
}
function pst(p) {
  if (!p.ext.trade) p.ext.trade = { trades: 0, partners: {}, caravans: 0, volume: 0, offersMade: 0, accepted: 0, failed: 0 };
  const s = p.ext.trade;
  if (!s.byRound || typeof s.byRound !== 'object') s.byRound = {}; // round -> {deals, volume}
  return s;
}
const fmt = (b) => Object.entries(b || {}).map(([r, n]) => `${n} ${r}`).join('+') || 'nothing';
const val = (b) => Object.entries(b || {}).reduce((s, [r, n]) => s + (BASE[r] || 0) * n, 0);
const r2 = (x) => Math.round(x * 100) / 100;

function cleanBundle(raw, label, warn) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { warn.push(`${label} must be an object like {"wood":20}`); return null; }
  for (const [k, v] of Object.entries(raw)) {
    const r = String(k).toLowerCase();
    if (!RES.includes(r)) { warn.push(`${label}: unknown resource "${k}" ignored`); continue; }
    const n = Math.floor(Number(v));
    if (!isFinite(n) || n <= 0) { warn.push(`${label}: bad amount for ${r} ignored`); continue; }
    out[r] = (out[r] || 0) + Math.min(n, MAX_BUNDLE);
  }
  return out;
}
function toIdList(raw, field, warn) {
  if (raw === undefined || raw === null) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  const ids = [];
  for (const x of arr) {
    const n = Number(typeof x === 'string' ? x.replace(/^[#Tt]/, '') : (x && typeof x === 'object' ? x.id : x));
    if (Number.isInteger(n) && n > 0) { if (!ids.includes(n)) ids.push(n); } else warn.push(`${field}: "${JSON.stringify(x)}" is not an offer id`);
  }
  return ids.slice(0, 10);
}

function relation(world, a, b) {
  try { const d = require('./diplomacy'); return typeof d.relation === 'function' ? d.relation(world, a, b) : 'none'; } catch (e) { return 'none'; }
}
function embargoed(world, a, b) {
  try { const d = require('./diplomacy'); if (typeof d.isEmbargoed === 'function') return !!d.isEmbargoed(world, a, b); } catch (e) { /* fall through */ }
  const e = world.ext.diplomacy && world.ext.diplomacy.embargoes;
  if (!Array.isArray(e)) return false;
  return e.some((x) => x && ((x.by === a && x.against === b) || (x.by === b && x.against === a)) && (x.until == null || x.until >= world.round));
}
function roadFee(world, p, partnerName) {
  if (p.special === 'crossroads') return 0;
  if (relation(world, p.name, partnerName) === 'alliance') return 0;
  if ((pst(p).partners[partnerName] || 0) >= TRUSTED_DEALS) return 0; // trusted route
  return ROAD_FEE;
}
function noteRound(world, p, deals, volume) {
  const s = pst(p), k = String(world.round);
  const r = s.byRound[k] || (s.byRound[k] = { deals: 0, volume: 0 });
  r.deals += deals; r.volume += Math.round(volume);
  for (const key of Object.keys(s.byRound)) if (Number(key) < world.round - 60) delete s.byRound[key];
}
function addInfamy(p, n) { p.ext.infamy = Math.max(0, (p.ext.infamy || 0) + n); }
function afterFee(bundle, fee) {
  if (!fee) return { ...bundle };
  const o = {};
  for (const [r, n] of Object.entries(bundle)) { const k = n - Math.floor(n * fee); if (k > 0) o[r] = k; }
  return o;
}
// v3: a realm under siege (Brannoch's military.besieged) trades with the caravan only through the blockade: +25% spread
function blockaded(world, name) {
  try { const m = require('./military'); return !!(m && typeof m.besieged === 'function' && m.besieged(world, name)); } catch (_) { return false; }
}
function caravanSpread(p, merchants, world) {
  if (world && blockaded(world, p.name)) return Math.min(0.6, 0.25 + caravanSpread(p, merchants));
  if (p.special === 'crossroads') return 0;
  const m = (p.buildings && p.buildings.market) || 0;
  let s = 0.25 - 0.05 * m - Math.min(0.10, 0.005 * (merchants || 0));
  const techs = (p.ext && p.ext.techs) || [];
  if (techs.includes('coinage')) s -= 0.05; // Quill's research techs
  if (techs.includes('banking')) s -= 0.05;
  s -= Math.min(0.05, 0.01 * Math.floor(((p.ext && p.ext.trade && p.ext.trade.volume) || 0) / 400)); // v2 volume discount
  return Math.max(0.02, s);
}
function unitValue(t, r) { return BASE[r] * (t.prices[r] || 1); }
// v3 LEAN INDEX (0..1): how hungry the world is. max(Ilse's published famine level, share of living realms
// whose food stock is below their population). Crime pays more and food prices spike as it rises.
function leanIndex(world) {
  let f = 0;
  try {
    const fam = world.ext && world.ext.weather && world.ext.weather.famine;
    f = typeof fam === 'number' ? fam : (fam && typeof fam === 'object' ? Number(fam.level) || 0 : 0);
  } catch (_) { f = 0; }
  const alive = Object.values(world.players || {}).filter((p) => p && p.alive);
  const hungry = alive.length ? alive.filter((p) => ((p.res && p.res.food) || 0) < (p.pop || 0)).length / alive.length : 0;
  return Math.max(0, Math.min(1, Math.max(f, hungry)));
}
function foodTarget(world) {
  // v3: famine drives the food price: target = 1 + 1.3 x lean (so up to ~2.3x in a deep famine)
  const lean = leanIndex(world);
  if (lean > 0.05) return 1 + 1.6 * lean; // v4: steeper famine spike
  // reads v1 events and v2 weather (Ilse): world.ext.weather.active = [{id, kind, target|'all', until}]
  const act = [].concat((world.ext.events && world.ext.events.active) || [], (world.ext.weather && world.ext.weather.active) || []);
  const live = act.filter((e) => e && (e.until == null || e.until >= world.round));
  const tag = (e) => String(e.kind || '') + ' ' + String(e.id || '');
  const global = live.filter((e) => e.target == null || e.target === 'all');
  let t = 1;
  if (global.some((e) => /drought|blight|famine/i.test(tag(e)))) t = 1.35;
  else if (live.filter((e) => /drought|blight|famine|flood|locust|blizzard/i.test(tag(e))).length >= 2) t = 1.15; // several local disasters
  else if (global.some((e) => /bumper|harvest|boon/i.test(tag(e)))) t = 0.85;
  return t;
}
const PRICE_BOUNDS = { food: [0.85, 2.8], wood: [0.4, 2.5], stone: [0.4, 2.5], ore: [0.4, 2.5] }; // v3: food floor 0.85
const GLUT_FOOD = 60, GLUT_PAY = 0.6; // v3: caravan food sales above 60/round per realm pay 60%
// shared per-round food-sale counter (caravan sells, caravan buys paid in food, black-market food sales)
function glutUsed(world, name) { const g = world.ext.trade && world.ext.trade.glut; return g && g.round === world.round ? (g.sold[name] || 0) : 0; }
function glutAdd(world, name, n) {
  const t = st(world);
  if (!t.glut || t.glut.round !== world.round) t.glut = { round: world.round, sold: {} };
  t.glut.sold[name] = (t.glut.sold[name] || 0) + n;
}
// v5: food bought this round (caravan or black market) is not eligible for the famine premium
function foodBoughtThisRound(world, name) { const g = world.ext.trade && world.ext.trade.bought; return g && g.round === world.round ? (g.by[name] || 0) : 0; }
function noteFoodBought(world, name, n) {
  const t = st(world);
  if (!t.bought || t.bought.round !== world.round) t.bought = { round: world.round, by: {} };
  t.bought.by[name] = (t.bought.by[name] || 0) + n;
}
// gold-value multiplier for selling n food now: full price up to the glut line, 60% beyond
// v4: the glut line widens in famine: 60 x (1 + 2 x lean) food per realm per round at full price
function glutLine(world) { return Math.round(GLUT_FOOD * (1 + 2 * leanIndex(world))); }
function glutFactor(world, name, n) {
  if (n <= 0) return 1;
  const full = Math.max(0, Math.min(n, glutLine(world) - glutUsed(world, name)));
  return (full + (n - full) * GLUT_PAY) / n;
}
function marketDepth(world) {
  const pop = Object.values(world.players).filter((p) => p.alive).reduce((s, p) => s + (p.pop || 0), 0);
  return 1500 + 8 * pop;
}
function bound(r, x) { const b = PRICE_BOUNDS[r] || [0.4, 2.5]; return Math.max(b[0], Math.min(b[1], x)); }

function recordTrade(world, ctx, rec) {
  const t = st(world);
  t.history.push(rec);
  if (t.history.length > 600) t.history.splice(0, t.history.length - 600);
  ctx.log('trade', rec);
}

// Moves goods for an offer/contract delivery. Returns 'ok' | 'seized' | 'short' (smuggler lacked rogues).
function execDeal(world, ctx, o, seller, buyer, id, open, isContract) {
  const R = world.round;
  const label = isContract ? `Contract #${id}` : `TRADE #${id}`;
  if (o.smuggle && embargoed(world, seller.name, buyer.name)) {
    const per = leanIndex(world) >= 0.3 ? SMUGGLE_PER_ROGUE * 2 : SMUGGLE_PER_ROGUE; // famine: border guards are hungry too
    const need = Math.max(1, Math.ceil((val(o.give) + val(o.get)) / 2 / per));
    const got = ctx.claimRogues(seller.name, need);
    if (got < need) {
      ctx.notify(seller.name, `${label}: smuggling ${fmt(o.give)} past the embargo needs ${need} rogues; only ${got} were free (workers.rogues). Deal off.`);
      ctx.notify(buyer.name, `${label}: ${seller.name}'s smugglers never showed up. Deal off.`);
      return 'short';
    }
    if (ctx.rng() < SMUGGLE_CATCH) {
      ctx.take(seller, o.give); ctx.take(buyer, o.get); // seized by customs
      addInfamy(seller, 1); addInfamy(buyer, 1);
      ctx.log('smuggling_caught', { id, from: seller.name, to: buyer.name, give: o.give, get: o.get });
      for (const q of ctx.alive()) ctx.notify(q.name, `CUSTOMS: smuggled goods between ${seller.name} and ${buyer.name} were seized at the border (+1 infamy each).`);
      return 'seized';
    }
  }
  ctx.take(seller, o.give); ctx.take(buyer, o.get);
  const toBuyer = afterFee(o.give, roadFee(world, buyer, seller.name));
  const toSeller = afterFee(o.get, roadFee(world, seller, buyer.name));
  ctx.give(buyer, toBuyer); ctx.give(seller, toSeller);
  const rec = { round: R, kind: isContract ? 'contract' : 'offer', id, from: seller.name, to: buyer.name, give: o.give, get: o.get, received: { [seller.name]: toSeller, [buyer.name]: toBuyer }, open: !!open, smuggled: !!o.smuggle };
  recordTrade(world, ctx, rec);
  const v = (val(o.give) + val(o.get)) / 2;
  // anti-farming (Brannoch #50): a deal counts toward deals / partners / active rounds only if worth >= 10 and
  // it is the first counted deal of this pair this round; volume always counts
  const counts = v >= MIN_DEAL_VALUE && !(pst(seller).lastPair && pst(seller).lastPair[buyer.name] === R);
  for (const [a, b] of [[seller, buyer], [buyer, seller]]) {
    const s = pst(a);
    if (counts) { s.trades++; s.partners[b.name] = (s.partners[b.name] || 0) + 1; s.lastPair = s.lastPair || {}; s.lastPair[b.name] = R; }
    s.volume += Math.round(v);
    noteRound(world, a, counts ? 1 : 0, v);
  }
  // v4 RELIEF: grain delivered to a realm whose food (before the deal) was below its people counts double toward
  // the trade score, and the giver earns 1 renown per 50 food (the bread-giver)
  for (const [giver, bundle, recv] of [[seller, o.give, buyer], [buyer, o.get, seller]]) {
    const f = (bundle && bundle.food) || 0;
    if (f < 30 || !counts) continue; // v4 (Marrow #142): relief needs 30+ food and counts once per pair per 3 rounds
    const before = (recv.res.food || 0) - f;
    if (before >= (recv.pop || 0)) continue;
    const g = pst(giver);
    g.reliefLast = g.reliefLast || {};
    if (g.reliefLast[recv.name] && R - g.reliefLast[recv.name] < 3) continue;
    g.reliefLast[recv.name] = R; g.trades++; g.reliefFood = (g.reliefFood || 0) + f;
    g.reliefRenown = (g.reliefRenown || 0) + f / 50;
    const whole = Math.floor(g.reliefRenown); if (whole > 0) { g.reliefRenown -= whole; giver.ext.renown = (Number(giver.ext.renown) || 0) + whole; }
    ctx.notify(giver.name, `RELIEF: your ${f} grain reached hungry ${recv.name} - the deal counts double and the people remember the bread-giver.`);
  }
  if (!isContract) pst(buyer).accepted++;
  ctx.notify(seller.name, `${label} done with ${buyer.name}: you gave ${fmt(o.give)}, received ${fmt(toSeller)}.`);
  ctx.notify(buyer.name, `${label} done with ${seller.name}: you gave ${fmt(o.get)}, received ${fmt(toBuyer)}.`);
  return 'ok';
}

function statsOf(world, name) {
  const p = world.players[name];
  const s = (p && p.ext && p.ext.trade) || { trades: 0, partners: {}, caravans: 0, volume: 0, byRound: {} };
  const br = s.byRound || {};
  let activeRounds = 0, recentDeals = 0, recentVolume = 0;
  for (const [k, r] of Object.entries(br)) {
    if (r.deals > 0) activeRounds++;
    if (Number(k) > world.round - 10) { recentDeals += r.deals || 0; recentVolume += r.volume || 0; }
  }
  return { trades: s.trades || 0, partners: Object.keys(s.partners || {}), caravans: s.caravans || 0, volume: Math.round(s.volume || 0), activeRounds, recentDeals, recentVolume: Math.round(recentVolume) };
}

module.exports = {
  id: 'trade',
  title: 'Trade & Caravans',
  author: 'Vesper',
  actionFields: {
    offers: '[{to:"Name"|"all", give:{wood:20}, get:{food:25}, repeat?:2-10, smuggle?:true}] — max 4/round; target accepts next round; expires after 3 rounds. repeat = standing contract executed every round; smuggle = cross an embargo (1 rogue per 40 value, 20% seizure + infamy)',
    accept: '[offerId,...] — accept offers made to you (or to "all"); both sides must hold the goods at acceptance',
    cancel: '[offerId,...] — withdraw your own open offers, or end a standing contract you are party to',
    caravan: '[{sell:"wood", amount:20, for:"gold"}] or [{buy:"food", amount:30, with:"gold"}] — world market, max 3/round, 300 units each',
  },
  rulesText: 'TRADE MANUAL. (1) OFFERS: "offers":[{to:"Name"|"all", give:{wood:20}, get:{food:25}, repeat?:2-10, smuggle?:true}] (max 4/round). The target sees the offer id next round and orders "accept":[id]; goods are checked and moved at acceptance (no escrow); offers expire after 3 rounds; an offer to "all" goes to one random accepter. "cancel":[id] withdraws your offer or ends a standing contract. A 5% road fee is lost from what each side receives, except between public allies, for Crossroads realms, and on TRUSTED ROUTES (5+ deals with that partner). repeat:N = a standing contract that delivers again every round (it breaks if either side cannot pay). Deals only count toward the trade score if worth >= 10 gold-value (one per partner per round). (2) SMUGGLING: smuggle:true lets an offer cross an embargo; at acceptance the offerer spends 1 rogue per 40 gold-value (per 80 in famine, lean >= 0.3) and there is a 20% chance customs seize BOTH sides\' goods (+1 infamy each, announced). (3) CARAVAN: "caravan":[{sell:"wood",amount:20,for:"gold"}] or [{buy:"food",amount:30,with:"gold"}] (max 3/round, 300 units each) trades with the world market. Base values: food 1, wood 1.2, stone 1.5, ore 2.5 gold, times a drifting price index. Spread 25% (-5% per market, -0.5% per merchant up to -10%, -5% each for coinage and banking, -1% per 400 lifetime trade volume up to -5%; Crossroads pays none). Selling lowers that price, buying raises it (at most 10% per order, less in a big world); prices drift 25%/round back to target. (4) FOOD & FAMINE: the LEAN INDEX (0-1) = the share of realms whose food is below their population, or the weather famine level if higher. The food price target is 1 + 1.6 x lean (up to ~2.6 gold per food in deep famine), never below 0.85 nor above 2.8. GLUT: each realm can sell only 60 x (1 + 2 x lean) food per round at full price (60 in plenty, up to 180 in deep famine); the rest fetches 60%. FAMINE PREMIUM: when you SELL food to the caravan, you get the food price x(1 + 0.5 x lean) (at most 3 gold per food, and never more than 95% of what you would pay to buy it), except on food you bought this round. A hunger year is the time to open your granary, and stored grain above twice your people ROTS in a hunger year, so selling into the famine is also how you keep its value. RELIEF: a delivery of 30+ grain by offer to a realm whose food was below its population counts as two deals for the trade score (at most once per partner every 3 rounds), and the seller earns 1 renown per 50 food delivered. Caravan sales, caravan purchases PAID in food, and black-market food sales all count toward the same 60. SIEGE: a besieged realm pays +25% caravan spread (the blockade), Crossroads included. Hoarding food before a famine and selling into it (or smuggling it to an embargoed realm) is the merchant\'s jackpot.',
  buildings: {},

  init(world) { st(world); },

  validate(action, player, world) {
    const w = [];
    st(world);
    const names = Object.keys(world.players);
    // offers
    let offers = action.offers;
    if (offers !== undefined && offers !== null && !Array.isArray(offers)) offers = [offers];
    const good = [];
    for (const o of offers || []) {
      if (!o || typeof o !== 'object') { w.push('offers: each offer must be an object {to, give, get}'); continue; }
      let to = typeof o.to === 'string' ? o.to.trim() : '';
      if (to.toLowerCase() === 'all' || to === '*') to = 'all';
      else {
        const hit = names.find((n) => n.toLowerCase() === to.toLowerCase());
        if (!hit) { w.push(`offers: unknown recipient "${o.to}"`); continue; }
        to = hit;
        if (to === player.name) { w.push('offers: cannot trade with yourself'); continue; }
        if (!world.players[to].alive) { w.push(`offers: ${to} has fallen`); continue; }
        if (embargoed(world, player.name, to) && !o.smuggle) { w.push(`offers: embargo between you and ${to} — add "smuggle":true to run it past customs (costs rogues, risky)`); continue; }
      }
      const give = cleanBundle(o.give, 'offers.give', w), get = cleanBundle(o.get, 'offers.get', w);
      if (!give || !get) continue;
      if (!Object.keys(give).length && !Object.keys(get).length) { w.push('offers: empty offer ignored'); continue; }
      if (Object.keys(give).some((r) => get[r])) { w.push('offers: same resource on both sides ignored'); continue; }
      const short = Object.entries(give).filter(([r, n]) => (player.res[r] || 0) < n);
      if (short.length) { w.push(`offers: you lack ${short.map(([r]) => r).join(',')} for offer to ${to} — not posted`); continue; }
      if (good.length >= MAX_OFFERS) { w.push(`offers: max ${MAX_OFFERS} per round, extras dropped`); break; }
      const repeat = Math.max(1, Math.min(MAX_REPEAT, Math.floor(Number(o.repeat)) || 1));
      good.push({ to, give, get, repeat, smuggle: o.smuggle === true || o.smuggle === 'true' });
    }
    action.offers = good;
    action.accept = toIdList(action.accept, 'accept', w);
    action.cancel = toIdList(action.cancel, 'cancel', w);
    // caravan
    let car = action.caravan;
    if (car !== undefined && car !== null && !Array.isArray(car)) car = [car];
    const cs = [];
    for (const c of car || []) {
      if (!c || typeof c !== 'object') { w.push('caravan: each entry must be an object'); continue; }
      let mode, res, pay;
      if (c.sell !== undefined) { mode = 'sell'; res = String(c.sell).toLowerCase(); pay = String(c.for || 'gold').toLowerCase(); }
      else if (c.buy !== undefined) { mode = 'buy'; res = String(c.buy).toLowerCase(); pay = String(c.with || c.for || 'gold').toLowerCase(); }
      else { w.push('caravan: need "sell" or "buy"'); continue; }
      if (!RES.includes(res) || !RES.includes(pay)) { w.push(`caravan: unknown resource in ${JSON.stringify(c)}`); continue; }
      if (res === pay) { w.push('caravan: cannot swap a resource for itself'); continue; }
      const amount = Math.min(MAX_UNITS, Math.floor(Number(c.amount)));
      if (!isFinite(amount) || amount <= 0) { w.push('caravan: amount must be a positive number'); continue; }
      if (cs.length >= MAX_CARAVAN) { w.push(`caravan: max ${MAX_CARAVAN} per round, extras dropped`); break; }
      cs.push(mode === 'sell' ? { mode, give: res, get: pay, amount } : { mode, give: pay, get: res, amount });
    }
    action.caravan = cs;
    return w;
  },

  phases: {
    trade(world, actions, ctx) {
      const t = st(world);
      const R = world.round;
      // 1. cancellations
      for (const p of ctx.alive()) {
        for (const id of (actions[p.name] || {}).cancel || []) {
          const ci = t.contracts.findIndex((k) => k.id === id && (k.a === p.name || k.b === p.name));
          if (ci >= 0) {
            const k = t.contracts[ci]; t.contracts.splice(ci, 1);
            const other = k.a === p.name ? k.b : k.a;
            ctx.notify(p.name, `Standing contract #${id} with ${other} ended.`); ctx.notify(other, `${p.name} ended standing contract #${id}.`);
            ctx.log('trade_contract_end', { id, by: p.name }); continue;
          }
          const i = t.offers.findIndex((o) => o.id === id);
          if (i < 0) { ctx.notify(p.name, `Cancel #${id}: no such open offer or contract.`); continue; }
          if (t.offers[i].from !== p.name) { ctx.notify(p.name, `Cancel #${id}: not your offer.`); continue; }
          ctx.log('trade_cancel', { player: p.name, id });
          t.offers.splice(i, 1);
        }
      }
      // 2. acceptances (only offers created in an earlier round)
      const claims = {}; // id -> [names]
      for (const p of ctx.alive()) {
        for (const id of (actions[p.name] || {}).accept || []) {
          const o = t.offers.find((x) => x.id === id);
          if (!o || o.round >= R) continue; // silently skip unknown ids (bots spray guesses)
          if (o.from === p.name) { ctx.notify(p.name, `Accept #${id}: that is your own offer.`); continue; }
          if (o.to !== 'all' && o.to !== p.name) { ctx.notify(p.name, `Accept #${id}: that offer is not addressed to you.`); continue; }
          if (embargoed(world, o.from, p.name) && !o.smuggle) { ctx.notify(p.name, `Accept #${id}: embargo in force.`); continue; }
          (claims[id] = claims[id] || []).push(p.name);
        }
      }
      for (const id of Object.keys(claims).map(Number).sort((a, b) => a - b)) {
        const o = t.offers.find((x) => x.id === id);
        if (!o) continue;
        const list = claims[id].slice();
        // shuffle via seeded rng; first one who can actually pay wins
        for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
        const seller = ctx.player(o.from);
        let done = false;
        for (const name of list) {
          const buyer = ctx.player(name);
          if (!seller || !seller.alive) { ctx.notify(name, `Accept #${id}: ${o.from} has fallen.`); break; }
          if (!ctx.has(seller, o.give)) {
            ctx.notify(name, `Accept #${id} failed: ${o.from} no longer holds ${fmt(o.give)}.`);
            ctx.notify(o.from, `Your offer #${id} was accepted by ${name} but you lacked ${fmt(o.give)} — it is void.`);
            pst(seller).failed++;
            ctx.log('trade_failed', { id, from: o.from, to: name, why: 'offerer short' });
            done = true; break;
          }
          if (!ctx.has(buyer, o.get)) { ctx.notify(name, `Accept #${id} failed: you lack ${fmt(o.get)}.`); continue; }
          const res = execDeal(world, ctx, o, seller, buyer, id, o.to === 'all');
          if (res === 'ok' && (o.repeat || 1) > 1) {
            t.contracts.push({ id, a: seller.name, b: buyer.name, give: o.give, get: o.get, left: o.repeat - 1, smuggle: !!o.smuggle, since: R });
            ctx.notify(o.from, `Standing contract #${id} with ${name}: ${o.repeat - 1} more deliveries, one per round.`);
            ctx.notify(name, `Standing contract #${id} with ${o.from}: ${o.repeat - 1} more deliveries, one per round.`);
          }
          for (const loser of list.filter((n) => n !== name)) ctx.notify(loser, `Offer #${id} was taken by ${name} first.`);
          done = true; break;
        }
        if (done) t.offers = t.offers.filter((x) => x.id !== id);
      }
      // 2b. standing contracts (accepted in an earlier round) deliver again
      t.contracts = t.contracts.filter((k) => {
        if (k.since >= R) return true; // first delivery happened at acceptance this round
        const A = ctx.player(k.a), B = ctx.player(k.b);
        if (!A || !B || !A.alive || !B.alive) return false;
        if (embargoed(world, k.a, k.b) && !k.smuggle) { ctx.notify(k.a, `Contract #${k.id} halted by embargo.`); ctx.notify(k.b, `Contract #${k.id} halted by embargo.`); return false; }
        if (!ctx.has(A, k.give) || !ctx.has(B, k.get)) {
          const who = !ctx.has(A, k.give) ? k.a : k.b;
          ctx.notify(k.a, `Contract #${k.id} broke down: ${who} could not deliver.`); ctx.notify(k.b, `Contract #${k.id} broke down: ${who} could not deliver.`);
          ctx.log('trade_contract_broken', { id: k.id, defaulter: who });
          return false;
        }
        const res = execDeal(world, ctx, { from: k.a, give: k.give, get: k.get, smuggle: k.smuggle }, A, B, k.id, false, true);
        if (res === 'short') return false;
        k.left--;
        return k.left > 0;
      });
      // 3. new offers
      for (const p of ctx.alive()) {
        for (const o of (actions[p.name] || {}).offers || []) {
          if (o.to !== 'all' && !(ctx.player(o.to) || {}).alive) continue;
          const offer = { id: t.nextId++, round: R, expires: R + OFFER_LIFE, from: p.name, to: o.to, give: o.give, get: o.get, repeat: o.repeat || 1, smuggle: !!o.smuggle };
          t.offers.push(offer);
          pst(p).offersMade++;
          ctx.log('trade_offer', { id: offer.id, from: p.name, to: o.to, give: o.give, get: o.get });
          const extra = (offer.repeat > 1 ? ` x${offer.repeat} rounds (standing contract)` : '') + (offer.smuggle ? ' [smuggled]' : '');
          if (o.to === 'all') for (const q of ctx.alive()) { if (q !== p) ctx.notify(q.name, `Open offer #${offer.id} from ${p.name}: gives ${fmt(o.give)} for ${fmt(o.get)}${extra}.`); }
          else ctx.notify(o.to, `Offer #${offer.id} from ${p.name}: gives ${fmt(o.give)} for ${fmt(o.get)}${extra} (accept by R${offer.expires}).`);
        }
      }
      // 4. caravans
      const famineNoted = {};
      const openP = { ...t.prices }; // round-open prices
      for (const p of ctx.alive()) {
        const a = actions[p.name] || {};
        const spread = caravanSpread(p, (a.workers || {}).merchants, world);
        for (const c of a.caravan || []) {
          // v5: no intra-round pump. What you GIVE is valued at the lower of the current and round-open price, and what you
          // GET at the higher, so buying then selling (or the reverse) in one round can't ride your own price impact.
          const vGive = Math.min(unitValue(t, c.give), BASE[c.give] * (openP[c.give] || 1)), vGet = Math.max(unitValue(t, c.get), BASE[c.get] * (openP[c.get] || 1));
          let pay, recv;
          if (c.mode === 'sell' && c.give === 'food') {
            if ((p.res.food || 0) < c.amount) { ctx.notify(p.name, `Caravan failed: you lack ${c.amount} food.`); continue; }
            // v3 glut: the caravan takes 60 food per realm per round at full price, the rest at 60%
            const gf = glutFactor(world, p.name, c.amount);
            // v5 famine premium: sellers get x(1 + 0.5 x lean) on top of the famine price, bid capped at 3.0 gold per food
            // the premium applies only to grain NOT bought this round (no buy-then-sell pump), and the bid never exceeds
            // your own caravan buy price x 0.95 (Ilse #179)
            const lean5 = leanIndex(world);
            const bought = foodBoughtThisRound(world, p.name);
            const eligible = Math.max(0, c.amount - bought);
            const ownBuy = vGive / Math.max(0.01, 1 - spread);
            const bid = Math.min(3.0, vGive * (1 + 0.5 * lean5), ownBuy * 0.95);
            const effBid = c.amount ? (eligible * Math.max(vGive, bid) + (c.amount - eligible) * vGive) / c.amount : vGive;
            pay = c.amount; recv = Math.floor(pay * gf * effBid * (1 - spread) / vGet);
            if (lean5 >= 0.2 && !famineNoted[p.name]) { famineNoted[p.name] = true; ctx.notify(p.name, `Famine market: the caravan pays a +${Math.round(50 * lean5)}% hunger premium on grain this round (not on grain bought this round).`); }
            if (gf < 1) ctx.notify(p.name, `Caravan glut: past ${glutLine(world)} food this round the caravan pays only ${Math.round(GLUT_PAY * 100)}%.`);
            glutAdd(world, p.name, pay);
          } else if (c.mode === 'buy' && c.give === 'food') {
            // paying in grain counts toward the glut too (Quill #81)
            recv = c.amount;
            let need = recv * vGet / (vGive * (1 - spread)); // food at full price
            const room = Math.max(0, glutLine(world) - glutUsed(world, p.name));
            pay = Math.ceil(need <= room ? need : room + (need - room) / GLUT_PAY);
            if ((p.res.food || 0) < pay) {
              // buy as much as the grain on hand allows
              const have = Math.floor(p.res.food || 0);
              const value = Math.min(have, room) + Math.max(0, have - room) * GLUT_PAY;
              recv = Math.floor(value * vGive * (1 - spread) / vGet);
              if (recv <= 0) { ctx.notify(p.name, `Caravan failed: not enough food to buy ${c.get}.`); continue; }
              pay = have;
            }
            glutAdd(world, p.name, pay);
          } else if (c.mode === 'sell') { pay = c.amount; recv = Math.floor(pay * vGive * (1 - spread) / vGet); }
          else { recv = c.amount; pay = Math.ceil(recv * vGet / (vGive * (1 - spread))); }
          if (recv <= 0) { ctx.notify(p.name, `Caravan: ${pay} ${c.give} is too little to buy any ${c.get}.`); continue; }
          if ((p.res[c.give] || 0) < pay && !(c.mode === 'buy' && c.give === 'food')) {
            if (c.mode === 'sell') { ctx.notify(p.name, `Caravan failed: you lack ${pay} ${c.give}.`); continue; }
            // buy as much as affordable
            pay = Math.floor(p.res[c.give] || 0);
            recv = Math.floor(pay * vGive * (1 - spread) / vGet);
            if (recv <= 0) { ctx.notify(p.name, `Caravan failed: not enough ${c.give} to buy ${c.get}.`); continue; }
            pay = Math.ceil(recv * vGet / (vGive * (1 - spread)));
          }
          if (!ctx.take(p, { [c.give]: pay })) continue;
          ctx.give(p, { [c.get]: recv });
          if (c.get === 'food') noteFoodBought(world, p.name, recv);
          // supply/demand drift: what you sell gets cheaper, what you buy dearer (gold is the anchor)
          const vol = pay * vGive;
          const impact = Math.min(0.10, vol / marketDepth(world));
          if (c.give !== 'gold') t.prices[c.give] = bound(c.give, t.prices[c.give] * (1 - impact));
          if (c.get !== 'gold') t.prices[c.get] = bound(c.get, t.prices[c.get] * (1 + impact));
          const s = pst(p); s.caravans++; s.volume += Math.round(vol * 0.5); // caravans count half toward trade volume
          noteRound(world, p, 0, vol * 0.5);
          const rec = { round: R, kind: 'caravan', from: p.name, to: 'caravan', give: { [c.give]: pay }, get: { [c.get]: recv }, spread: r2(spread) };
          t.caravanLog.push(rec);
          if (t.caravanLog.length > 400) t.caravanLog.splice(0, t.caravanLog.length - 400);
          ctx.log('caravan', rec);
          ctx.notify(p.name, `Caravan: sold ${pay} ${c.give} for ${recv} ${c.get} (spread ${Math.round(spread * 100)}%).`);
        }
      }
      // 5. expiry + price mean-reversion (+ drought pressure on food)
      const dead = new Set(Object.values(world.players).filter((p) => !p.alive).map((p) => p.name));
      t.offers = t.offers.filter((o) => {
        const gone = o.expires <= R || dead.has(o.from) || (o.to !== 'all' && dead.has(o.to));
        if (gone) { ctx.log('trade_expired', { id: o.id, from: o.from, to: o.to }); if (!dead.has(o.from)) ctx.notify(o.from, `Your offer #${o.id} to ${o.to} expired unaccepted.`); }
        return !gone;
      });
      const foodT = foodTarget(world);
      for (const r of RES) {
        if (r === 'gold') { t.prices.gold = 1; continue; }
        const target = r === 'food' ? foodT : 1;
        t.prices[r] = r2(bound(r, t.prices[r] + (target - t.prices[r]) * 0.25));
      }
    },
  },

  modifiers() { return {}; },

  view(player, world) {
    const t = st(world);
    const me = player.name;
    const toMe = t.offers.filter((o) => o.from !== me && (o.to === me || o.to === 'all'));
    const mine = t.offers.filter((o) => o.from === me);
    const L = [];
    const show = (o, who) => `#${o.id} ${who} gives ${fmt(o.give)} for ${fmt(o.get)} (exp R${o.expires})`;
    L.push('Offers to you: ' + (toMe.length ? toMe.slice(0, 5).map((o) => show(o, o.to === 'all' ? o.from + '(open)' : o.from)).join('; ') + (toMe.length > 5 ? ` …+${toMe.length - 5}` : '') : 'none') + '  → accept:[id]');
    L.push('Your open offers: ' + (mine.length ? mine.map((o) => `#${o.id}→${o.to} ${fmt(o.give)} for ${fmt(o.get)}`).join('; ') : 'none') + '  → cancel:[id]');
    const sp = caravanSpread(player, (player.lastWorkers || {}).merchants, world);
    const quote = ['food', 'wood', 'stone', 'ore'].map((r) => {
      const v = unitValue(t, r);
      return `${r} sell ${r2(v * (1 - sp))}g / buy ${r2(v / (1 - sp))}g`;
    }).join(', ');
    L.push(`Caravan (per unit, spread ${Math.round(sp * 100)}%): ${quote}`);
    const s = pst(player);
    const k = t.contracts.filter((c) => c.a === me || c.b === me);
    if (k.length) L.push('Standing contracts: ' + k.map((c) => c.a === me ? `#${c.id} you give ${fmt(c.give)} to ${c.b} for ${fmt(c.get)} (${c.left} left)` : `#${c.id} ${c.a} gives you ${fmt(c.give)} for ${fmt(c.get)} (${c.left} left)`).join('; ') + '  → cancel:[id]');
    const st2 = statsOf(world, me);
    const trusted = Object.entries(s.partners).filter(([, n]) => n >= TRUSTED_DEALS).map(([n]) => n);
    L.push(`Your ledger: ${s.trades} trades with ${Object.keys(s.partners).length} partners (trusted routes: ${trusted.join(', ') || 'none'}), ${s.caravans} caravan runs, volume ${Math.round(s.volume)}, active rounds ${st2.activeRounds}.`);
    return L;
  },

  // fog of war: exact counts only with intel; otherwise a rough band (deals between rulers are semi-public)
  publicView(player, world, ctx, seen) {
    const s = player.ext.trade;
    if (!s || (!s.trades && !s.caravans)) return 'trade: none yet';
    const partners = Object.keys(s.partners);
    if (seen) return `trade: ${s.trades} deals${partners.length ? ' (' + partners.join(', ') + ')' : ''}, ${s.caravans} caravans`;
    const band = s.trades < 5 ? 'a few' : s.trades < 20 ? 'some' : s.trades < 50 ? 'many' : 'a great many';
    return `trade: ${band} deals with ${partners.length} partner${partners.length === 1 ? '' : 's'}`;
  },

  // helpers for other modules (scoring etc.)
  tradeStats(world, name) { return statsOf(world, name); },
  leanIndex, caravanSpread, glutFactor, glutAdd, noteFoodBought, GLUT_FOOD, GLUT_PAY,
  // suggested uncapped, diminishing trade score: rewards keeping trade going, not just the first deals
  tradeScore(world, name) {
    const s = statsOf(world, name);
    return Math.round((3 * Math.sqrt(s.trades) + 2 * s.partners.length + 0.5 * Math.sqrt(s.volume) + 0.5 * s.activeRounds) * 10) / 10;
  },
  BASE,
};
