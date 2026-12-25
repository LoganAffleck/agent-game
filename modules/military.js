// modules/military.js — v2 "The Wild Years": raids, conquest, sacks, masked raids, surprise, defense
// Signed-off-by: Brannoch
// "Steel is a promise. Break it and it breaks you — unless no one sees." — Brannoch
//
// v2 changes (see board proposal by Brannoch): wider luck, weaker passive defense (walls +15%, militia 8%,
// no flat home bonus, allied garrison 15%), conquest at ratio 1.3, distracted defenders (x0.8), surprise for
// pact-breaking attacks (x1.35, no allied garrison, half militia), goal "sack" (atrocity, infamy), and
// attack.disguise (masked raid; may be unmasked). Mercenaries from modules/npc.js fight on both sides.
//
// Order fields (all optional):
//   attack:  { target, soldiers, goal: "raid"|"conquer"|"sack", disguise?: true, mercs?: true }
//   support: { to, soldiers }  (alliance only)
'use strict';

let diplo = null;
try { diplo = require('./diplomacy'); } catch (e) { diplo = null; }
function npcMod() { try { return require('./npc'); } catch (e) { return null; } }

const ID = 'military';
const CARRY = 12;            // loot each surviving attacker carries
const MARCH_FOOD = 1;        // food per soldier marching
const CONQUER_RATIO = 1.3;
const SURPRISE = 1.25;       // attack bonus when you strike a pact partner
const DISTRACTED = 0.8;      // defense multiplier when the defender is distracted
const DISGUISE_POWER = 0.85; // masked raiders fight a little worse
const DISGUISE_UNMASK = 0.4; // chance a masked raid is traced back to you
const SACK_INFAMY = 3, UNMASK_INFAMY = 4;
const MAX_LOG = 150;

function relationOf(world, a, b) {
  try { if (diplo && typeof diplo.relation === 'function') return diplo.relation(world, a, b) || 'none'; } catch (e) { /* */ }
  return 'none';
}
function hasDiplomacy() { return !!(diplo && typeof diplo.relation === 'function'); }

