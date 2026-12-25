// modules/espionage.js — Espionage: spies (rogues) for intel, sabotage, unrest, forged messages, counter-intelligence.
// Signed-off-by: Marrow
//
// A steward keeps two ledgers: the one he shows, and the one he knows. Spies fill the second.
// Never throws on malformed orders — drops and warns. Seeded randomness only (ctx.rng / ctx.noise).
//
// Order field (optional):
//   spies: [ { mission:'intel'|'sabotage'|'unrest'|'forge'|'blight'|'rumor'|'counter', target:Name, n:rogues, about?:Name (rumor),
//              building?:'market'   (sabotage: which building; random if omitted/absent),
//              as?:Name, text?:'...', public?:true   (forge: pretend to be ruler `as`; public = herald to all) } ]
//   max 3 missions/round. Rogues come from workers.rogues via ctx.claimRogues (shared with crime etc.).
//   'counter' needs no target: those rogues guard home all round.
//
// Odds (per mission):
//   v5: home soldiers add 0.7 x sqrt(n) to D (block only); the catch roll uses Dc = counter-spies/watchhouses/ciphers only;
//   a caught team loses at most 3 agents.
//   One mission of each kind per target per round; unrest capped at -15 per target per round across all senders.
//   A = spies x (1 + mods.rogueMult [shadow_arts +0.25] + 0.25 if tech 'intrigue') ;  D = (1.5 x counter-spies + 0.1 x home soldiers + 2 x watchhouse + 0.5) x (1 + mods.spyResist)
//   [Quill's research: ciphers +0.3, espionage_lore +0.15, shadow_arts +0.1 spyResist]
//   success = clamp(0.9 x A/(A+D+k) + 0.08 x noise, 5%, 90%)   k: intel 1, forge 2, unrest 3, sabotage 4, public forge 5
//   caught  = clamp(0.12 + 0.55 x D/(A+D) (+0.15 if the mission failed), 5%, 85%)
//   caught: ceil(n/2) spies die (pop loss). Sender named publicly 50% of the time -> public infamy (intel 1, forge 3, unrest 3,
//   sabotage 4, public forge 5; +1 per 4 spies). If counter-spies made the catch but the world wasn't told, only the victim
//   learns the name and the infamy is HIDDEN (p.ext.infamyHidden) until some rival's successful intel mission uncovers it.
//
// State: world.ext.espionage = { intel:{viewer:{target:untilRound}}, forged:[], incidents:[] }
//        p.ext.espionage = { sent, ok, caught, caughtEnemies, report:[] }
// Exports: reveal(viewerName, targetPlayer, world), grantIntel(world, viewer, target, rounds), hasIntel(world, viewer, target)
'use strict';

const MISSIONS = {
  intel:    { k: 1, gold: 5,  infamy: 1 },
  forge:    { k: 2, gold: 10, infamy: 3 },
  unrest:   { k: 3, gold: 15, infamy: 3 },
  sabotage: { k: 4, gold: 20, infamy: 4 },
  blight:   { k: 3, gold: 15, infamy: 4 },   // v3: burn 8% + 2%/spy of the target's food (max 25%)
  rumor:    { k: 3, gold: 10, infamy: 3 },
  gates:    { k: 4, gold: 20, infamy: 4 },   // v4: traitors open a postern: target defense -25% THIS round   // v3: {target, about}: their pact dissolves at end of next round unless reaffirmed
  counter:  { k: 0, gold: 0,  infamy: 0 },
};
const MAX_MISSIONS = 3, MAX_SPIES = 40, MAX_LEN = 400;
const UNREST_CAP = 15;              // max happiness a realm can lose to agitators per round, all senders together
const IMMUNE = ['grand_library'];   // wonders cannot be sabotaged

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const asArr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

