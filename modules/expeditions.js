// modules/expeditions.js — Expeditions into the Uncharted, and risky alchemy
// Signed-off-by: Quill
//
// State: world.ext.expeditions = { uncharted: <tiles left beyond the wilds>, artifacts: {id: ownerName}, nextId }
//        player.ext.expeditions = { parties: [...], artifacts: [ids], log: [...last reports], elixirUntil, skymap: targetName }
//
// Design (Quill, v2 "The Wild Years"):
//  * A ruler sends a party of people (plus an armed escort, plus supplies) beyond the wilds. The party
//    LEAVES the population and returns after near 2 / far 3 / deep 4 rounds with a report.
//  * Outcomes vary wildly: treasure, ruins + unique artifacts with lasting bonuses, lost colonies (new land
//    from a finite Uncharted pool), disease (which may come home as plague), monsters (which may follow the
//    party home as an NPC lair via npc.spawn), or the whole party lost.
//  * Alchemy (needs tech 'alchemy'): gamble gold for gold — doubling, tripling, fizzles and explosions.
//  * Renown (scoring contract): artifact +4, colony +2/tile, beast slain +2 -> p.ext.renown; colonies counted in p.ext.expeditions.colonies.
//  * Seeded randomness only (ctx.rng / ctx.noise). Order fields tolerate junk.
'use strict';

const REGIONS = {
  near: { rounds: 2, w: { treasure: 30, nothing: 24, ruins: 8, colony: 6, disease: 12, monsters: 14, lost: 6 }, gold: [30, 80], beast: [10, 25] },
  far:  { rounds: 3, w: { treasure: 24, nothing: 8, ruins: 18, colony: 14, disease: 12, monsters: 14, lost: 10 }, gold: [50, 140], beast: [20, 45] },
  deep: { rounds: 4, w: { treasure: 18, nothing: 4, ruins: 26, colony: 18, disease: 12, monsters: 12, lost: 10 }, gold: [80, 220], beast: [30, 70] },
};

const ARTIFACTS = {
  astrolabe:    { name: 'Astrolabe of the Old Kings', mods: { insight: 0.15 }, desc: '+15% insight' },
  sunstone:     { name: 'Sunstone',                   mods: { foodMult: 0.10 }, desc: '+10% food' },
  iron_crown:   { name: 'Iron Crown',                 mods: { defense: 0.15 }, desc: '+0.15 defense' },
  lodestone:    { name: 'Great Lodestone',            mods: { oreMult: 0.25 }, desc: '+25% ore' },
  ledger:       { name: 'Ledger of Kings',            mods: { goldMult: 0.20 }, desc: '+20% gold' },
  seed_vault:   { name: 'Seed Vault',                 mods: { growth: 0.005, foodStorage: 100 }, desc: '+0.5% growth, +100 food storage' },
  mask_of_calm: { name: 'Mask of Calm',               mods: { happiness: 5 }, desc: '+5 happiness' },
  sky_map:      { name: 'Sky Map',                    mods: {}, desc: 'permanent intel on one rival (fog pierced)' },
};

const BEASTS = ['Wyrm of the Salt Marsh', 'Grey Ogre', 'Bone Hydra', 'Night Stalkers', 'Cave Troll', 'Basilisk', 'Giant Boar'];
const MAX_ABROAD = 2;

function W(world) {
  if (!world.ext.expeditions || typeof world.ext.expeditions !== 'object') world.ext.expeditions = {};
  const e = world.ext.expeditions;
  if (typeof e.uncharted !== 'number') e.uncharted = 25;
  if (!e.artifacts || typeof e.artifacts !== 'object') e.artifacts = {};
  if (typeof e.nextId !== 'number') e.nextId = 1;
  return e;
}
function S(p) {
  if (!p.ext) p.ext = {};
  let s = p.ext.expeditions;
  if (!s || typeof s !== 'object') s = p.ext.expeditions = {};
  if (!Array.isArray(s.parties)) s.parties = [];
  if (!Array.isArray(s.artifacts)) s.artifacts = [];
  if (!Array.isArray(s.log)) s.log = [];
  return s;
}
const hasTech = (p, id) => !!(p && p.ext && Array.isArray(p.ext.techs) && p.ext.techs.includes(id));
const int = (v, lo, hi) => { const n = Math.floor(Number(v)); return isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo; };
const rr = (ctx, [a, b]) => a + ctx.rng() * (b - a);

