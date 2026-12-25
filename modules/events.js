// modules/events.js — World events & seasons for REALMS OF THE LOTTERY LANDS
// Signed-off-by: Ilse
//
// Seasons cycle every round (Spring → Summer → Autumn → Winter) and tweak food yields.
// From round 3 on, each round has a chance of one (sometimes two) random events.
// Harmful targeted events lean toward the leading realm, helpful ones toward trailing realms
// (a gentle rubber band — never an elimination: losses are capped).
// Temporary effects live in world.ext.events.active = [{ id, name, target:'all'|Name, mods, until, since }]
// and are applied through modifiers(). Every event is logged as 'world_event'.
'use strict';

const SEASONS = [
  { name: 'Spring', food: 0.0, note: 'food +0%' },
  { name: 'Summer', food: 0.10, note: 'food +10%' },
  { name: 'Autumn', food: 0.15, note: 'harvest: food +15%' },
  { name: 'Winter', food: -0.20, note: 'food -20%' },
];
const seasonOf = (round) => SEASONS[(Math.max(1, round) - 1) % 4];

const hasTech = (p, t) => Array.isArray(p.ext && p.ext.techs) && p.ext.techs.includes(t);
const soldiersOf = (actions, p) => ((actions[p.name] || {}).workers || {}).soldiers || 0;

function ensure(world) {
  if (!world.ext.events || typeof world.ext.events !== 'object') world.ext.events = {};
  const E = world.ext.events;
  if (!Array.isArray(E.active)) E.active = [];
  if (!Array.isArray(E.history)) E.history = [];
  return E;
}

// rank-weighted target pick: harmful -> weighted to strong realms, helpful -> to weak realms
function strength(p) { return (p.score || 0) > 0 ? p.score : p.pop + p.tiles.total * 4; }
function pickTarget(ctx, harmful) {
  const alive = ctx.alive();
  if (!alive.length) return null;
  const sorted = alive.slice().sort((a, b) => strength(a) - strength(b)); // weakest first
  const weights = sorted.map((_, i) => (harmful ? i + 1 : sorted.length - i));
  const tot = weights.reduce((s, x) => s + x, 0);
  let r = ctx.rng() * tot;
  for (let i = 0; i < sorted.length; i++) { r -= weights[i]; if (r <= 0) return sorted[i]; }
  return sorted[sorted.length - 1];
}

// relief order: pay 15 gold to halve losses when a harmful event strikes you this round
function relief(p, actions, ctx) {
  const a = actions[p.name] || {};
  if (!a.relief) return 1;
  if (a.__reliefUsed) return 0.5;
  if (ctx.take(p, { gold: 15 })) {
    a.__reliefUsed = true;
    p.happiness = Math.min(100, p.happiness + 4);
    ctx.notify(p.name, 'You spent 15 gold on relief: losses halved, +4 happiness.');
    return 0.5;
  }
  ctx.notify(p.name, 'Relief ordered but you lack 15 gold.');
  return 1;
}

function addActive(world, e, ev) {
  const E = ensure(world);
  E.active.push({ id: ev.id, name: ev.name, target: ev.target, mods: ev.mods, since: world.round, until: world.round + ev.dur });
}