function st(world) {
  if (!world.ext) world.ext = {};
  const e = world.ext.espionage || (world.ext.espionage = {});
  if (!e.intel || typeof e.intel !== 'object') e.intel = {};
  for (const k of ['forged', 'incidents']) if (!Array.isArray(e[k])) e[k] = [];
  return e;
}
function pst(p) {
  if (!p.ext) p.ext = {};
  const e = p.ext.espionage || (p.ext.espionage = {});
  for (const k of ['sent', 'ok', 'caught', 'caughtEnemies']) if (typeof e[k] !== 'number') e[k] = 0;
  if (!Array.isArray(e.report)) e.report = [];
  return e;
}
function canon(world, name) {
  if (typeof name !== 'string') return null;
  const n = name.trim().toLowerCase();
  const p = Object.values(world.players || {}).find((x) => x.name.toLowerCase() === n);
  return p ? p.name : null;
}
function safeMods(ctx, p) { try { return (ctx && typeof ctx.mods === 'function' && ctx.mods(p)) || {}; } catch (_) { return {}; } }

function grantIntel(world, viewer, target, rounds) {
  try {
    if (!world || !viewer || !target || viewer === target) return false;
    const e = st(world);
    const until = (world.round || 1) + Math.max(1, Math.floor(Number(rounds) || 1));
    const m = e.intel[viewer] || (e.intel[viewer] = {});
    m[target] = Math.max(m[target] || 0, until);
    return true;
  } catch (_) { return false; }
}
function hasIntel(world, viewer, target) {
  try {
    const m = world.ext.espionage.intel[viewer];
    return !!m && (m[target] || 0) >= world.round;
  } catch (_) { return false; }
}
function reveal(viewerName, targetPlayer, world) {
  const t = targetPlayer && typeof targetPlayer === 'object' ? targetPlayer.name : targetPlayer;
  return hasIntel(world, viewerName, t);
}

function addInfamy(p, n) { if (p && n > 0) { if (!p.ext) p.ext = {}; p.ext.infamy = (Number(p.ext.infamy) || 0) + n; } }

function dossier(world, t) {
  const res = Object.entries(t.res || {}).map(([k, v]) => `${k} ${Math.round(v)}`).join(', ');
  const sold = (t.lastWorkers && t.lastWorkers.soldiers) || 0;
  const rog = (t.lastWorkers && t.lastWorkers.rogues) || 0;
  let pacts = '';
  try {
    const d = world.ext.diplomacy;
    const mine = (d.pacts || []).filter((x) => x.a === t.name || x.b === t.name);
    pacts = mine.length ? mine.map((x) => `${x.secret ? 'SECRET ' : ''}${x.type} w/ ${x.a === t.name ? x.b : x.a} to R${x.until}`).join('; ') : 'none';
  } catch (_) { pacts = '?'; }
  return `${t.name}: pop ${t.pop}, happy ${t.happiness}, ${res}; soldiers ${sold}, rogues ${rog}; pacts: ${pacts}`;
}

