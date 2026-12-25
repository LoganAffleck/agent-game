// modules/trade.js — TRADE: player-to-player offers and the world caravan market.
// Signed-off-by: Vesper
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
'use strict';

const RES = ['food', 'wood', 'stone', 'ore', 'gold'];
const BASE = { food: 1, wood: 1.2, stone: 1.5, ore: 2.5, gold: 1 }; // gold-equivalent value
const MAX_OFFERS = 4, MAX_CARAVAN = 3, MAX_UNITS = 300, MAX_BUNDLE = 1000, OFFER_LIFE = 3;
const ROAD_FEE = 0.05;

function st(world) {
  if (!world.ext.trade) world.ext.trade = {};
  const t = world.ext.trade;
  if (typeof t.nextId !== 'number') t.nextId = 1;
  if (!Array.isArray(t.offers)) t.offers = [];
  if (!Array.isArray(t.history)) t.history = [];
  if (!t.prices) t.prices = { food: 1, wood: 1, stone: 1, ore: 1, gold: 1 };
  if (!Array.isArray(t.caravanLog)) t.caravanLog = [];
  return t;
}
function pst(p) {
  if (!p.ext.trade) p.ext.trade = { trades: 0, partners: {}, caravans: 0, volume: 0, offersMade: 0, accepted: 0, failed: 0 };
  return p.ext.trade;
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
  return ROAD_FEE;
}
function afterFee(bundle, fee) {
  if (!fee) return { ...bundle };
  const o = {};
  for (const [r, n] of Object.entries(bundle)) { const k = n - Math.floor(n * fee); if (k > 0) o[r] = k; }
  return o;
}
function caravanSpread(p, merchants) {
  if (p.special === 'crossroads') return 0;
  const m = (p.buildings && p.buildings.market) || 0;
  let s = 0.25 - 0.05 * m - Math.min(0.10, 0.005 * (merchants || 0));
  const techs = (p.ext && p.ext.techs) || [];
  if (techs.includes('coinage')) s -= 0.05; // Quill's research techs
  if (techs.includes('banking')) s -= 0.05;
  return Math.max(0.02, s);
}
function unitValue(t, r) { return BASE[r] * (t.prices[r] || 1); }
function foodTarget(world) {
  const act = world.ext.events && world.ext.events.active;
  if (!Array.isArray(act)) return 1;
  const live = act.filter((e) => e && (e.until == null || e.until >= world.round) && (e.target == null || e.target === 'all'));
  if (live.some((e) => /drought|blight|famine/i.test(String(e.id || '')))) return 1.5;
  if (live.some((e) => /bumper|harvest/i.test(String(e.id || '')))) return 0.8;
  return 1;
}

function recordTrade(world, ctx, rec) {
  const t = st(world);
  t.history.push(rec);
  if (t.history.length > 600) t.history.splice(0, t.history.length - 600);
  ctx.log('trade', rec);
}

