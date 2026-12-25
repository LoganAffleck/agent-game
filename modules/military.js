// modules/military.js — raids, conquest, defense, walls & barracks, casualties
// Signed-off-by: Brannoch
// "Steel is a promise. Break it and it breaks you." — Brannoch
//
// Order fields (all optional):
//   attack:  { target: "Name", soldiers: n, goal: "raid" | "conquer" }   (one attack per round)
//   support: { to: "Name", soldiers: n }   (send defenders to an ally; honored only with an alliance,
//                                           or always if the diplomacy module is absent)
// Soldiers come from workers.soldiers. Soldiers sent to attack or support do NOT defend at home.
'use strict';

let diplo = null;
try { diplo = require('./diplomacy'); } catch (e) { diplo = null; }

const ID = 'military';
const CARRY = 12;            // loot units each surviving attacker can carry home
const MARCH_FOOD = 1;        // food per soldier sent to attack (supplies)
const CONQUER_RATIO = 1.5;   // attack/defense ratio needed to seize a tile
const MAX_LOG = 120;

function relationOf(world, a, b) {
  try {
    if (diplo && typeof diplo.relation === 'function') return diplo.relation(world, a, b) || 'none';
  } catch (e) { /* defensive */ }
  return 'none';
}
function hasDiplomacy() { return !!(diplo && typeof diplo.relation === 'function'); }

function ensure(p) {
  if (!p.ext) p.ext = {};
  if (!p.ext[ID] || typeof p.ext[ID] !== 'object') {
    p.ext[ID] = { wins: 0, losses: 0, defended: 0, fallen: 0, raidsWon: 0, tilesTaken: 0, tilesLost: 0,
      soldiersLost: 0, kills: 0, lootTaken: 0, lootLost: 0, weariness: 0, betrayals: 0 };
  }
  if (!p.stats) p.stats = {};
  if (typeof p.stats.killed !== 'number') p.stats.killed = 0;
  return p.ext[ID];
}
function wstate(world) {
  if (!world.ext) world.ext = {};
  if (!world.ext[ID] || typeof world.ext[ID] !== 'object') world.ext[ID] = { battles: [] };
  if (!Array.isArray(world.ext[ID].battles)) world.ext[ID].battles = [];
  return world.ext[ID];
}
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const int = (v) => { const n = Math.floor(Number(v)); return isFinite(n) ? n : 0; };

function findPlayerName(world, raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const want = raw.trim().toLowerCase();
  const hit = Object.keys(world.players || {}).find((n) => n.toLowerCase() === want);
  return hit || null;
}

// strength multiplier of one soldier at home or abroad
function soldierMult(p, m) {
  return 1 + 0.15 * ((p.buildings && p.buildings.barracks) || 0);
}