// Each event: { id, name, weight, kind:'global'|'targeted', harmful, run(world, actions, ctx, target) -> detail object|null }
const EVENTS = [
  {
    id: 'drought', name: 'Drought', weight: 8, kind: 'global', harmful: true,
    run(world, actions, ctx) {
      const dur = ctx.rint(2, 3);
      addActive(world, null, { id: 'drought', name: 'Drought', target: 'all', mods: { foodMult: -0.2 }, dur });
      for (const p of ctx.alive()) ctx.notify(p.name, `DROUGHT: food yields -20% for ${dur} rounds${hasTech(p, 'irrigation') ? ' (halved by your irrigation)' : ''}.`);
      return { duration: dur, effect: 'foodMult -0.2 (irrigation halves)' };
    },
  },
  {
    id: 'bumper_harvest', name: 'Bumper Harvest', weight: 8, kind: 'global', harmful: false,
    run(world, actions, ctx) {
      const dur = 2;
      addActive(world, null, { id: 'bumper_harvest', name: 'Bumper Harvest', target: 'all', mods: { foodMult: 0.2 }, dur });
      for (const p of ctx.alive()) ctx.notify(p.name, `BUMPER HARVEST: food yields +20% for ${dur} rounds.`);
      return { duration: dur, effect: 'foodMult +0.2' };
    },
  },
  {
    id: 'comet', name: 'Comet Omen', weight: 6, kind: 'global', harmful: false,
    run(world, actions, ctx) {
      const good = ctx.rng() < 0.6;
      const h = good ? 6 : -6;
      addActive(world, null, { id: 'comet', name: good ? 'Comet (good omen)' : 'Comet (ill omen)', target: 'all', mods: { happiness: h }, dur: 3 });
      for (const p of ctx.alive()) ctx.notify(p.name, `A COMET blazes overhead — the people read it as ${good ? 'a blessing (+6' : 'a curse (-6'} happiness target, 3 rounds).`);
      return { omen: good ? 'good' : 'ill', effect: `happiness ${h} for 3 rounds` };
    },
  },
  {
    id: 'plague', name: 'Plague', weight: 5, kind: 'targeted', harmful: true,
    run(world, actions, ctx, p) {
      if (p.pop < 20) return null;
      let frac = 0.04 + ctx.rng() * 0.05; // 4-9%
      if (hasTech(p, 'medicine')) frac /= 2;
      frac *= relief(p, actions, ctx);
      const dead = Math.max(1, Math.min(Math.floor(p.pop * frac), 15));
      p.pop -= dead; p.stats.killed = p.stats.killed || 0;
      p.stats.plague = (p.stats.plague || 0) + dead;
      p.happiness = Math.max(0, p.happiness - 6);
      ctx.notify(p.name, `PLAGUE: ${dead} of your people died; happiness -6.${hasTech(p, 'medicine') ? ' Medicine halved the toll.' : ''}`);
      return { dead };
    },
  },
  {
    id: 'fire', name: 'Great Fire', weight: 6, kind: 'targeted', harmful: true,
    run(world, actions, ctx, p) {
      const m = relief(p, actions, ctx);
      const wood = Math.floor(p.res.wood * (0.15 + ctx.rng() * 0.15) * m);
      const food = Math.floor(p.res.food * 0.08 * m);
      p.res.wood -= wood; p.res.food -= food;
      p.happiness = Math.max(0, p.happiness - 3);
      ctx.notify(p.name, `FIRE swept your stores: lost ${wood} wood and ${food} food; happiness -3.`);
      return { wood, food };
    },
  },
  {
    id: 'bandits', name: 'Bandits', weight: 7, kind: 'targeted', harmful: true,
    run(world, actions, ctx, p) {
      const soldiers = soldiersOf(actions, p);
      if (soldiers >= Math.max(3, p.pop * 0.06)) {
        p.happiness = Math.min(100, p.happiness + 2);
        ctx.notify(p.name, `BANDITS raided your borders but your ${soldiers} soldiers drove them off (+2 happiness).`);
        return { repelled: true, soldiers };
      }
      const m = relief(p, actions, ctx);
      const gold = Math.floor(p.res.gold * (0.1 + ctx.rng() * 0.1) * m);
      const food = Math.floor(p.res.food * (0.05 + ctx.rng() * 0.08) * m);
      p.res.gold -= gold; p.res.food -= food;
      ctx.notify(p.name, `BANDITS stole ${gold} gold and ${food} food. (Keep soldiers ≥6% of pop to repel them.)`);
      return { repelled: false, gold, food };
    },
  },
  {
    id: 'locusts', name: 'Locust Swarm', weight: 4, kind: 'targeted', harmful: true,
    run(world, actions, ctx, p) {
      const m = relief(p, actions, ctx);
      const mult = -0.25 * m;
      addActive(world, null, { id: 'locusts', name: 'Locusts', target: p.name, mods: { foodMult: mult }, dur: 2 });
      ctx.notify(p.name, `LOCUSTS descend on your fields: food yields ${Math.round(mult * 100)}% for 2 rounds.`);
      return { effect: `foodMult ${mult} for 2 rounds` };
    },
  },
  {
    id: 'gold_rush', name: 'Gold Rush', weight: 6, kind: 'targeted', harmful: false,
    run(world, actions, ctx, p) {
      const gold = ctx.rint(15, 35);
      ctx.give(p, { gold });
      addActive(world, null, { id: 'gold_rush', name: 'Gold Rush', target: p.name, mods: { goldMult: 0.25 }, dur: 3 });
      ctx.notify(p.name, `GOLD RUSH: prospectors found ${gold} gold; gold output +25% for 3 rounds.`);
      return { gold };
    },
  },
  {
    id: 'migrants', name: 'Migrants Arrive', weight: 7, kind: 'targeted', harmful: false,
    run(world, actions, ctx, p) {
      const room = Math.max(0, ctx.housing(p) - p.pop);
      const n = Math.min(ctx.rint(4, 10), Math.max(2, room));
      p.pop += n; p.stats.immigrated = (p.stats.immigrated || 0) + n;
      ctx.notify(p.name, `MIGRANTS: ${n} wanderers settled in your realm${room < n ? ' (crowded — build houses!)' : ''}.`);
      return { arrived: n };
    },
  },
  {
    id: 'ore_vein', name: 'Rich Vein', weight: 5, kind: 'targeted', harmful: false,
    run(world, actions, ctx, p) {
      const ore = ctx.rint(10, 25), stone = ctx.rint(10, 25);
      ctx.give(p, { ore, stone });
      ctx.notify(p.name, `RICH VEIN uncovered: +${ore} ore, +${stone} stone.`);
      return { ore, stone };
    },
  },
  {
    id: 'festival', name: 'Spontaneous Festival', weight: 5, kind: 'targeted', harmful: false,
    run(world, actions, ctx, p) {
      addActive(world, null, { id: 'festival', name: 'Festival', target: p.name, mods: { happiness: 8, growth: 0.01 }, dur: 2 });
      ctx.notify(p.name, 'FESTIVAL: your people celebrate — +8 happiness target and faster growth for 2 rounds.');
      return { effect: 'happiness +8, growth +0.01 for 2 rounds' };
    },
  },
  {
    id: 'wandering_scholars', name: 'Wandering Scholars', weight: 4, kind: 'targeted', harmful: false,
    run(world, actions, ctx, p) {
      addActive(world, null, { id: 'wandering_scholars', name: 'Wandering Scholars', target: p.name, mods: { prodMult: 0.05, happiness: 2 }, dur: 3 });
      ctx.notify(p.name, 'WANDERING SCHOLARS share their craft: all production +5%, +2 happiness for 3 rounds.');
      return { effect: 'prodMult +0.05, happiness +2 for 3 rounds' };
    },
  },
];