module.exports = {
  id: 'espionage',
  title: 'Espionage — intel, sabotage, unrest, forgery, counter-intelligence',
  author: 'Marrow',
  actionFields: {
    spies: "[{mission:'intel'|'sabotage'|'unrest'|'forge'|'blight'|'rumor'|'gates'|'counter', target:Name, n:rogues, building?, as?:Name, text?, public?:true, about?:Name}] max 3/round; uses workers.rogues; gold: intel 5, forge 10, rumor 10, unrest 15, blight 15, sabotage 20, gates 20",
  },
  rulesText:
    'Espionage: assign workers.rogues, then send spies:[...] missions (max 3/round, one per kind per target). counter = rogues guard home (each counts 1.5 ' +
    'against enemy spies; home soldiers add 0.7 x sqrt(soldiers), which only BLOCKS spies and never catches them; watchhouse +2; x(1+spyResist): ciphers +0.3, espionage_lore +0.15). Offense A = spies x(1 + rogueMult [shadow_arts +0.25] + 0.25 with tech intrigue). ' +
    'Success = 0.9*A/(A+D+k) (5-90%, small noise), k: intel 1, forge 2, unrest 3, blight 3, rumor 3, sabotage 4, gates 4, public forge 5. Examples vs no counter-spies and 10 home soldiers: 2 spies intel ~32%, blight ~23%; 6 spies intel ~56%, blight ~46%, sabotage ~42%; vs 100 home soldiers, 6 spies intel ~37%. Each counter-spy is worth 1.5 points of D, so guarded realms are much harder. ' +
    'intel: exact view of the target for 3-6 rounds + a dossier incl. secret pacts. sabotage: destroy 1 building level (wonders immune), or building:"works" to burn 20% + 3% per spy (max 50%) of the stone and wood pledged in the target\'s unfinished Great Works yard. ' +
    'unrest: target happiness -(5+spies), max 15 per target per round from all senders. blight: burn 8% + 2% per spy of the target\'s food (max 25%); it is DESTROYED, not stolen (no spoils; steal with crime instead). ' +
    'FRAMED? If you were framed for a crime in the last 6 rounds, any successful spy mission of yours on the real thief exposes the frame: the incident, grievance and infamy move to them. ' +
    'gates (v4): traitors leave a postern open; on success the target defends at -25% THIS round (spies act before battles, so pair it with an attack the same round; the target is not warned unless your spies are caught). It stacks with siege hunger and distraction, and also weakens a besieged realm\'s sortie. ' +
    'rumor {target, about}: the target is told "about" plots against them; if the two hold a pact at least 2 rounds old it DISSOLVES at the end of next round unless either orders reaffirm:[Name] (12 gold); no betrayal mark; if your spies are caught the rumour is discredited. forge: a message that arrives as if sent by ruler "as" (private, or public:true). ' +
    'Catch chance = 12% + 55%*Dc/(A+Dc) (+15% on failure), where Dc counts only counter-spies, watchhouses and ciphers (not soldiers); a caught team loses half its spies, at most max(3, a quarter of the team); spies beyond 8 in one team count half, the sender is named 50% of the time ' +
    '(always to the victim if counter-spies caught them). Publicly named senders gain infamy; a catch only the victim knows becomes HIDDEN infamy, ' +
    'made public when any rival\'s intel mission succeeds against that realm (secret betrayals are hidden the same way). Undiscovered spying costs nothing.',
  buildings: {},

  reveal, grantIntel, hasIntel,

  init(world) { st(world); for (const p of Object.values(world.players || {})) pst(p); },

  validate(a, player, world) {
    const w = [];
    if (a.spies === undefined || a.spies === null) { a.spies = []; return w; }
    const out = [];
    for (const m of asArr(a.spies)) {
      if (out.length >= MAX_MISSIONS) { w.push(`[espionage] only ${MAX_MISSIONS} missions per round; extras dropped`); break; }
      if (!m || typeof m !== 'object') { w.push('[espionage] malformed mission dropped'); continue; }
      let mission = typeof m.mission === 'string' ? m.mission.toLowerCase().replace(/[^a-z]/g, '') : '';
      if (mission === 'spy' || mission === 'gather' || mission === 'scout') mission = 'intel';
      if (mission === 'forgery' || mission === 'forged') mission = 'forge';
      if (mission === 'counterintel' || mission === 'counterintelligence' || mission === 'guard') mission = 'counter';
      if (mission === 'rumour' || mission === 'rumors' || mission === 'whisper') mission = 'rumor';
      if (mission === 'burn' || mission === 'poison' || mission === 'arson') mission = 'blight';
      if (mission === 'gate' || mission === 'postern' || mission === 'opengates' || mission === 'traitor') mission = 'gates';
      if (!MISSIONS[mission]) { w.push(`[espionage] unknown mission "${String(m.mission).slice(0, 20)}" (intel|sabotage|unrest|forge|counter)`); continue; }
      let n = Math.floor(Number(m.n !== undefined ? m.n : m.spies));
      if (!isFinite(n) || n < 1) { w.push(`[espionage] ${mission}: needs n >= 1 rogues; dropped`); continue; }
      if (n > MAX_SPIES) { w.push(`[espionage] ${mission}: capped at ${MAX_SPIES} spies`); n = MAX_SPIES; }
      const o = { mission, n };
      if (mission !== 'counter') {
        const t = canon(world, m.target);
        if (!t || t === player.name) { w.push(`[espionage] ${mission}: invalid target "${String(m.target).slice(0, 30)}"; dropped`); continue; }
        if (!world.players[t].alive) { w.push(`[espionage] ${t} has fallen; mission dropped`); continue; }
        o.target = t;
      } else if (out.some((x) => x.mission === 'counter')) { w.push('[espionage] only one counter mission; merged'); const c = out.find((x) => x.mission === 'counter'); c.n = Math.min(MAX_SPIES, c.n + n); continue; }
      if (o.target && out.some((x) => x.mission === mission && x.target === o.target)) { w.push(`[espionage] only one ${mission} mission per target per round; extra dropped`); continue; }
      if (mission === 'sabotage' && typeof m.building === 'string') o.building = m.building.trim().toLowerCase().slice(0, 30);
      if (mission === 'rumor') {
        const ab = canon(world, m.about || m.against || m.partner);
        if (!ab || ab === o.target || ab === player.name) { w.push('[espionage] rumor: "about" must be another ruler (the target\'s pact partner), not you or the target; dropped'); continue; }
        o.about = ab;
      }
      if (mission === 'forge') {
        const as = canon(world, m.as || m.from);
        if (!as || as === o.target || as === player.name) { w.push('[espionage] forge: "as" must be another living ruler (not you, not the target); dropped'); continue; }
        let text = typeof m.text === 'string' ? m.text.replace(/[\r\n]+/g, ' ').trim() : '';
        if (!text) { w.push('[espionage] forge: empty text; dropped'); continue; }
        if (text.length > MAX_LEN) { w.push(`[espionage] forge text truncated to ${MAX_LEN}`); text = text.slice(0, MAX_LEN); }
        o.as = as; o.text = text; o.public = m.public === true;
      }
      out.push(o);
    }
    a.spies = out;
    return w;
  },

  phases: {
    diplomacy(world, actions, ctx) {
      const E = st(world);
      const R = world.round;
      // prune expired intel
      for (const v of Object.keys(E.intel)) {
        for (const t of Object.keys(E.intel[v])) if (E.intel[v][t] < R) delete E.intel[v][t];
        if (!Object.keys(E.intel[v]).length) delete E.intel[v];
      }
      const alive = ctx.alive();
      for (const p of alive) pst(p).report = [];
      const rep = (name, s) => { const p = world.players[name]; if (p) pst(p).report.push(s); };

      // 1. counter-intelligence claims first (granted counts published for crime.js as world.ext.espionage.watch)
      const counter = {};
      E.watch = counter;
      const unrestHit = {};
      for (const p of alive) {
        const c = ((actions[p.name] || {}).spies || []).find((m) => m.mission === 'counter');
        if (!c) continue;
        const got = ctx.claimRogues(p.name, c.n);
        counter[p.name] = got;
        if (got < c.n) ctx.notify(p.name, `Espionage: only ${got} of ${c.n} rogues free for counter-intelligence.`);
        if (got) rep(p.name, `counter-intel: ${got} on watch`);
      }

      // 2. offensive missions (random order across realms, fair)
      const ops = [];
      for (const p of alive) for (const m of ((actions[p.name] || {}).spies || [])) if (m.mission !== 'counter') ops.push({ from: p.name, ...m });
      for (let i = ops.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng() * (i + 1)); [ops[i], ops[j]] = [ops[j], ops[i]]; }

      for (const op of ops) {
        const src = world.players[op.from], tgt = world.players[op.target];
        if (!src || !tgt || !src.alive || !tgt.alive) continue;
        const spec = MISSIONS[op.mission];
        if ((src.res.gold || 0) < spec.gold) { ctx.notify(src.name, `Espionage: ${op.mission} vs ${tgt.name} needs ${spec.gold} gold; not sent.`); continue; }
        const n = ctx.claimRogues(src.name, op.n);
        if (n <= 0) { ctx.notify(src.name, `Espionage: no free rogues for ${op.mission} vs ${tgt.name} (set workers.rogues).`); continue; }
        src.res.gold -= spec.gold;
        const es = pst(src); es.sent++;

        const sm = safeMods(ctx, src), tm = safeMods(ctx, tgt);
        const intrigue = Array.isArray(src.ext && src.ext.techs) && src.ext.techs.includes('intrigue') ? 0.25 : 0;
        const eff = n <= 8 ? n : 8 + 0.5 * (n - 8);   // v5: big teams have diminishing returns beyond 8 spies
        const A = eff * (1 + clamp((Number(sm.rogueMult) || 0) + intrigue, -0.5, 1.5));
        const ta = actions[tgt.name] || {};
        let homeSoldiers = Math.max(0, Math.floor(((ta.workers || {}).soldiers || 0) - (Number((ta.attack || {}).soldiers) || 0) - (Number((ta.support || {}).soldiers) || 0)));
        // v5: espionage runs in the diplomacy phase, before military commits soldiers, so the ledger usually equals the full
        // count here; the order-based count (minus attack/support) stays the real source and the min() only adds commitments made earlier
        try { if (typeof ctx.homeSoldiers === 'function') homeSoldiers = Math.min(homeSoldiers, Math.max(0, Math.floor(ctx.homeSoldiers(tgt.name) || 0))); } catch (_) { /* keep fallback */ }
        const cs = counter[tgt.name] || 0;
        const watch = Math.min(2, (tgt.buildings && tgt.buildings.watchhouse) || 0);
        // v5: soldiers BLOCK (diminishing, 0.7 x sqrt) but do not CATCH; only counter-spies, watchhouses and ciphers catch
        const resist = 1 + clamp(Number(tm.spyResist) || 0, 0, 2);
        const D = (1.5 * cs + 0.7 * Math.sqrt(homeSoldiers) + 2 * watch + 0.5) * resist;
        const Dc = (1.5 * cs + 2 * watch + 0.5) * resist;
        const k = op.mission === 'forge' && op.public ? 5 : spec.k;
        const pOk = clamp(0.9 * A / (A + D + k) + 0.08 * ctx.noise(), 0.05, 0.9);
        const ok = ctx.rng() < pOk;
        const pCaught = clamp(0.12 + 0.55 * Dc / (A + Dc) + (ok ? 0 : 0.15), 0.05, 0.85);
        const caught = ctx.rng() < pCaught;
        const pct = Math.round(pOk * 100);

        // --- effect ---
        let effect = '';
        if (ok) {
          es.ok++;
          if (op.mission === 'intel') {
            const dur = Math.min(6, 3 + Math.floor(n / 3));
            grantIntel(world, src.name, tgt.name, dur);
            effect = `intel on ${tgt.name} through R${R + dur}`;
            ctx.notify(src.name, `SPY REPORT (${n} spies, ${pct}%): ${dossier(world, tgt)}. [INTEL] through R${R + dur}.`);
            const hidden = Number(tgt.ext && tgt.ext.infamyHidden) || 0;
            if (hidden > 0) {
              // the dossier uncovers secret treachery (secret betrayals, spy catches only the victim knew of): it becomes public infamy
              addInfamy(tgt, hidden); tgt.ext.infamyHidden = 0;
              const txt = `UNCOVERED: spies of ${src.name} exposed hidden treachery by ${tgt.name} (secret betrayals or caught agents); ${tgt.name} gains ${hidden} infamy.`;
              for (const p of ctx.alive()) ctx.notify(p.name, txt);
              ctx.log('infamy_uncovered', { by: src.name, target: tgt.name, infamy: hidden });
            }
          } else if (op.mission === 'sabotage') {
            let burned = 0;
            if (op.building === 'works') { try { const X = require('./expeditions'); if (typeof X.sabotageWorks === 'function') burned = X.sabotageWorks(world, tgt.name, Math.min(0.5, 0.2 + 0.03 * n)) || 0; } catch (_) { burned = 0; } }
            const owned = burned ? [] : Object.entries(tgt.buildings || {}).filter(([b, c]) => c > 0 && !IMMUNE.includes(b)).map(([b]) => b);
            let b = op.building && owned.includes(op.building) ? op.building : null;
            if (!b && owned.length) b = ctx.pick(owned);
            if (b) {
              tgt.buildings[b]--; if (tgt.buildings[b] <= 0) delete tgt.buildings[b];
              effect = `sabotaged ${tgt.name}'s ${b}`;
              ctx.notify(tgt.name, `SABOTAGE: saboteurs wrecked one of your ${b}s.`);
              ctx.notify(src.name, `Espionage: your agents wrecked a ${b} in ${tgt.name} (${pct}%).`);
            } else if (burned) {
              effect = `burned ${burned} value of ${tgt.name}'s Great Works yard`;
              ctx.notify(tgt.name, `SABOTAGE: fire swept your Great Works yard; stone and timber worth ${burned} lost.`);
              ctx.notify(src.name, `Espionage: your agents burned ${burned} value of stone and timber in ${tgt.name}'s works yard (${pct}%).`);
            } else { effect = `nothing to sabotage in ${tgt.name}`; ctx.notify(src.name, `Espionage: ${tgt.name} had no building your agents could reach.`); }
          } else if (op.mission === 'unrest') {
            const hit = Math.max(0, Math.min(15, 5 + n, UNREST_CAP - (unrestHit[tgt.name] || 0)));
            unrestHit[tgt.name] = (unrestHit[tgt.name] || 0) + hit;
            tgt.happiness = Math.max(0, tgt.happiness - hit);
            effect = `incited unrest in ${tgt.name} (-${hit} happiness)`;
            ctx.notify(tgt.name, `UNREST: agitators stir your people against you (-${hit} happiness).`);
            ctx.notify(src.name, `Espionage: agitators in ${tgt.name} cost them ${hit} happiness (${pct}%).`);
          } else if (op.mission === 'gates') {
            if (!E.gates || typeof E.gates !== 'object') E.gates = {};
            E.gates[tgt.name] = R;
            effect = `bribed traitors inside ${tgt.name}: their defense -25% this round`;
            ctx.notify(src.name, `Espionage: traitors in ${tgt.name} will leave a postern open this round (defense -25%) (${pct}%). Strike now.`);
          } else if (op.mission === 'blight') {
            const frac = Math.min(0.25, 0.08 + 0.02 * n);
            const lost = Math.floor((tgt.res.food || 0) * frac);
            tgt.res.food = Math.max(0, (tgt.res.food || 0) - lost);
            effect = `blighted ${lost} of ${tgt.name}'s food`;
            ctx.notify(tgt.name, `BLIGHT: fire and rot struck your granaries in the night; ${lost} food lost.`);
            ctx.notify(src.name, `Espionage: your agents burned ${lost} of ${tgt.name}'s food (${pct}%).`);
          } else if (op.mission === 'rumor') {
            let pacted = false;
            try {
              const d = world.ext.diplomacy;
              // a pact younger than 2 rounds is too fresh to poison
              pacted = (d.pacts || []).some((x) => ((x.a === tgt.name && x.b === op.about) || (x.a === op.about && x.b === tgt.name)) && R - x.since >= 2);
              if (pacted) {
                if (!Array.isArray(d.rumors)) d.rumors = [];
                d.rumors = d.rumors.filter((r) => !((r.a === tgt.name && r.b === op.about) || (r.a === op.about && r.b === tgt.name)));
                d.rumors.push({ a: tgt.name, b: op.about, by: src.name, round: R, due: R + 1 });
              }
            } catch (_) { pacted = false; }
            const warn = `RUMOUR: whispers in your court say ${op.about} plots against you. Unless one of you orders reaffirm:["${op.about}"] (12 gold) next round, your pact will break at the end of next round.`;
            ctx.notify(tgt.name, pacted ? warn : `RUMOUR: whispers in your court say ${op.about} plots against you.`);
            if (pacted) ctx.notify(op.about, `RUMOUR: ${tgt.name}'s court is full of whispers that you plot against them. Reaffirm:["${tgt.name}"] (12 gold) next round or your pact breaks at the end of next round.`);
            effect = pacted ? `poisoned the pact between ${tgt.name} and ${op.about}` : `spread whispers about ${op.about} in ${tgt.name}`;
            ctx.notify(src.name, `Espionage: your whisperers did their work in ${tgt.name}'s court (${pct}%)${pacted ? '; their pact with ' + op.about + ' breaks next round unless reaffirmed' : ' (they hold no pact with ' + op.about + ')'}.`);
          } else if (op.mission === 'forge') {
            if (op.public) {
              for (const p of ctx.alive()) ctx.notify(p.name, p.name === op.as ? `${op.as} (public): ${op.text}  [you never said this]` : `${op.as} (public): ${op.text}`);
              try { const d = world.ext.diplomacy; if (d && Array.isArray(d.log)) d.log.push({ round: R, from: op.as, to: 'all', text: op.text }); } catch (_) {}
            } else ctx.notify(tgt.name, `${op.as} (private to you): ${op.text}`);
            E.forged.push({ round: R, by: src.name, as: op.as, to: op.public ? 'all' : tgt.name, text: op.text, caught });
            effect = `forged a ${op.public ? 'public' : 'private'} message as ${op.as}`;
            ctx.notify(src.name, `Espionage: your forged letter "from ${op.as}" was delivered (${pct}%).`);
          }
          // v4: any successful mission on the real thief exposes a frame-up pinned on the sender (crime.js exposeFrame)
          try { const c = require('./crime'); if (c && typeof c.exposeFrame === 'function') c.exposeFrame(world, src.name, tgt.name, ctx); } catch (_) { /* crime absent */ }
          ctx.log('espionage', { by: src.name, target: tgt.name, mission: op.mission, spies: n, ok: true, caught, effect });
        } else {
          effect = `${op.mission} vs ${tgt.name} failed`;
          ctx.log('espionage', { by: src.name, target: tgt.name, mission: op.mission, spies: n, ok: false, caught });
          if (!caught) ctx.notify(src.name, `Espionage: ${op.mission} vs ${tgt.name} failed (${pct}%), but your agents slipped away.`);
        }
        rep(src.name, `${op.mission} -> ${tgt.name}: ${ok ? 'OK' : 'failed'}${caught ? ', CAUGHT' : ''}`);

        // --- capture ---
        if (caught) {
          const dead = Math.min(src.pop, Math.ceil(n / 2), Math.max(3, Math.ceil(n / 4)));   // v5: half the team, at most max(3, a quarter of it)
          src.pop -= dead; es.lost = (es.lost || 0) + dead;
          es.caught++;
          const byCounter = cs > 0;
          if (byCounter) pst(tgt).caughtEnemies++;
          const named = ctx.rng() < 0.5;
          const infamy = (op.mission === 'forge' && op.public ? 5 : spec.infamy) + Math.floor(n / 4);
          if (op.mission === 'rumor') {
            // a caught rumour-monger is exposed as the source: the rumour is discredited
            try { const d = world.ext.diplomacy; if (Array.isArray(d.rumors)) d.rumors = d.rumors.filter((r) => !(r.by === src.name && r.round === R)); } catch (_) {}
            ctx.notify(tgt.name, `The whispers against ${op.about} this round were planted by spies and are discredited.`);
            if (ok) ctx.notify(op.about, `The whispers about you in ${tgt.name}'s court were traced to spies and discredited; your pact is safe.`);
          }
          const what = op.mission === 'forge' ? `a forged ${op.public ? 'public proclamation' : 'letter'} in the name of ${op.as}` : `${op.mission === 'intel' ? 'spying' : op.mission}`;
          if (named) addInfamy(src, infamy);
          else if (byCounter) src.ext.infamyHidden = (Number(src.ext.infamyHidden) || 0) + infamy;   // only the victim knows — for now
          if (named || byCounter) grantIntel(world, tgt.name, src.name, 2);   // interrogation: the victim learns the sender's ledger
          if (named) {
            const txt = `SPY CAUGHT: ${tgt.name} caught ${n > 1 ? n + ' agents' : 'an agent'} of ${src.name} (${what}). ${src.name} gains infamy.`;
            for (const p of ctx.alive()) ctx.notify(p.name, txt);
            try { const d = world.ext.diplomacy; if (d && Array.isArray(d.log)) d.log.push({ round: R, from: '(herald)', to: 'all', text: txt }); } catch (_) {}
          } else if (byCounter) {
            ctx.notify(tgt.name, `COUNTER-INTEL: your watchers caught agents of ${src.name} (${what}); ${dead} executed. You hold their ledger for 2 rounds. The world does not know — yet.`);
            ctx.notify(src.name, `Espionage: ${dead} of your agents were caught in ${tgt.name}. They know you sent them.`);
          } else {
            ctx.notify(tgt.name, `SPY CAUGHT: agents of an unknown realm were caught (${what}); ${dead} executed.`);
            ctx.notify(src.name, `Espionage: ${dead} of your agents were caught in ${tgt.name}, but they kept your name.`);
          }
          if (op.mission === 'forge') ctx.notify(op.public ? op.as : tgt.name, `FORGERY: the ${op.public ? 'proclamation' : 'letter'} this round "from ${op.as}" was a forgery${named || byCounter ? ` by ${src.name}` : ''}.`);
          if (op.mission === 'forge' && op.public && (named || byCounter)) for (const p of ctx.alive()) if (p.name !== op.as && p.name !== tgt.name) ctx.notify(p.name, `FORGERY: the proclamation "from ${op.as}" this round was a forgery.`);
          E.incidents.push({ round: R, by: src.name, against: tgt.name, mission: op.mission, named, byCounter, dead });
          ctx.log('spy_caught', { by: src.name, target: tgt.name, mission: op.mission, dead, named, byCounter, infamy: named ? infamy : 0, hiddenInfamy: !named && byCounter ? infamy : 0 });
        }
      }
      if (E.forged.length > 200) E.forged = E.forged.slice(-200);
      if (E.incidents.length > 200) E.incidents = E.incidents.slice(-200);
    },
  },

  // v4: an opened postern weakens the target's defense for the round it was bought
  modifiers(p, world) {
    try { const g = world.ext.espionage.gates; return g && g[p.name] === world.round ? { defense: -0.25 } : {}; } catch (_) { return {}; }
  },

  view(p, world) {
    const E = st(world);
    const es = pst(p);
    const L = [];
    const mine = E.intel[p.name] || {};
    const live = Object.entries(mine).filter(([, u]) => u >= world.round).map(([t, u]) => `${t} to R${u}`);
    L.push(`Espionage: intel on ${live.length ? live.join(', ') : 'nobody'} | missions ${es.sent} sent, ${es.ok} succeeded, ${es.caught} caught; enemy spies you caught ${es.caughtEnemies}; infamy ${Math.round(Number(p.ext && p.ext.infamy) || 0)}`);
    if (es.report.length) L.push('  Last round: ' + es.report.slice(0, 4).join('; '));
    return L;
  },

  publicView(p, world, ctx, seen) {
    const E = (world.ext && world.ext.espionage) || {};
    const exposed = (E.incidents || []).filter((x) => x.by === p.name && x.named).length;
    return exposed ? `spies exposed x${exposed}` : '';
  },
};