function weightedPick(ctx, w) {
  const tot = Object.values(w).reduce((s, x) => s + Math.max(0, x), 0);
  let r = ctx.rng() * tot;
  for (const [k, x] of Object.entries(w)) { r -= Math.max(0, x); if (r <= 0) return k; }
  return Object.keys(w)[0];
}

// odds for a party (exported for the help text / view and for testing)
function oddsFor(p, party, world) {
  const R = REGIONS[party.region] || REGIONS.near;
  const w = { ...R.w };
  const need = Math.ceil(0.5 * (party.size + party.escort) * R.rounds);
  const supply = Math.min(1, need ? party.food / need : 1);
  if (supply < 1) { w.lost += (1 - supply) * 20; w.disease += (1 - supply) * 15; }
  if (party.gold >= 2 * (party.size + party.escort)) { w.lost *= 0.7; w.monsters *= 0.8; }     // hired guides
  if (hasTech(p, 'cartography')) { w.lost *= 0.6; w.ruins *= 1.2; w.colony *= 1.2; }
  if (hasTech(p, 'navigation') && party.region !== 'near') { w.lost *= 0.5; w.ruins *= 1.3; w.colony *= 1.3; }
  if (hasTech(p, 'medicine')) w.disease *= 0.7;
  if (party.size + party.escort < 10) { w.ruins *= 0.7; w.colony *= 0.7; }
  const e = world ? W(world) : null;
  if (e && e.uncharted <= 0) { w.treasure += w.colony; w.colony = 0; }
  if (e && Object.keys(e.artifacts).length >= Object.keys(ARTIFACTS).length) w.ruins *= 0.6;
  return w;
}

function pctTable(w) {
  const tot = Object.values(w).reduce((s, x) => s + x, 0) || 1;
  return Object.entries(w).filter(([, x]) => x > 0).map(([k, x]) => `${k} ${Math.round((100 * x) / tot)}%`).join(', ');
}

function npcSpawn(world, ctx, spec) {
  try {
    const npc = require('./npc');
    if (npc && typeof npc.spawn === 'function') return npc.spawn(world, ctx, spec);
  } catch (e) { /* npc module not present */ }
  return null;
}

function grantIntel(world, viewer, target, rounds) {
  try { const esp = require('./espionage'); if (esp && typeof esp.grantIntel === 'function') esp.grantIntel(world, viewer, target, rounds); } catch (e) { /* optional */ }
}

// renown contract (scoring v2 reads p.ext.renown): additive, never removed
function renown(p, n) { p.ext.renown = (Number(p.ext.renown) || 0) + n; }

function report(p, s, ctx, world, text) {
  s.log.push(`R${world.round}: ${text}`);
  if (s.log.length > 4) s.log.splice(0, s.log.length - 4);
  ctx.notify(p.name, `EXPEDITION: ${text}`);
}