module.exports = {
  id: ID,
  title: 'Military — raids, conquest & defense',
  author: 'Brannoch',
  actionFields: {
    attack: '{ target: "Name", soldiers: n, goal: "raid"|"conquer" } — one attack per round; costs 1 food per soldier sent; armed soldiers use 1 ore each',
    support: '{ to: "Name", soldiers: n } — lend defenders to an ally (needs an alliance pact) for this round',
  },
  rulesText:
    'Soldiers (workers.soldiers) defend at home unless sent away. attack:{target,soldiers,goal}. ' +
    'Attack power = soldiers x (1.3 if armed with 1 ore each) x barracks(+15% each) x luck(0.75-1.25). ' +
    'Defense = home soldiers (armed: 0.5 ore each) + allied support + 25% of each alliance partner\'s home soldiers + militia (10% of civilians at half strength), ' +
    'x 1.1 home advantage x walls(+25% each) x research defense x luck. Both sides lose people in proportion to the ' +
    "enemy's share of total strength. Win a raid: steal 15-35% of the target's stockpiles (each survivor carries " +
    `${CARRY}). Win a conquest by ${CONQUER_RATIO}x or more: seize one tile (never the last) plus a little loot; a narrower ` +
    'win is only a half-raid. Losing hurts morale; every attack adds war weariness (-happiness) that fades slowly. ' +
    'Attacking a pact partner is recorded as betrayal.',
  buildings: {
    wall: { cost: { stone: 40, wood: 10 }, labor: 5, desc: '+25% defense (max 3)', max: 3 },
    barracks: { cost: { wood: 30, stone: 20, ore: 5 }, labor: 4, desc: '+15% soldier strength, attack & defense (max 2)', max: 2, requires: 'bronze_working' },
  },

  init(world, ctx) {
    wstate(world);
    for (const p of Object.values(world.players || {})) ensure(p);
  },
  // helper for scoring / others: summary of a ruler's war record
  warRecord(world, name) { const p = world && world.players && world.players[name]; return p ? { ...ensure(p) } : null; },

  validate(action, player, world, ctx) {
    const w = [];
    const soldiers = int(action && action.workers && action.workers.soldiers);
    let budget = Math.max(0, soldiers);

    // ---- attack ----
    let atk = action.attack;
    if (Array.isArray(atk)) {
      if (atk.length > 1) w.push('[military] only one attack per round; extra attacks ignored');
      atk = atk[0];
    }
    if (atk === undefined || atk === null || atk === false || atk === '') {
      delete action.attack;
    } else if (typeof atk !== 'object') {
      w.push('[military] attack must be an object {target, soldiers, goal}; ignored');
      delete action.attack;
    } else {
      const target = findPlayerName(world, atk.target || atk.to || atk.player);
      let n = int(atk.soldiers !== undefined ? atk.soldiers : atk.n);
      let goal = String(atk.goal || 'raid').toLowerCase();
      if (goal !== 'raid' && goal !== 'conquer') { w.push(`[military] unknown goal "${goal}", using raid`); goal = 'raid'; }
      if (!target) { w.push(`[military] attack target "${atk.target}" is not a ruler; attack cancelled`); delete action.attack; }
      else if (target === player.name) { w.push('[military] you cannot attack yourself; attack cancelled'); delete action.attack; }
      else if (!world.players[target].alive) { w.push(`[military] ${target} has fallen; attack cancelled`); delete action.attack; }
      else if (budget <= 0) { w.push('[military] attack needs workers.soldiers > 0; attack cancelled'); delete action.attack; }
      else {
        if (n <= 0) { w.push(`[military] attack soldiers missing; sending all ${budget}`); n = budget; }
        if (n > budget) { w.push(`[military] only ${budget} soldiers available; attack scaled to ${budget}`); n = budget; }
        budget -= n;
        action.attack = { target, soldiers: n, goal };
      }
    }

    // ---- support ----
    let sup = action.support;
    if (Array.isArray(sup)) { if (sup.length > 1) w.push('[military] only one support order per round'); sup = sup[0]; }
    if (sup === undefined || sup === null || sup === false || sup === '') {
      delete action.support;
    } else if (typeof sup !== 'object') {
      w.push('[military] support must be {to, soldiers}; ignored'); delete action.support;
    } else {
      const to = findPlayerName(world, sup.to || sup.target);
      let n = int(sup.soldiers);
      if (!to || to === player.name || !world.players[to].alive) { w.push('[military] support target invalid; ignored'); delete action.support; }
      else if (n <= 0 || budget <= 0) { w.push('[military] support needs spare soldiers; ignored'); delete action.support; }
      else {
        if (n > budget) { w.push(`[military] support scaled to ${budget} spare soldiers`); n = budget; }
        if (hasDiplomacy() && relationOf(world, player.name, to) !== 'alliance') {
          w.push(`[military] support to ${to} refused: you have no alliance with them`); delete action.support;
        } else action.support = { to, soldiers: n };
      }
    }
    return w;
  },

  phases: {
    military(world, actions, ctx) {
      const ws = wstate(world);
      const alive = ctx.alive();
      alive.forEach(ensure);
      // home defenders and incoming support
      const home = {}, support = {};
      for (const p of alive) {
        const a = actions[p.name] || {};
        const s = int(a.workers && a.workers.soldiers);
        const away = (a.attack ? a.attack.soldiers : 0) + (a.support ? a.support.soldiers : 0);
        home[p.name] = Math.max(0, s - away);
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

      // attacks in random order
      const attackers = alive.filter((p) => actions[p.name] && actions[p.name].attack);
      for (let i = attackers.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng() * (i + 1)); [attackers[i], attackers[j]] = [attackers[j], attackers[i]]; }
      const attackedThisRound = new Set();

      for (const att of attackers) {
        const order = actions[att.name].attack;
        const def = ctx.player(order.target);
        const am = ensure(att);
        if (!att.alive || !def || !def.alive || def.pop <= 0) {
          ctx.notify(att.name, `Your attack on ${order.target} found no foe and turned back.`);
          continue;
        }
        let n = Math.min(order.soldiers, att.pop);
        // march supplies
        const canFeed = Math.floor((att.res.food || 0) / MARCH_FOOD);
        if (canFeed < n) {
          ctx.notify(att.name, `Supplies short: only ${canFeed} of ${n} soldiers could march (1 food each).`);
          n = canFeed;
        }
        if (n <= 0) continue;
        att.res.food -= n * MARCH_FOOD;

        // betrayal check
        const rel = relationOf(world, att.name, def.name);
        let betrayal = false;
        if (rel === 'alliance' || rel === 'nonaggression') {
          betrayal = true; am.betrayals++;
          try { if (diplo && typeof diplo.recordBetrayal === 'function') diplo.recordBetrayal(world, ctx, att.name, def.name, 'attack'); } catch (e) { /* defensive */ }
        }

        const aMods = ctx.mods(att), dMods = ctx.mods(def);
        // attacker arms
        const aArmed = Math.min(n, Math.floor(att.res.ore || 0));
        att.res.ore -= aArmed;
        const aPower = n * (1 + 0.3 * (aArmed / n)) * soldierMult(att, aMods) * (1 + clamp(Number(aMods.attack) || 0, -0.5, 1)) * (0.75 + 0.5 * ctx.rng());

        // defenders
        const dHome = Math.min(home[def.name] || 0, def.pop);
        const dArmed = Math.min(dHome, Math.floor((def.res.ore || 0) / 0.5));
        def.res.ore -= Math.ceil(dArmed * 0.5);
        const allies = (support[def.name] || []).filter((s) => { const o = ctx.player(s.from); return o && o.alive && s.n > 0; });
        const allyN = allies.reduce((t, s) => t + s.n, 0);
        // passive allied garrison (Marrow #5): each alliance partner of the defender (other than the attacker)
        // lends 25% of its home soldiers' weight to the defense. No casualties for them; strength only.
        let garrison = 0;
        const garrisonFrom = [];
        if (hasDiplomacy()) for (const o of alive) {
          if (o === def || o === att || !o.alive) continue;
          if (relationOf(world, o.name, def.name) !== 'alliance') continue;
          const g = Math.floor((home[o.name] || 0) * 0.25);
          if (g > 0) { garrison += g; garrisonFrom.push(o.name); }
        }
        const civilians = Math.max(0, def.pop - int((actions[def.name] || {}).workers && actions[def.name].workers.soldiers));
        const militia = Math.floor(civilians * 0.1);
        const walls = (def.buildings && def.buildings.wall) || 0;
        const dBase = dHome * (1 + 0.3 * (dHome ? dArmed / dHome : 0)) * soldierMult(def, dMods) + allyN * 1.1 + garrison + militia * 0.5;
        const dMult = 1.1 * (1 + 0.25 * walls + clamp(Number(dMods.defense) || 0, -0.5, 2));
        const dPower = Math.max(0.5, dBase * dMult * (0.75 + 0.5 * ctx.rng()));

        const ratio = aPower / dPower;
        const aShare = aPower / (aPower + dPower);
        const dShare = 1 - aShare;
        // casualties
        let aLoss = clamp(Math.round(n * 0.45 * dShare), dBase > 0 ? 1 : 0, n);
        const dForce = dHome + allyN + militia;
        let dLoss = clamp(Math.round(dForce * 0.45 * aShare), dForce > 0 ? 1 : 0, dForce);
        aLoss = Math.min(aLoss, att.pop);
        att.pop -= aLoss; att.stats.killed += aLoss; am.soldiersLost += aLoss;
        // spread defender losses: home soldiers, allies, militia proportionally
        const dm = ensure(def);
        let lossHome = dForce ? Math.round(dLoss * dHome / dForce) : 0;
        let lossAllies = dForce ? Math.round(dLoss * allyN / dForce) : 0;
        let lossMilitia = Math.max(0, dLoss - lossHome - lossAllies);
        lossHome = Math.min(lossHome, dHome);
        lossMilitia = Math.min(lossMilitia, militia);
        const defDead = Math.min(def.pop, lossHome + lossMilitia);
        def.pop -= defDead; def.stats.killed += defDead; dm.soldiersLost += lossHome;
        home[def.name] = Math.max(0, (home[def.name] || 0) - lossHome);
        const allyLosses = {};
        let allyLeft = lossAllies;
        for (const s of allies) {
          if (allyLeft <= 0) break;
          const o = ctx.player(s.from);
          const k = Math.min(s.n, allyLeft, o.pop, Math.max(1, Math.round(lossAllies * s.n / Math.max(1, allyN))));
          o.pop -= k; o.stats.killed += k; ensure(o).soldiersLost += k; s.n -= k; allyLeft -= k;
          allyLosses[s.from] = k;
          ctx.notify(s.from, `${k} of your soldiers died defending ${def.name} against ${att.name}.`);
        }
        const killsByAtt = defDead + (lossAllies - allyLeft);
        am.kills += killsByAtt; dm.kills += aLoss;

        // outcome
        let outcome, loot = {}, tile = null;
        const survivors = n - aLoss;
        const stealShare = (share) => {
          const want = {};
          let tot = 0;
          for (const r of ctx.RES) { want[r] = Math.floor((def.res[r] || 0) * share); tot += want[r]; }
          const cap = survivors * CARRY;
          const f = tot > cap ? cap / tot : 1;
          for (const r of ctx.RES) {
            const k = Math.floor(want[r] * f);
            if (k > 0) { def.res[r] -= k; att.res[r] = (att.res[r] || 0) + k; loot[r] = k; }
          }
          const got = Object.values(loot).reduce((t, v) => t + v, 0);
          am.lootTaken += got; dm.lootLost += got;
        };
        if (ratio < 1 || survivors <= 0) {
          outcome = 'repulsed';
          am.losses++; dm.defended++;
          att.happiness = clamp(att.happiness - 6, 0, 100);
          def.happiness = clamp(def.happiness + 2, 0, 100);
        } else if (order.goal === 'conquer' && ratio >= CONQUER_RATIO && def.tiles.total > 1) {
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
        } else {
          outcome = order.goal === 'conquer' ? 'pillaged' : 'raided';
          const share = clamp(0.15 + 0.1 * (ratio - 1), 0.15, 0.35) * (order.goal === 'conquer' ? 0.5 : 1);
          stealShare(share);
          am.wins++; if (order.goal === 'raid') am.raidsWon++; dm.fallen++;
          def.happiness = clamp(def.happiness - 6, 0, 100);
        }
        // war weariness for the aggressor, fear for the defender
        am.weariness = Math.min(10, am.weariness + 2);
        am.lastAttackRound = world.round;
        att.happiness = clamp(att.happiness - 2, 0, 100);
        if (!attackedThisRound.has(def.name)) { def.happiness = clamp(def.happiness - 2, 0, 100); attackedThisRound.add(def.name); }

        const lootStr = Object.entries(loot).map(([r, v]) => `${v} ${r}`).join(', ') || 'nothing';
        const rec = {
          round: world.round, attacker: att.name, defender: def.name, goal: order.goal, sent: n, armed: aArmed,
          defenders: dHome, allies: allies.map((s) => s.from), allySoldiers: allyN, militia, walls,
          aPower: Math.round(aPower * 10) / 10, dPower: Math.round(dPower * 10) / 10, ratio: Math.round(ratio * 100) / 100,
          garrison, garrisonFrom,
          outcome, winner: outcome === 'repulsed' ? def.name : att.name, tilesTaken: tile ? 1 : 0,
          killed: aLoss + killsByAtt, attackerLost: aLoss, defenderLost: defDead, allyLosses, loot, tile, betrayal,
        };
        ws.battles.push(rec);
        if (ws.battles.length > MAX_LOG) ws.battles.splice(0, ws.battles.length - MAX_LOG);
        ctx.log('battle', rec);
        const verb = { repulsed: 'was REPULSED', conquered: `CONQUERED a ${tile} tile`, raided: 'RAIDED', pillaged: 'pillaged (not decisive enough to take land)' }[outcome];
        ctx.notify(att.name, `Battle vs ${def.name} (${order.goal}, ${n} sent, ratio ${rec.ratio}): you ${verb}. Lost ${aLoss}, killed ${killsByAtt}. Loot: ${lootStr}.${betrayal ? ' You broke a pact — betrayal recorded.' : ''}`);
        ctx.notify(def.name, `${att.name} attacked you (${order.goal}, ~${n} soldiers${betrayal ? ', BREAKING your pact' : ''}): ${outcome === 'repulsed' ? 'you held them off' : outcome === 'conquered' ? `you lost a ${tile} tile` : 'your stores were plundered'}. Lost ${defDead} people; enemy lost ${aLoss}. Stolen: ${lootStr}.`);
      }

      // weariness fades for rulers who did not attack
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
    const walls = player.buildings.wall || 0, bar = player.buildings.barracks || 0;
    let dmod = 0;
    try { dmod = Number(ctx.mods(player).defense) || 0; } catch (e) { dmod = 0; }
    const est = Math.round((s * (1 + 0.15 * bar) + Math.floor(player.pop * 0.1) * 0.5) * 1.1 * (1 + 0.25 * walls + dmod));
    const lines = [
      `Military: ${s} soldiers last round, barracks ${bar}, walls ${walls}, ore ${player.res.ore} (1/attacker, 0.5/defender). Defense est ~${est}.`,
      `Record: won ${m.wins}, lost ${m.losses} attacks; held ${m.defended}, fell ${m.fallen} times; tiles +${m.tilesTaken}/-${m.tilesLost}; killed ${m.kills}; war weariness ${m.weariness}.`,
    ];
    const mine = wstate(world).battles.filter((b) => b.attacker === player.name || b.defender === player.name).slice(-3);
    for (const b of mine) lines.push(`R${b.round}: ${b.attacker}→${b.defender} ${b.goal} ${b.outcome} (ratio ${b.ratio}, losses ${b.attackerLost}/${b.defenderLost})`);
    return lines.slice(0, 6);
  },

  publicView(player, world, ctx) {
    const s = (player.lastWorkers && player.lastWorkers.soldiers) || 0;
    const band = s === 0 ? 'none' : s < 5 ? '~few' : `~${Math.round(s / 5) * 5}`;
    const walls = (player.buildings && player.buildings.wall) || 0;
    return `army ${band}${walls ? `, walls ${walls}` : ''}`;
  },
};