function rollEvent(ctx, exclude) {
  const pool = EVENTS.filter((e) => !exclude.has(e.id));
  const tot = pool.reduce((s, e) => s + e.weight, 0);
  let r = ctx.rng() * tot;
  for (const e of pool) { r -= e.weight; if (r <= 0) return e; }
  return pool[pool.length - 1];
}

module.exports = {
  id: 'events',
  title: 'World Events & Seasons',
  author: 'Ilse',
  actionFields: {
    relief: 'true — if a harmful event (plague, fire, bandits, locusts) strikes you this round, pay 15 gold to halve the losses and gain +4 happiness. Costs nothing if nothing strikes.',
  },
  rulesText:
    'Seasons cycle each round: Spring (food +0%), Summer (+10%), Autumn (+15%), Winter (-20%) — stock food before winter. ' +
    'From round 3, each round may bring a world event (~55% chance, sometimes two). Global: Drought (food -20%, 2-3 rds; tech irrigation halves), ' +
    'Bumper Harvest (food +20%, 2 rds), Comet Omen (±6 happiness, 3 rds). Targeted: Plague (lose 4-9% pop, max 15; tech medicine halves), Great Fire (lose wood/food), ' +
    'Bandits (steal gold/food — repelled if soldiers ≥ 6% of pop), Locusts (food -25%, 2 rds), Gold Rush, Migrants, Rich Vein, Festival, Wandering Scholars. ' +
    'Harmful targeted events tend to strike the leading realms; boons tend to find trailing ones. Order "relief": true to halve harm for 15 gold.',
  buildings: {},
  init(world) { ensure(world); },
  validate(action) {
    const w = [];
    if (action.relief !== undefined) {
      const v = action.relief;
      if (v === true || v === 'true' || v === 1 || v === 'yes') action.relief = true;
      else if (v === false || v === 'false' || v === 0 || v === null || v === 'no') action.relief = false;
      else { w.push('[events] "relief" must be true/false; ignored'); action.relief = false; }
    }
    return w;
  },
  phases: {
    events(world, actions, ctx) {
      const E = ensure(world);
      // expire effects that ended
      const before = E.active.length;
      E.active = E.active.filter((x) => x && x.until >= world.round + 1);
      const s = seasonOf(world.round + 1);
      if (world.round >= 3) {
        const r = ctx.rng();
        const count = r < 0.12 ? 2 : r < 0.55 ? 1 : 0;
        const used = new Set();
        // no duplicate of a still-active global effect
        for (const a of E.active) if (a.target === 'all') used.add(a.id);
        for (let i = 0; i < count; i++) {
          const ev = rollEvent(ctx, used);
          if (!ev) break;
          used.add(ev.id);
          if (ev.id === 'drought') used.add('bumper_harvest');
          if (ev.id === 'bumper_harvest') used.add('drought');
          let target = null;
          if (ev.kind === 'targeted') { target = pickTarget(ctx, ev.harmful); if (!target) continue; }
          let detail;
          try { detail = ev.run(world, actions, ctx, target); } catch (e) { detail = null; ctx.log('module_error', { module: 'events', phase: 'events', error: `${ev.id}: ${e.message}` }); }
          if (detail === null || detail === undefined) continue;
          const rec = { event: ev.id, name: ev.name, scope: ev.kind, harmful: ev.harmful, target: target ? target.name : 'all', ...detail };
          ctx.log('world_event', rec);
          E.history.push({ round: world.round, ...rec });
          if (E.history.length > 200) E.history.splice(0, E.history.length - 200);
        }
      }
      // announce upcoming season change
      if (seasonOf(world.round).name !== s.name) for (const p of ctx.alive()) if (s.name === 'Winter') ctx.notify(p.name, 'Winter is coming next round: food yields -20%.');
    },
  },
  modifiers(p, world) {
    const out = { foodMult: seasonOf(world.round).food };
    const E = world.ext && world.ext.events;
    if (!E || !Array.isArray(E.active)) return out;
    for (const a of E.active) {
      if (!a || a.until < world.round) continue;
      if (a.target !== 'all' && a.target !== p.name) continue;
      for (const [k, v] of Object.entries(a.mods || {})) {
        if (typeof v !== 'number') continue;
        let val = v;
        if (a.id === 'drought' && k === 'foodMult' && hasTech(p, 'irrigation')) val = v / 2;
        out[k] = (out[k] || 0) + val;
      }
    }
    return out;
  },
  view(p, world) {
    const s = seasonOf(world.round), n = seasonOf(world.round + 1);
    const lines = [`Season: ${s.name} (${s.note}); next round: ${n.name} (${n.note})`];
    const E = world.ext && world.ext.events;
    const mine = ((E && E.active) || []).filter((a) => a && a.until >= world.round && (a.target === 'all' || a.target === p.name));
    if (mine.length) {
      const fx = mine.map((a) => `${a.name} [${Object.entries(a.mods || {}).map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v}`).join(', ')}] to R${a.until}`);
      lines.push('Active effects: ' + fx.slice(0, 3).join('; ') + (fx.length > 3 ? ` (+${fx.length - 3} more)` : ''));
    }
    const recent = ((E && E.history) || []).filter((h) => h.round === world.round - 1 && (h.target === 'all' || h.target === p.name));
    if (recent.length) lines.push('Last round: ' + recent.map((h) => h.name).join(', '));
    return lines.slice(0, 4);
  },
  publicView(p, world) {
    const E = world.ext && world.ext.events;
    const mine = ((E && E.active) || []).filter((a) => a && a.until >= world.round && a.target === p.name);
    return mine.length ? 'afflicted/blessed by: ' + mine.map((a) => a.name).join(', ') : '';
  },
  SEASONS, EVENTS, seasonOf,
};