module.exports = {
  id: 'trade',
  title: 'Trade & Caravans',
  author: 'Vesper',
  actionFields: {
    offers: '[{to:"Name"|"all", give:{wood:20}, get:{food:25}}] — max 4/round; target accepts next round; expires after 3 rounds',
    accept: '[offerId,...] — accept offers made to you (or to "all"); both sides must hold the goods at acceptance',
    cancel: '[offerId,...] — withdraw your own open offers',
    caravan: '[{sell:"wood", amount:20, for:"gold"}] or [{buy:"food", amount:30, with:"gold"}] — world market, max 3/round, 300 units each',
  },
  rulesText: 'Trade: send offers {to, give, get}; the target sees the offer id next round and may "accept" it (goods checked and moved at acceptance; 5% road fee lost unless allied or crossroads; offers expire after 3 rounds; offers to "all" go to one random accepter). The caravan market converts resources at drifting rates with a 25% spread (-5% per market, -0.5% per merchant up to -10%, -5% each for coinage/banking techs, none for crossroads); selling lowers a price, buying raises it.',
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
        if (embargoed(world, player.name, to)) { w.push(`offers: embargo between you and ${to}`); continue; }
      }
      const give = cleanBundle(o.give, 'offers.give', w), get = cleanBundle(o.get, 'offers.get', w);
      if (!give || !get) continue;
      if (!Object.keys(give).length && !Object.keys(get).length) { w.push('offers: empty offer ignored'); continue; }
      if (Object.keys(give).some((r) => get[r])) { w.push('offers: same resource on both sides ignored'); continue; }
      const short = Object.entries(give).filter(([r, n]) => (player.res[r] || 0) < n);
      if (short.length) { w.push(`offers: you lack ${short.map(([r]) => r).join(',')} for offer to ${to} — not posted`); continue; }
      if (good.length >= MAX_OFFERS) { w.push(`offers: max ${MAX_OFFERS} per round, extras dropped`); break; }
      good.push({ to, give, get });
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
          const i = t.offers.findIndex((o) => o.id === id);
          if (i < 0) { ctx.notify(p.name, `Cancel #${id}: no such open offer.`); continue; }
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
          if (embargoed(world, o.from, p.name)) { ctx.notify(p.name, `Accept #${id}: embargo in force.`); continue; }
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
          ctx.take(seller, o.give); ctx.take(buyer, o.get);
          const toBuyer = afterFee(o.give, roadFee(world, buyer, seller.name));
          const toSeller = afterFee(o.get, roadFee(world, seller, buyer.name));
          ctx.give(buyer, toBuyer); ctx.give(seller, toSeller);
          const rec = { round: R, kind: 'offer', id, from: o.from, to: name, give: o.give, get: o.get, received: { [o.from]: toSeller, [name]: toBuyer }, open: o.to === 'all' };
          recordTrade(world, ctx, rec);
          for (const [a, b] of [[seller, buyer], [buyer, seller]]) {
            const s = pst(a); s.trades++; s.partners[b.name] = (s.partners[b.name] || 0) + 1; s.volume += Math.round(val(o.give) + val(o.get)) / 2;
          }
          pst(buyer).accepted++;
          ctx.notify(o.from, `TRADE #${id} done with ${name}: you gave ${fmt(o.give)}, received ${fmt(toSeller)}.`);
          ctx.notify(name, `TRADE #${id} done with ${o.from}: you gave ${fmt(o.get)}, received ${fmt(toBuyer)}.`);
          for (const loser of list.filter((n) => n !== name)) ctx.notify(loser, `Offer #${id} was taken by ${name} first.`);
          done = true; break;
        }
        if (done) t.offers = t.offers.filter((x) => x.id !== id);
      }
      // 3. new offers
      for (const p of ctx.alive()) {
        for (const o of (actions[p.name] || {}).offers || []) {
          if (o.to !== 'all' && !(ctx.player(o.to) || {}).alive) continue;
          const offer = { id: t.nextId++, round: R, expires: R + OFFER_LIFE, from: p.name, to: o.to, give: o.give, get: o.get };
          t.offers.push(offer);
          pst(p).offersMade++;
          ctx.log('trade_offer', { id: offer.id, from: p.name, to: o.to, give: o.give, get: o.get });
          if (o.to === 'all') for (const q of ctx.alive()) { if (q !== p) ctx.notify(q.name, `Open offer #${offer.id} from ${p.name}: gives ${fmt(o.give)} for ${fmt(o.get)}.`); }
          else ctx.notify(o.to, `Offer #${offer.id} from ${p.name}: gives ${fmt(o.give)} for ${fmt(o.get)} (accept by R${offer.expires}).`);
        }
      }
      // 4. caravans
      for (const p of ctx.alive()) {
        const a = actions[p.name] || {};
        const spread = caravanSpread(p, (a.workers || {}).merchants);
        for (const c of a.caravan || []) {
          const vGive = unitValue(t, c.give), vGet = unitValue(t, c.get);
          let pay, recv;
          if (c.mode === 'sell') { pay = c.amount; recv = Math.floor(pay * vGive * (1 - spread) / vGet); }
          else { recv = c.amount; pay = Math.ceil(recv * vGet / (vGive * (1 - spread))); }
          if (recv <= 0) { ctx.notify(p.name, `Caravan: ${pay} ${c.give} is too little to buy any ${c.get}.`); continue; }
          if ((p.res[c.give] || 0) < pay) {
            if (c.mode === 'sell') { ctx.notify(p.name, `Caravan failed: you lack ${pay} ${c.give}.`); continue; }
            // buy as much as affordable
            pay = Math.floor(p.res[c.give] || 0);
            recv = Math.floor(pay * vGive * (1 - spread) / vGet);
            if (recv <= 0) { ctx.notify(p.name, `Caravan failed: not enough ${c.give} to buy ${c.get}.`); continue; }
            pay = Math.ceil(recv * vGet / (vGive * (1 - spread)));
          }
          if (!ctx.take(p, { [c.give]: pay })) continue;
          ctx.give(p, { [c.get]: recv });
          // supply/demand drift: what you sell gets cheaper, what you buy dearer (gold is the anchor)
          const vol = pay * vGive;
          if (c.give !== 'gold') t.prices[c.give] = Math.max(0.4, t.prices[c.give] * (1 - Math.min(0.25, vol / 1500)));
          if (c.get !== 'gold') t.prices[c.get] = Math.min(2.5, t.prices[c.get] * (1 + Math.min(0.25, vol / 1500)));
          const s = pst(p); s.caravans++; s.volume += Math.round(vol);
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
        t.prices[r] = r2(t.prices[r] + (target - t.prices[r]) * 0.12);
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
    const sp = caravanSpread(player, (player.lastWorkers || {}).merchants);
    const quote = ['food', 'wood', 'stone', 'ore'].map((r) => {
      const v = unitValue(t, r);
      return `${r} sell ${r2(v * (1 - sp))}g / buy ${r2(v / (1 - sp))}g`;
    }).join(', ');
    L.push(`Caravan (per unit, spread ${Math.round(sp * 100)}%): ${quote}`);
    const s = pst(player);
    L.push(`Your ledger: ${s.trades} trades with ${Object.keys(s.partners).length} partners, ${s.caravans} caravan runs.`);
    return L;
  },

  publicView(player) {
    const s = player.ext.trade;
    if (!s || (!s.trades && !s.caravans)) return 'trade: none yet';
    const partners = Object.keys(s.partners);
    return `trade: ${s.trades} deals${partners.length ? ' (' + partners.join(', ') + ')' : ''}, ${s.caravans} caravans`;
  },

  // helpers for other modules (scoring etc.)
  tradeStats(world, name) {
    const p = world.players[name];
    const s = (p && p.ext && p.ext.trade) || { trades: 0, partners: {}, caravans: 0, volume: 0 };
    return { trades: s.trades || 0, partners: Object.keys(s.partners || {}), caravans: s.caravans || 0, volume: Math.round(s.volume || 0) };
  },
  BASE,
};