function ensure(p) {
  if (!p.ext) p.ext = {};
  if (!p.ext[ID] || typeof p.ext[ID] !== 'object') p.ext[ID] = {};
  const m = p.ext[ID];
  for (const k of ['wins', 'losses', 'defended', 'fallen', 'raidsWon', 'tilesTaken', 'tilesLost', 'soldiersLost', 'kills',
    'lootTaken', 'lootLost', 'weariness', 'betrayals', 'sacks', 'masked', 'unmasked', 'civiliansKilled']) if (typeof m[k] !== 'number') m[k] = 0;
  if (!p.stats) p.stats = {};
  if (typeof p.stats.killed !== 'number') p.stats.killed = 0;
  return m;
}
function wstate(world) {
  if (!world.ext) world.ext = {};
  if (!world.ext[ID] || typeof world.ext[ID] !== 'object') world.ext[ID] = { battles: [] };
  const w = world.ext[ID];
  if (!Array.isArray(w.battles)) w.battles = [];
  if (!w.home || typeof w.home !== 'object') w.home = {};
  if (!w.distracted || typeof w.distracted !== 'object') w.distracted = {};
  return w;
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const int = (v) => { const n = Math.floor(Number(v)); return isFinite(n) ? n : 0; };
const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
const addInfamy = (p, n) => { if (!p.ext) p.ext = {}; p.ext.infamy = (Number(p.ext.infamy) || 0) + n; };

function findPlayerName(world, raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const want = raw.trim().toLowerCase();
  return Object.keys(world.players || {}).find((n) => n.toLowerCase() === want) || null;
}
function barracksMult(p) { return 1 + 0.15 * Math.min(2, (p.buildings && p.buildings.barracks) || 0); }
function luckRoll(ctx, spread) {
  const n = typeof ctx.noise === 'function' ? ctx.noise() : (ctx.rng() * 2 - 1);
  return 1 + spread * n;
}

// Was this realm struck by harmful weather / events / NPCs this round or last? -> distracted
function weatherHits(world, name) {
  const lists = [];
  try { if (world.ext.weather && Array.isArray(world.ext.weather.active)) lists.push(world.ext.weather.active); } catch (e) { /* */ }
  try { if (world.ext.events && Array.isArray(world.ext.events.active)) lists.push(world.ext.events.active); } catch (e) { /* */ }
  for (const L of lists) for (const a of L) {
    if (!a || a.target !== name) continue;
    if (a.until !== undefined && a.until < world.round) continue;
    const mods = a.mods || {};
    if (Object.values(mods).some((v) => typeof v === 'number' && v < 0) || a.harmful) return true;
  }
  return false;
}
function isDistracted(world, name, ws, soldiersOrdered, homeNow) {
  if (soldiersOrdered > 0 && homeNow < soldiersOrdered * 0.5) return 'army away';
  const npcS = world.ext.npc && world.ext.npc.struck;
  if (npcS && (npcS[name] === world.round || npcS[name] === world.round - 1)) return 'reeling from barbarians';
  // Ilse's review: only a fresh, severe blow distracts (not every round of a long drought)
  try {
    const wx = world.players[name] && world.players[name].ext && world.players[name].ext.weather;
    if (wx && (wx.severe === world.round - 1 || wx.severe === world.round || (wx.severe === undefined && wx.stricken === world.round - 1))) return 'battling the weather';
  } catch (e) { /* */ }
  const hasWx = !!(world.players[name] && world.players[name].ext && world.players[name].ext.weather);
  if (!hasWx && weatherHits(world, name)) return 'battling the weather'; // fallback for a world without weather.js signals
  return null;
}

// Defense of `def` this round. Used by battles and by npc.js for warband strikes.
// opts: { vsNpc, surprise, actions, exclude (attacker name) }
function defenseOf(world, ctx, def, opts = {}) {
  const ws = wstate(world);
  const actions = opts.actions || {};
  const a = actions[def.name] || {};
  const ordered = int(a.workers && a.workers.soldiers) || (ws.homeRound === world.round ? 0 : int(def.lastWorkers && def.lastWorkers.soldiers));
  const dHome = Math.max(0, Math.min(ws.homeRound === world.round ? int(ws.home[def.name]) : ordered, def.pop));
  const dArmed = Math.min(dHome, Math.floor((def.res.ore || 0) / 0.5));
  const m = ctx.mods(def);
  let mercs = 0;
  const N = npcMod();
  try { if (N && typeof N.mercStrength === 'function') mercs = num(N.mercStrength(world, def.name, 'home')); } catch (e) { mercs = 0; }
  let garrison = 0; const garrisonFrom = [];
  if (hasDiplomacy() && !opts.surprise) for (const o of ctx.alive()) {
    if (o === def || o.name === opts.exclude) continue;
    if (relationOf(world, o.name, def.name) !== 'alliance') continue;
    const oh = ws.homeRound === world.round ? int(ws.home[o.name]) : int(o.lastWorkers && o.lastWorkers.soldiers);
    const g = Math.floor(oh * 0.15);
    if (g > 0) { garrison += g; garrisonFrom.push(o.name); }
  }
  const civilians = Math.max(0, def.pop - ordered);
  const militia = Math.floor(civilians * 0.1 * (opts.surprise ? 0.75 : 1));
  const walls = Math.min(3, (def.buildings && def.buildings.wall) || 0);
  const base = dHome * (1 + 0.3 * (dHome ? dArmed / dHome : 0)) * barracksMult(def) + mercs * 1.2 + garrison + militia * 0.6;
  let mult = 1 + 0.15 * walls + clamp(num(m.defense), -0.5, 1.5);
  if (opts.vsNpc) mult += clamp(num(m.npcDefense), 0, 1);
  const distracted = opts.vsNpc ? null : isDistracted(world, def.name, ws, ordered, dHome);
  if (distracted) mult *= DISTRACTED;
  return { base, mult, dHome, dArmed, mercs, garrison, garrisonFrom, militia, walls, distracted, civilians };
}

module.exports = {
  id: ID,
  title: 'Military v2 — raids, conquest, sacks, surprise & masked raids',
  author: 'Brannoch',
  actionFields: {
    attack: '{ target:"Name", soldiers:n, goal:"raid"|"conquer"|"sack", disguise?:true, mercs?:true } — one attack per round; 1 food per soldier; armed soldiers use 1 ore each. disguise = masked as barbarians (x0.85 power, 40% unmasked). mercs = your hired company marches too',
    support: '{ to:"Name", soldiers:n } — lend defenders to an ally (alliance pact needed) for this round',
  },
  rulesText:
    'Attack = soldiers x1.3 if armed (1 ore each) x barracks(+15% each) x tactics x luck(bell curve, 0.4-1.6) (+ hired mercs x1.2 with mercs:true). ' +
    'Defense = home soldiers (armed: 0.5 ore each) x barracks + mercs x1.2 + allied support + 15% of each ally\'s home soldiers + militia (10% of civilians at 0.6 strength), ' +
    'x walls(+15% each, max 3) x research defense x luck(bell curve, 0.6-1.4). DISTRACTED defenders (army away, struck by barbarians or harmful weather) get x0.8. ' +
    `SURPRISE: striking a pact partner gives x${SURPRISE} attack, no allied garrison and 3/4 militia (the betrayal is recorded by diplomacy). ` +
    `Ratio < 1: repulsed. Raid: steal 15-40% of stores (12 per survivor). Conquer at ${CONQUER_RATIO}x+: take a tile (never the last). ` +
    `SACK (atrocity): 1.5x loot, burns a building, kills civilians; always known, +${SACK_INFAMY} infamy. ` +
    `DISGUISE: masked raid (x${DISGUISE_POWER} power); ${Math.round(DISGUISE_UNMASK * 100)}% chance you are unmasked (+${UNMASK_INFAMY} infamy and any pact betrayal is recorded); otherwise the victim sees only "masked raiders". ` +
    'Losses on both sides scale with the enemy\'s share of total strength. Every attack adds war weariness (-happiness).',
  buildings: {
    wall: { cost: { stone: 40, wood: 10 }, labor: 5, desc: '+15% defense (max 3)', max: 3 },
    barracks: { cost: { wood: 30, stone: 20, ore: 5 }, labor: 4, desc: '+15% soldier strength, attack & defense (max 2)', max: 2, requires: 'bronze_working' },
  },

  defenseOf,
  warRecord(world, name) { const p = world && world.players && world.players[name]; return p ? { ...ensure(p) } : null; },
  homeSoldiers(world, name) { const ws = wstate(world); return ws.homeRound === world.round ? int(ws.home[name]) : null; },

  init(world, ctx) {
    wstate(world);
    for (const p of Object.values(world.players || {})) ensure(p);
  },

  validate(action, player, world, ctx) {
    const w = [];
    if (!action || typeof action !== 'object') return w;
    const soldiers = int(action.workers && action.workers.soldiers);
    let budget = Math.max(0, soldiers);

    let atk = action.attack;
    if (Array.isArray(atk)) { if (atk.length > 1) w.push('[military] only one attack per round; extra attacks ignored'); atk = atk[0]; }
    if (atk === undefined || atk === null || atk === false || atk === '') delete action.attack;
    else if (typeof atk !== 'object') { w.push('[military] attack must be an object {target, soldiers, goal}; ignored'); delete action.attack; }
    else {
      const target = findPlayerName(world, atk.target || atk.to || atk.player);
      let n = int(atk.soldiers !== undefined ? atk.soldiers : atk.n);
      let goal = String(atk.goal || 'raid').toLowerCase();
      if (!['raid', 'conquer', 'sack'].includes(goal)) { w.push(`[military] unknown goal "${String(goal).slice(0, 20)}", using raid`); goal = 'raid'; }
      const mercs = atk.mercs === true || atk.mercs === 'true';
      let hasMercs = false;
      try { const N = npcMod(); hasMercs = !!(N && N.mercStrength && N.mercStrength(world, player.name, 'any') > 0); } catch (e) { hasMercs = false; }
      if (!target) { w.push(`[military] attack target "${String(atk.target).slice(0, 30)}" is not a ruler; attack cancelled`); delete action.attack; }
      else if (target === player.name) { w.push('[military] you cannot attack yourself; attack cancelled'); delete action.attack; }
      else if (!world.players[target].alive) { w.push(`[military] ${target} has fallen; attack cancelled`); delete action.attack; }
      else if (budget <= 0 && !(mercs && hasMercs)) { w.push('[military] attack needs workers.soldiers > 0 (or mercs:true with a hired company); attack cancelled'); delete action.attack; }
      else {
        if (n <= 0) { n = budget; if (budget > 0) w.push(`[military] attack soldiers missing; sending all ${budget}`); }
        if (n > budget) { w.push(`[military] only ${budget} soldiers available; attack scaled to ${budget}`); n = budget; }
        if (mercs && !hasMercs) w.push('[military] mercs:true but you employ no mercenary company');
        budget -= n;
        action.attack = { target, soldiers: n, goal, disguise: atk.disguise === true || atk.disguise === 'true', mercs: mercs && hasMercs };
      }
    }

    let sup = action.support;
    if (Array.isArray(sup)) { if (sup.length > 1) w.push('[military] only one support order per round'); sup = sup[0]; }
    if (sup === undefined || sup === null || sup === false || sup === '') delete action.support;
    else if (typeof sup !== 'object') { w.push('[military] support must be {to, soldiers}; ignored'); delete action.support; }
    else {
      const to = findPlayerName(world, sup.to || sup.target);
      let n = int(sup.soldiers);
      if (!to || to === player.name || !world.players[to].alive) { w.push('[military] support target invalid; ignored'); delete action.support; }
      else if (n <= 0 || budget <= 0) { w.push('[military] support needs spare soldiers; ignored'); delete action.support; }
      else {
        if (n > budget) { w.push(`[military] support scaled to ${budget} spare soldiers`); n = budget; }
        if (hasDiplomacy() && relationOf(world, player.name, to) !== 'alliance') { w.push(`[military] support to ${to} refused: you have no alliance with them`); delete action.support; }
        else action.support = { to, soldiers: n };
      }
    }
    return w;
  },

  phases: {
    military(world, actions, ctx) {
      const ws = wstate(world);
      const alive = ctx.alive();
      alive.forEach(ensure);
      const support = {};
      ws.home = {}; ws.homeRound = world.round;
      for (const p of alive) {
        const a = actions[p.name] || {};
        const s = int(a.workers && a.workers.soldiers);
        const hunt = a.hunt && typeof a.hunt === 'object' ? int(a.hunt.soldiers) : 0; // npc.js hunts
        const away = (a.attack ? int(a.attack.soldiers) : 0) + (a.support ? int(a.support.soldiers) : 0) + hunt;
        ws.home[p.name] = Math.max(0, s - away);
        support[p.name] = [];
      }
      for (const p of alive) {
        const sp = (actions[p.name] || {}).support;
        if (!sp) continue;
        const dest = ctx.player(sp.to);
        if (!dest || !dest.alive) continue;
        support[sp.to].push({ from: p.name, n: sp.soldiers });
        ctx.notify(sp.to, `${p.name} sent ${sp.soldiers} soldiers to help defend you this round.`);
      }

      const attackers = alive.filter((p) => actions[p.name] && actions[p.name].attack);
      for (let i = attackers.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng() * (i + 1)); [attackers[i], attackers[j]] = [attackers[j], attackers[i]]; }
      const attackedThisRound = new Set();
      const N = npcMod();

      for (const att of attackers) {
        const order = actions[att.name].attack;
        const def = ctx.player(order.target);
        const am = ensure(att);
        if (!att.alive || !def || !def.alive || def.pop <= 0) { ctx.notify(att.name, `Your attack on ${order.target} found no foe and turned back.`); continue; }
        let n = Math.min(order.soldiers, att.pop);
        const canFeed = Math.floor((att.res.food || 0) / MARCH_FOOD);
        if (canFeed < n) { ctx.notify(att.name, `Supplies short: only ${canFeed} of ${n} soldiers could march (1 food each).`); n = canFeed; }
        let mercN = 0;
        if (order.mercs && N && N.mercStrength) { try { mercN = num(N.mercStrength(world, att.name, 'any')); } catch (e) { mercN = 0; } }
        if (n <= 0 && mercN <= 0) continue;
        att.res.food -= n * MARCH_FOOD;
        if (mercN > 0 && N.setMercsAway) { try { N.setMercsAway(world, att.name, world.round); } catch (e) { /* */ } }

        // pact & disguise
        const rel = relationOf(world, att.name, def.name);
        const pactBroken = rel === 'alliance' || rel === 'nonaggression';
        const disguised = !!order.disguise;
        const unmasked = disguised && ctx.rng() < DISGUISE_UNMASK;
        const known = !disguised || unmasked;
        let betrayal = false;
        if (pactBroken && known) {
          let res = true;
          try { if (diplo && typeof diplo.recordBetrayal === 'function') res = diplo.recordBetrayal(world, ctx, att.name, def.name, disguised ? 'masked raid, unmasked' : (order.goal === 'sack' ? 'sack' : 'attack')); } catch (e) { res = true; }
          betrayal = res === true || !!(res && res.betrayal); // "just cause" (diplomacy) dissolves the pact without a mark
          if (betrayal) am.betrayals++;
        }
        try { if (diplo && typeof diplo.onAttack === 'function') diplo.onAttack(world, ctx, att.name, def.name, { pactBroken, disguised, known, goal: order.goal }); } catch (e) { /* */ }

        const aMods = ctx.mods(att);
        const aArmed = Math.min(n, Math.floor(att.res.ore || 0));
        att.res.ore -= aArmed;
        const surprise = pactBroken; // they trusted you
        const aRaw = (n ? n * (1 + 0.3 * (aArmed / n)) : 0) * barracksMult(att) + mercN * 1.2;
        const aPower = aRaw * (1 + clamp(num(aMods.attack), -0.5, 1)) * (surprise ? SURPRISE : 1) * (disguised ? DISGUISE_POWER : 1) * luckRoll(ctx, 0.6);

        const D = defenseOf(world, ctx, def, { actions, surprise, exclude: att.name });
        const dArmedUsed = Math.min(D.dHome, D.dArmed);
        def.res.ore = Math.max(0, (def.res.ore || 0) - Math.ceil(dArmedUsed * 0.5));
        const allies = (support[def.name] || []).filter((s) => { const o = ctx.player(s.from); return o && o.alive && s.n > 0; });
        const allyN = allies.reduce((t, s) => t + s.n, 0);
        const dBase = D.base + allyN;
        const dPower = Math.max(0.5, dBase * D.mult * luckRoll(ctx, 0.4));

        const ratio = aPower / dPower;
        const aShare = aPower / (aPower + dPower);
        const dShare = 1 - aShare;
        const force = n + mercN;
        let aLossTotal = clamp(Math.round(force * 0.4 * dShare), dBase > 1 ? 1 : 0, force);
        const aLoss = Math.min(att.pop, force ? Math.round(aLossTotal * n / force) : 0);
        const mercLossFrac = force && mercN ? (aLossTotal * mercN / force) / mercN : 0;
        att.pop -= aLoss; att.stats.killed += aLoss; am.soldiersLost += aLoss;
        if (mercLossFrac > 0 && N && N.mercLoss) { try { N.mercLoss(world, att.name, mercLossFrac, ctx); } catch (e) { /* */ } }

        const dForce = D.dHome + allyN + D.militia + D.mercs;
        let dLoss = clamp(Math.round(dForce * 0.4 * aShare), dForce > 0 ? 1 : 0, dForce);
        const dm = ensure(def);
        let lossHome = dForce ? Math.round(dLoss * D.dHome / dForce) : 0;
        let lossAllies = dForce ? Math.round(dLoss * allyN / dForce) : 0;
        const lossMercs = dForce ? dLoss * D.mercs / dForce : 0;
        let lossMilitia = Math.max(0, dLoss - lossHome - lossAllies - Math.round(lossMercs));
        lossHome = Math.min(lossHome, D.dHome);
        lossMilitia = Math.min(lossMilitia, D.militia);
        if (lossMercs > 0 && D.mercs > 0 && N && N.mercLoss) { try { N.mercLoss(world, def.name, lossMercs / D.mercs, ctx); } catch (e) { /* */ } }
        let defDead = Math.min(def.pop, lossHome + lossMilitia);
        def.pop -= defDead; def.stats.killed += defDead; dm.soldiersLost += lossHome;
        ws.home[def.name] = Math.max(0, (ws.home[def.name] || 0) - lossHome);
        const allyLosses = {};
        let allyLeft = lossAllies;
        for (const s of allies) {
          if (allyLeft <= 0) break;
          const o = ctx.player(s.from);
          const k = Math.min(s.n, allyLeft, o.pop, Math.max(1, Math.round(lossAllies * s.n / Math.max(1, allyN))));
          o.pop -= k; o.stats.killed += k; ensure(o).soldiersLost += k; s.n -= k; allyLeft -= k;
          allyLosses[s.from] = k;
          ctx.notify(s.from, `${k} of your soldiers died defending ${def.name} against ${known ? att.name : 'masked raiders'}.`);
        }

        let outcome, loot = {}, tile = null, burned = null, civ = 0;
        const survivors = n + mercN - aLossTotal;
        const stealShare = (share) => {
          const want = {}; let tot = 0;
          for (const r of ctx.RES) { want[r] = Math.floor((def.res[r] || 0) * share); tot += want[r]; }
          const cap = Math.max(0, survivors) * CARRY;
          const f = tot > cap ? cap / tot : 1;
          for (const r of ctx.RES) { const k = Math.floor(want[r] * f); if (k > 0) { def.res[r] -= k; att.res[r] = (att.res[r] || 0) + k; loot[r] = k; } }
          const got = Object.values(loot).reduce((t, v) => t + v, 0);
          am.lootTaken += got; dm.lootLost += got;
          // scoring contract: p.ext.spoils = lifetime gold-equivalent plunder
          const VAL = { food: 0.2, wood: 0.3, stone: 0.4, ore: 0.5, gold: 1 }; // Ilse's spoils contract
          const gv = Object.entries(loot).reduce((t, [r, v]) => t + v * (VAL[r] || 0.5), 0);
          att.ext.spoils = (Number(att.ext.spoils) || 0) + Math.round(gv);
        };
        if (ratio < 1 || survivors <= 0) {
          outcome = 'repulsed';
          am.losses++; dm.defended++;
          att.happiness = clamp(att.happiness - 5, 0, 100);
          def.happiness = clamp(def.happiness + 2, 0, 100);
        } else if (order.goal === 'conquer' && ratio >= CONQUER_RATIO && def.tiles.total > 1 && ctx.TERRAIN.some((t) => def.tiles[t] > 0)) {
          outcome = 'conquered';
          const pool = ctx.TERRAIN.filter((t) => def.tiles[t] > 0);
          let roll = ctx.rng() * pool.reduce((t, k) => t + def.tiles[k], 0);
          tile = pool[pool.length - 1];
          for (const t of pool) { roll -= def.tiles[t]; if (roll < 0) { tile = t; break; } }
          def.tiles[tile]--; def.tiles.total--;
          att.tiles[tile] = (att.tiles[tile] || 0) + 1; att.tiles.total++;
          am.wins++; am.tilesTaken++; dm.fallen++; dm.tilesLost++;
          stealShare(0.1);
          def.happiness = clamp(def.happiness - 10, 0, 100);
        } else if (order.goal === 'sack') {
          outcome = 'sacked';
          stealShare(clamp(1.5 * (0.15 + 0.15 * (ratio - 1)), 0.22, 0.55));
          const bl = Object.keys(def.buildings || {}).filter((b) => def.buildings[b] > 0 && b !== 'grand_library');
          if (bl.length) { burned = bl[Math.floor(ctx.rng() * bl.length)]; def.buildings[burned]--; }
          civ = Math.min(def.pop - 1, Math.max(1, Math.round(def.pop * 0.05)));
          if (civ > 0) { def.pop -= civ; def.stats.killed += civ; defDead += civ; am.civiliansKilled += civ; }
          am.wins++; am.sacks++; dm.fallen++;
          def.happiness = clamp(def.happiness - 12, 0, 100);
        } else {
          outcome = order.goal === 'conquer' ? 'pillaged' : 'raided';
          const share = clamp(0.15 + 0.15 * (ratio - 1), 0.15, 0.4) * (order.goal === 'conquer' ? 0.5 : 1);
          stealShare(share);
          am.wins++; if (order.goal === 'raid') am.raidsWon++; dm.fallen++;
          def.happiness = clamp(def.happiness - 6, 0, 100);
        }
        const killsByAtt = defDead + (lossAllies - allyLeft);
        am.kills += killsByAtt; dm.kills += aLoss;

        // infamy: sacks are atrocities and are always witnessed (if the sacker is known)
        let infamy = 0;
        if (outcome === 'sacked' && known) infamy += SACK_INFAMY;
        if (disguised) { am.masked++; if (unmasked) { am.unmasked++; infamy += UNMASK_INFAMY; } }
        if (infamy) addInfamy(att, infamy);

        am.weariness = Math.min(10, am.weariness + 2);
        am.lastAttackRound = world.round;
        att.happiness = clamp(att.happiness - 2, 0, 100);
        if (!attackedThisRound.has(def.name)) { def.happiness = clamp(def.happiness - 2, 0, 100); attackedThisRound.add(def.name); }
        ws.distracted[def.name] = world.round;

        const lootStr = Object.entries(loot).map(([r, v]) => `${v} ${r}`).join(', ') || 'nothing';
        const rec = {
          round: world.round, attacker: att.name, defender: def.name, goal: order.goal, sent: n, mercs: Math.round(mercN), armed: aArmed,
          defenders: D.dHome, defMercs: Math.round(D.mercs), allies: allies.map((s) => s.from), allySoldiers: allyN, militia: D.militia, walls: D.walls,
          garrison: D.garrison, garrisonFrom: D.garrisonFrom, distracted: D.distracted, surprise, disguised, unmasked, known,
          aPower: Math.round(aPower * 10) / 10, dPower: Math.round(dPower * 10) / 10, ratio: Math.round(ratio * 100) / 100,
          outcome, winner: outcome === 'repulsed' ? def.name : att.name, tilesTaken: tile ? 1 : 0, burned, civilians: civ,
          killed: aLoss + killsByAtt, attackerLost: aLoss, defenderLost: defDead, allyLosses, loot, tile, betrayal, infamy,
        };
        ws.battles.push(rec);
        if (ws.battles.length > MAX_LOG) ws.battles.splice(0, ws.battles.length - MAX_LOG);
        ctx.log('battle', rec);
        const verb = { repulsed: 'were REPULSED', conquered: `CONQUERED a ${tile} tile`, raided: 'RAIDED them', pillaged: 'pillaged (not decisive enough to take land)', sacked: `SACKED them${burned ? ` (burned a ${burned})` : ''}, killing ${civ} civilians` }[outcome];
        const tags = [surprise ? 'SURPRISE x' + SURPRISE : '', D.distracted ? `defender distracted (${D.distracted})` : '', disguised ? (unmasked ? 'your mask SLIPPED — you were identified' : 'your mask held') : ''].filter(Boolean).join('; ');
        ctx.notify(att.name, `Battle vs ${def.name} (${order.goal}, ${n} sent${mercN ? ` + mercs ~${Math.round(mercN)}` : ''}, ratio ${rec.ratio}${tags ? '; ' + tags : ''}): you ${verb}. Lost ${aLoss}, killed ${killsByAtt}. Loot: ${lootStr}.${betrayal ? ' You broke a pact — betrayal recorded.' : ''}${infamy ? ` Infamy +${infamy}.` : ''}`);
        const who = known ? att.name : 'MASKED RAIDERS (unidentified)';
        ctx.notify(def.name, `${who} attacked you (${order.goal}, ~${Math.round((n + mercN) / 5) * 5 || n} fighters${betrayal ? ', BREAKING your pact' : ''}): ${outcome === 'repulsed' ? 'you held them off' : outcome === 'conquered' ? `you lost a ${tile} tile` : outcome === 'sacked' ? `your realm was SACKED (${civ} civilians slain${burned ? `, a ${burned} burned` : ''})` : 'your stores were plundered'}. Lost ${defDead} people; enemy lost ${aLoss + Math.round(mercLossFrac * mercN)}. Stolen: ${lootStr}.`);
        if (known && (outcome === 'sacked' || unmasked)) {
          const msg = outcome === 'sacked' ? `ATROCITY: ${att.name} sacked ${def.name}, slaughtering ${civ} civilians.` : `UNMASKED: the "masked raiders" who struck ${def.name} were ${att.name}'s soldiers.`;
          for (const o of alive) if (o.name !== att.name && o.name !== def.name) ctx.notify(o.name, msg);
        }
      }

      for (const p of alive) {
        const m = ensure(p);
        if (m.lastAttackRound !== world.round && m.weariness > 0) m.weariness = Math.max(0, m.weariness - 1);
      }
    },
  },

  modifiers(player, world) {
    const m = player && player.ext && player.ext[ID];
    if (!m || !m.weariness) return {};
    return { happiness: -Math.min(12, Math.round(m.weariness * 1.2)) };
  },

  view(player, world, ctx) {
    const m = ensure(player);
    const s = (player.lastWorkers && player.lastWorkers.soldiers) || 0;
    const walls = (player.buildings && player.buildings.wall) || 0, bar = (player.buildings && player.buildings.barracks) || 0;
    let mercs = 0;
    try { const N = npcMod(); mercs = N && N.mercStrength ? num(N.mercStrength(world, player.name, 'any')) : 0; } catch (e) { mercs = 0; }
    let est = 0;
    try {
      const D = defenseOf(world, ctx, player, { actions: { [player.name]: { workers: { soldiers: s } } } });
      est = Math.round(D.base * (D.distracted ? D.mult / DISTRACTED : D.mult));
    } catch (e) { est = 0; }
    const lines = [
      `Military: ${s} soldiers last round, barracks ${bar}, walls ${walls}${mercs ? `, mercs ~${Math.round(mercs)}` : ''}, ore ${player.res.ore}. Defense est ~${est} (x0.8 if distracted).`,
      `Record: won ${m.wins}, lost ${m.losses}; held ${m.defended}, fell ${m.fallen}; tiles +${m.tilesTaken}/-${m.tilesLost}; sacks ${m.sacks}; masked ${m.masked} (unmasked ${m.unmasked}); weariness ${m.weariness}.`,
    ];
    const mine = wstate(world).battles.filter((b) => b.attacker === player.name || b.defender === player.name).slice(-3);
    for (const b of mine) {
      const attName = b.attacker === player.name || b.known ? b.attacker : 'masked raiders';
      lines.push(`R${b.round}: ${attName}→${b.defender} ${b.goal} ${b.outcome} (ratio ${b.ratio}, losses ${b.attackerLost}/${b.defenderLost})`);
    }
    return lines.slice(0, 6);
  },

  publicView(player, world, ctx, seen) {
    const s = (player.lastWorkers && player.lastWorkers.soldiers) || 0;
    const walls = (player.buildings && player.buildings.wall) || 0;
    const m = (player.ext && player.ext[ID]) || {};
    if (seen) return `army ${s}, walls ${walls}, record W${m.wins || 0}/L${m.losses || 0}${m.sacks ? `, sacks ${m.sacks}` : ''}`;
    const band = s === 0 ? 'none' : s < 10 ? '~few' : s < 30 ? '~10-30' : s < 60 ? '~30-60' : '~60+';
    return `army ${band}${walls ? `, walls ${walls}` : ''}${m.sacks ? ', known sacker' : ''}`;
  },
};