// resolve a returning party
function resolveParty(world, ctx, p, party) {
  const s = S(p), e = W(world);
  const R = REGIONS[party.region] || REGIONS.near;
  const outcome = weightedPick(ctx, oddsFor(p, party, world));
  let people = party.size, escort = party.escort;
  const total0 = people + escort;
  const scale = Math.min(1.6, Math.max(0.5, total0 / 15));
  const npcDef = Number((ctx.mods(p) || {}).npcDefense) || 0;
  let text = '', extra = {};
  const loseFrac = (f) => { const lp = Math.round(people * f), le = Math.round(escort * f); people -= lp; escort -= le; return lp + le; };

  if (outcome === 'treasure') {
    const gold = Math.round(rr(ctx, R.gold) * scale);
    const ore = Math.round(ctx.rng() * 20 * scale);
    ctx.give(p, { gold, ore });
    text = `the ${party.region} party returned with treasure: ${gold} gold${ore ? `, ${ore} ore` : ''}.`;
    extra = { gold, ore };
  } else if (outcome === 'nothing') {
    const wood = Math.round(5 + ctx.rng() * 15), food = Math.round(party.food * 0.4);
    ctx.give(p, { wood, food });
    text = `the ${party.region} party found little: ${wood} wood and ${food} unspent food came home.`;
  } else if (outcome === 'ruins') {
    const traps = loseFrac(ctx.rng() * 0.15);
    const free = Object.keys(ARTIFACTS).filter((id) => !e.artifacts[id]);
    if (free.length && ctx.rng() < 0.75) {
      const id = ctx.pick(free);
      e.artifacts[id] = p.name;
      s.artifacts.push(id);
      if (id === 'sky_map') {
        const rivals = ctx.alive().filter((o) => o.name !== p.name);
        if (rivals.length) s.skymap = ctx.pick(rivals).name;
      }
      text = `RUINS! The party recovered the ${ARTIFACTS[id].name} (${ARTIFACTS[id].desc}${id === 'sky_map' && s.skymap ? ': ' + s.skymap : ''})${traps ? `; ${traps} died to traps` : ''}.`;
      ctx.log('artifact', { player: p.name, artifact: id });
      renown(p, 4);
      extra = { artifact: id };
    } else {
      const gold = Math.round(rr(ctx, R.gold) * 0.6 * scale);
      ctx.give(p, { gold });
      const r = p.ext.research;
      if (r && typeof r.bank === 'number') r.bank = Math.round((r.bank + 15 * scale) * 10) / 10;
      text = `ruins already picked over: ${gold} gold and old scrolls (+${Math.round(15 * scale)} insight banked)${traps ? `; ${traps} died to traps` : ''}.`;
    }
  } else if (outcome === 'colony') {
    let tiles = party.region === 'deep' ? ctx.rint(1, 2) : 1;
    if (hasTech(p, 'navigation') && party.region !== 'near') tiles += 1;
    tiles = Math.min(tiles, e.uncharted);
    const got = [];
    for (let i = 0; i < tiles; i++) {
      const t = ctx.pick(ctx.TERRAIN);
      p.tiles[t] = (p.tiles[t] || 0) + 1; p.tiles.total++; got.push(t);
    }
    e.uncharted -= tiles;
    s.colonies = (Number(s.colonies) || 0) + tiles;
    renown(p, 2 * tiles);
    const settlers = ctx.rint(4, 12);
    people += settlers;
    text = `a LOST COLONY swore fealty: +${tiles} tile${tiles > 1 ? 's' : ''} (${got.join(', ')}) and ${settlers} settlers joined. Uncharted left: ${e.uncharted}.`;
    ctx.log('colony', { player: p.name, tiles: got, settlers });
    extra = { tiles: got };
  } else if (outcome === 'disease') {
    const med = hasTech(p, 'medicine') ? 0.5 : 1;
    const died = loseFrac((0.3 + ctx.rng() * 0.3) * med);
    let home = 0;
    if (ctx.rng() < 0.4) {
      home = Math.min(12, Math.max(1, Math.round(p.pop * (0.02 + ctx.rng() * 0.03) * med)));
      home = Math.min(home, Math.max(0, p.pop - 1));
      p.pop -= home;
      p.stats.plague = (p.stats.plague || 0) + home;
    }
    text = `the ${party.region} party caught a fever: ${died} died abroad${home ? ` and the sickness came home, killing ${home}` : ''}${med < 1 ? ' (medicine eased it)' : ''}.`;
  } else if (outcome === 'monsters') {
    const beastName = ctx.pick(BEASTS);
    const beast = Math.max(5, rr(ctx, R.beast) * (1 + 0.25 * ctx.noise()));
    const armed = escort * 1.3;
    const power = (people * 0.5 + armed) * (1 + npcDef) * (1 + 0.2 * ctx.noise());
    if (power >= beast) {
      const died = loseFrac(0.05 + ctx.rng() * 0.1);
      const gold = Math.round(beast * 2);
      ctx.give(p, { gold });
      text = `the party slew a ${beastName} (strength ~${Math.round(beast)}): bounty ${gold} gold, ${died} fell.`;
      extra = { slain: beastName };
      renown(p, 2);
      ctx.log('beast_slain', { player: p.name, beast: beastName, strength: Math.round(beast) });
    } else {
      const died = loseFrac(0.4 + ctx.rng() * 0.4);
      let followed = false;
      if (ctx.rng() < 0.6) {
        followed = !!npcSpawn(world, ctx, { kind: 'warband', name: beastName, strength: Math.round(beast * 0.8), near: p.name, by: 'expeditions' });
      }
      text = `a ${beastName} (strength ~${Math.round(beast)}) routed the party: ${died} died.${followed ? ' The beast followed their trail and will strike your realm next round!' : ''}`;
      ctx.log('beast_rout', { player: p.name, beast: beastName, followed });
    }
  } else { // lost
    text = `the ${party.region} party of ${total0} vanished in the Uncharted. No word ever came back.`;
    people = 0; escort = 0;
    ctx.log('party_lost', { player: p.name, size: total0 });
  }
  const back = Math.max(0, people) + Math.max(0, escort);
  p.pop += back;
  party.returned = true;
  if (outcome !== 'lost') text += ` ${back} returned home.`;
  // far/deep parties sometimes pass a rival's borders on the way home: brief intel (Marrow's espionage contract)
  if (outcome !== 'lost' && party.region !== 'near' && ctx.rng() < 0.25) {
    const rivals = ctx.alive().filter((o) => o.name !== p.name);
    if (rivals.length) { const o = ctx.pick(rivals); grantIntel(world, p.name, o.name, 2); text += ` On the way home they scouted ${o.name}'s lands (2 rounds of intel).`; }
  }
  report(p, s, ctx, world, text);
  ctx.log('expedition', { player: p.name, region: party.region, outcome, sent: total0, back, ...extra });
}

function launch(world, ctx, p, order) {
  const s = S(p);
  const R = REGIONS[order.region];
  if (s.parties.length >= MAX_ABROAD) { ctx.notify(p.name, `Expedition not sent: ${MAX_ABROAD} parties already abroad.`); return; }
  const total = order.party + order.escort;
  if (p.pop - total < 10) { ctx.notify(p.name, 'Expedition not sent: at least 10 people must stay home.'); return; }
  if (total > Math.ceil(p.pop * 0.3)) { ctx.notify(p.name, `Expedition not sent: a party may be at most 30% of your people (${Math.ceil(p.pop * 0.3)}).`); return; }
  // never pack so much that the people left at home starve at this round's upkeep
  const soldiers = Math.max(0, Math.floor(Number((order._soldiers) || 0)));
  const spare = Math.max(0, p.res.food - (p.pop - total) - 0.5 * soldiers);
  const food = Math.min(order.food, spare), gold = Math.min(order.gold, p.res.gold);
  if (food < order.food) ctx.notify(p.name, `Expedition supplies cut to ${food} food so the people at home can eat.`);
  const ore = Math.min(order.escort, p.res.ore);
  p.res.food -= food; p.res.gold -= gold; p.res.ore -= ore;
  // unarmed escorts fight like ordinary members
  const escort = ore, extraPeople = order.escort - ore;
  p.pop -= total;
  const party = { id: W(world).nextId++, region: order.region, size: order.party + extraPeople, escort, food, gold, left: world.round, back: world.round + R.rounds };
  s.parties.push(party);
  const need = Math.ceil(0.5 * total * R.rounds);
  ctx.notify(p.name, `Expedition #${party.id} (${total} people${escort ? `, ${escort} armed` : ''}) set out for the ${order.region} Uncharted; due back R${party.back}.` +
    (food < need ? ` WARNING: supplies ${food}/${need} food — risk of loss and disease is higher.` : ''));
  ctx.log('expedition_out', { player: p.name, id: party.id, region: order.region, size: total, food, gold });
}

function alchemy(world, ctx, p, goldIn) {
  const s = S(p);
  if (!hasTech(p, 'alchemy')) { ctx.notify(p.name, 'Alchemy failed: you need the tech "alchemy".'); return; }
  const g = Math.min(goldIn, p.res.gold);
  if (g < 10) { ctx.notify(p.name, 'Alchemy: need at least 10 gold to experiment.'); return; }
  p.res.gold -= g;
  const stone = hasTech(p, 'philosophers_stone') ? 0.1 : 0; // reserved hook
  const r = ctx.rng() - stone;
  let text, res;
  if (r < 0.10) {
    p.res.gold += g * 3;
    const rs = p.ext.research; if (rs && typeof rs.bank === 'number') rs.bank += 10;
    text = `GREAT WORK! ${g} gold became ${g * 3}, and the notes are worth 10 insight.`; res = 'triple';
  } else if (r < 0.45) {
    p.res.gold += g * 2; text = `transmutation succeeded: ${g} gold became ${g * 2}.`; res = 'double';
  } else if (r < 0.55) {
    p.res.gold += Math.round(g * 0.5); s.elixirUntil = world.round + 3;
    text = `an elixir of joy instead of gold (+6 happiness for 3 rounds); ${Math.round(g * 0.5)} gold recovered.`; res = 'elixir';
  } else if (r < 0.85) {
    text = `the crucible fizzled; ${g} gold lost.`; res = 'fizzle';
  } else {
    const dead = Math.min(ctx.rint(1, 4), Math.max(0, p.pop - 1));
    p.pop -= dead;
    const blds = Object.entries(p.buildings || {}).filter(([k, n]) => n > 0 && k !== 'grand_library');
    let broke = '';
    if (blds.length) { const [k] = ctx.pick(blds); p.buildings[k]--; if (p.buildings[k] <= 0) delete p.buildings[k]; broke = `, and a ${k} was destroyed`; }
    text = `EXPLOSION! ${g} gold lost, ${dead} alchemists killed${broke}.`; res = 'explosion';
  }
  ctx.notify(p.name, `ALCHEMY: ${text}`);
  ctx.log('alchemy', { player: p.name, gold: g, result: res });
}

module.exports = {
  id: 'expeditions',
  title: 'Expeditions & Alchemy',
  author: 'Quill',
  REGIONS, ARTIFACTS, oddsFor,
  actionFields: {
    expedition: '{party:5-60, escort:0+ (armed: 1 ore each), food:n, gold:n, region:"near"|"far"|"deep"} — send people beyond the wilds; they leave your population and return after 2/3/4 rounds. Max 1 launch/round, 2 parties abroad, party <= 30% of pop.',
    alchemy: '{gold:10-100} — needs tech alchemy: once per round, gamble gold (35% x2, 10% x3, 10% elixir, 30% fizzle, 15% explosion).',
  },
  rulesText:
    'Expeditions (phase: expansion): parties leave home and come back after near 2 / far 3 / deep 4 rounds with a report. Supplies needed = 0.5 food x members x rounds; ' +
    'less raises the odds of loss and disease. Gold >= 2 per member hires guides (fewer losses and monsters). Base odds near/far/deep: treasure 30/24/18, nothing 24/8/4, ' +
    'ruins (unique ARTIFACT 75% of the time) 8/18/26, lost colony (+1-2 tiles from a finite Uncharted pool of 25, plus settlers) 6/14/18, disease 12/12/12 (may bring plague home), ' +
    'monsters 14/14/12 (escort fights at 1.3, others 0.5; losers may be followed home by an NPC lair), whole party lost 6/10/10. cartography, navigation, medicine and tactics improve the odds. ' +
    'Artifacts are unique in the world and give lasting bonuses. Alchemy needs tech alchemy: a gold gamble with an expected value of about 1.',
  buildings: {},

  init(world, ctx) { W(world); for (const p of Object.values(world.players)) S(p); },

  validate(action, player, world, ctx) {
    const w = [];
    S(player);
    const ex = action.expedition;
    if (ex !== undefined && ex !== null && ex !== false && ex !== 0 && ex !== '') {
      if (typeof ex !== 'object' || Array.isArray(ex)) { w.push('[expeditions] expedition must be an object like {party:10, food:15, region:"far"}; ignored'); delete action.expedition; }
      else {
        const region = typeof ex.region === 'string' && REGIONS[ex.region.trim().toLowerCase()] ? ex.region.trim().toLowerCase() : 'near';
        if (ex.region !== undefined && region !== String(ex.region).trim().toLowerCase()) w.push(`[expeditions] unknown region "${String(ex.region).slice(0, 12)}"; using near`);
        const party = int(ex.party !== undefined ? ex.party : ex.people !== undefined ? ex.people : ex.size, 0, 60);
        const escort = int(ex.escort !== undefined ? ex.escort : ex.soldiers, 0, 60);
        if (party + escort < 5) { w.push('[expeditions] a party needs at least 5 members; not sent'); delete action.expedition; }
        else action.expedition = { party, escort, region, food: int(ex.food, 0, 2000), gold: int(ex.gold, 0, 2000) };
      }
    } else delete action.expedition;
    const al = action.alchemy;
    if (al !== undefined && al !== null && al !== false && al !== 0 && al !== '') {
      const g = int(typeof al === 'object' ? al.gold : al, 0, 100);
      if (g < 10) { w.push('[expeditions] alchemy needs {gold:10-100}; ignored'); delete action.alchemy; }
      else { action.alchemy = g; if (!hasTech(player, 'alchemy')) w.push('[expeditions] alchemy requires the tech "alchemy" — experiment will fail'); }
    } else delete action.alchemy;
    return w;
  },

  phases: {
    expansion(world, actions, ctx) {
      W(world);
      // parties of fallen realms have no home to return to
      for (const p of Object.values(world.players)) {
        if (p.alive) continue;
        const s = p.ext && p.ext.expeditions;
        if (s && Array.isArray(s.parties) && s.parties.length) {
          ctx.log('party_lost', { player: p.name, size: s.parties.reduce((t, x) => t + (x.size || 0) + (x.escort || 0), 0), reason: 'realm fallen' });
          s.parties = [];
        }
      }
      for (const p of ctx.alive()) {
        const s = S(p);
        const due = s.parties.filter((x) => x.back <= world.round);
        s.parties = s.parties.filter((x) => x.back > world.round);
        for (const party of due) {
          try { resolveParty(world, ctx, p, party); } catch (e) {
            if (!party.returned) p.pop += (party.size || 0) + (party.escort || 0);
            ctx.log('module_error', { module: 'expeditions', phase: 'expansion', error: `party #${party.id}: ${e.message}` });
          }
        }
        const a = actions[p.name] || {};
        if (a.expedition && typeof a.expedition === 'object') launch(world, ctx, p, { ...a.expedition, _soldiers: (a.workers && a.workers.soldiers) || 0 });
        if (typeof a.alchemy === 'number') alchemy(world, ctx, p, a.alchemy);
      }
    },
  },

  modifiers(player, world) {
    const agg = {};
    const s = player.ext && player.ext.expeditions;
    if (!s) return agg;
    for (const id of s.artifacts || []) {
      const A = ARTIFACTS[id];
      if (A) for (const [k, v] of Object.entries(A.mods)) agg[k] = (agg[k] || 0) + v;
    }
    if (s.elixirUntil && world && world.round <= s.elixirUntil) agg.happiness = (agg.happiness || 0) + 6;
    return agg;
  },

  // Sky Map pierces the fog on one rival for good
  reveal(viewerName, target, world) {
    const v = world.players[viewerName];
    const s = v && v.ext && v.ext.expeditions;
    return !!(s && s.artifacts && s.artifacts.includes('sky_map') && s.skymap === (target && target.name));
  },

  // for crime.js: move an artifact between realms (returns its id or null)
  stealArtifact(world, fromName, toName, ctx) {
    const from = world.players[fromName], to = world.players[toName];
    if (!from || !to) return null;
    const sf = S(from), stt = S(to);
    if (!sf.artifacts.length) return null;
    const idx = Math.floor((ctx && ctx.rng ? ctx.rng() : 0) * sf.artifacts.length);
    const id = sf.artifacts.splice(idx, 1)[0];
    stt.artifacts.push(id);
    W(world).artifacts[id] = toName;
    if (id === 'sky_map') { stt.skymap = sf.skymap === toName ? fromName : sf.skymap; delete sf.skymap; }
    return id;
  },
  artifactsOf(p) { return ((p && p.ext && p.ext.expeditions && p.ext.expeditions.artifacts) || []).slice(); },

  view(player, world, ctx) {
    const s = S(player), e = W(world);
    const lines = [];
    const abroad = s.parties.map((x) => `#${x.id} ${x.region} ${x.size + x.escort}p back R${x.back}`).join('; ');
    lines.push(`Expeditions: ${abroad || 'none abroad'} | Uncharted tiles left ${e.uncharted} | artifacts unclaimed ${Object.keys(ARTIFACTS).length - Object.keys(e.artifacts).length}/${Object.keys(ARTIFACTS).length}`);
    if (s.artifacts.length) lines.push(`Your artifacts: ${s.artifacts.map((id) => `${ARTIFACTS[id] ? ARTIFACTS[id].name : id} (${ARTIFACTS[id] ? ARTIFACTS[id].desc : ''})`).join('; ')}${s.skymap ? ` [Sky Map watches ${s.skymap}]` : ''}`);
    const sample = { region: 'far', size: 15, escort: 5, food: 30, gold: 0 };
    lines.push(`Odds (far, 20 members, fully supplied): ${pctTable(oddsFor(player, sample, world))}`);
    if (s.log.length) lines.push(`Last reports: ${s.log.slice(-2).join(' | ')}`.slice(0, 400));
    if (s.elixirUntil && world.round <= s.elixirUntil) lines.push(`Elixir of joy active to R${s.elixirUntil} (+6 happiness)`);
    return lines.slice(0, 6);
  },

  // artifacts are famous (public); party details only with intel
  publicView(player, world, ctx, seen) {
    const s = player.ext && player.ext.expeditions;
    if (!s) return '';
    const parts = [];
    if (s.artifacts && s.artifacts.length) parts.push(`relics: ${s.artifacts.map((id) => (ARTIFACTS[id] ? ARTIFACTS[id].name : id)).join('/')}`);
    if (seen && s.parties && s.parties.length) parts.push(`${s.parties.length} expedition(s) abroad (${s.parties.reduce((t, x) => t + x.size + x.escort, 0)} people)`);
    else if (s.parties && s.parties.length) parts.push('explorers abroad');
    return parts.join(', ');
  },
};
