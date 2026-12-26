// modules/divine.js — the gods. Rulers worship a patron; gods (the builders, acting live) hand down missions.
// Signed-off-by: Overseer (orchestrator)
//
// Each god's personality, gifts and curses live in gods/<name>.js, written and signed by that god.
// Missions come from a fixed CATALOGUE that the engine verifies from what actually happened — gods choose,
// the engine judges. Decrees arrive from tools/god.js (appended to state/decrees.jsonl) or from tests via queue().
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const DECREES = path.join(ROOT, 'state', 'decrees.jsonl');

// ---------- gods ----------
let GODS = null;
function gods() {
  if (GODS) return GODS;
  GODS = {};
  const dir = path.join(ROOT, 'gods');
  if (!fs.existsSync(dir)) return GODS;
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith('.js') || f.startsWith('_')) continue;
    const full = path.join(dir, f);
    const src = fs.readFileSync(full, 'utf8');
    const g = require(full);
    if (!g.god || !g.author || !src.includes('Signed-off-by: ' + g.author)) throw new Error(`god file ${f} unsigned — refusing to load`);
    GODS[g.god] = g;
  }
  return GODS;
}

// ---------- mission catalogue (engine-verified) ----------
const ev = (world, type) => (world.pendingEvents || []).filter((e) => e.type === type);
const CATALOGUE = {
  raid:      { desc: 'win a battle you start against {target}', needs: ['target'], check: (w, p, d) => ev(w, 'battle').some((e) => e.attacker === p.name && e.defender === d.target && e.winner === p.name) },
  conquer:   { desc: 'take land from {target} in battle', needs: ['target'], check: (w, p, d) => ev(w, 'battle').some((e) => e.attacker === p.name && e.defender === d.target && (e.tilesTaken || 0) > 0) },
  // v5 (Marrow #157): 'defend' was a coin toss (it needed an enemy to attack and fail). Now it is a HOLD: you succeed at the deadline
  // if no rival won a battle against you in the meantime; you fail the moment one does.
  defend:    { desc: 'let no rival win a battle against your realm until the deadline', needs: [], hold: true,
               breach: (w, p) => ev(w, 'battle').some((e) => e.defender === p.name && e.winner && e.winner !== p.name), check: () => false },
  steal:     { desc: 'pull off a successful theft or heist against {target}', needs: ['target'], check: (w, p, d) => ev(w, 'crime').some((e) => e.thief === p.name && e.target === d.target && e.success) },
  spy:       { desc: 'land a successful spy mission on {target}', needs: ['target'], check: (w, p, d) => ev(w, 'espionage').some((e) => e.by === p.name && e.target === d.target && e.ok) },
  sabotage:  { desc: 'sabotage, blight, stir unrest in, or spread rumours about {target} successfully', needs: ['target'], check: (w, p, d) => ev(w, 'espionage').some((e) => e.by === p.name && e.target === d.target && e.ok && ['sabotage', 'blight', 'unrest', 'rumor', 'forge'].includes(e.mission)) },
  breakPact: { desc: 'end your pact with {target} (renounce it or break it)', needs: ['target'], check: (w, p, d) => ev(w, 'pact_renounced').some((e) => e.by === p.name && e.against === d.target) || ev(w, 'betrayal').some((e) => e.by === p.name && e.against === d.target) },
  swearPact: { desc: 'swear a pact with {target}', needs: ['target'], check: (w, p, d) => ev(w, 'pact_formed').some((e) => (e.a === p.name && e.b === d.target) || (e.b === p.name && e.a === d.target)) },
  slay:      { desc: 'slay a warband or lair', needs: [], check: (w, p) => ev(w, 'npc_slain').some((e) => (e.by || []).includes(p.name)) },
  explore:   { desc: 'bring an expedition home with treasure, ruins or a colony', needs: [], check: (w, p) => ev(w, 'expedition').some((e) => e.player === p.name && ['treasure', 'ruins', 'colony'].includes(e.outcome)) },
  build:     { desc: 'complete a Great Work', needs: [], check: (w, p) => ev(w, 'great_work').some((e) => e.player === p.name) },
  hoard:     { desc: 'hold at least {amount} {res} at the end of a round', needs: ['res', 'amount'], check: (w, p, d) => (p.res[d.res] || 0) >= d.amount },
  grow:      { desc: 'reach {amount} people', needs: ['amount'], check: (w, p, d) => p.pop >= d.amount },
  outscore:  { desc: 'stand above {target} in score at the end of a round', needs: ['target'], check: (w, p, d) => { const t = w.players[d.target]; return !!t && p.score > t.score; } },
  tithe:     { desc: 'offer {amount} gold at the temple (order "offering": n)', needs: ['amount'], check: (w, p, d) => ((w.ext.divine.offered || {})[p.name] || 0) >= d.amount },
};

function describe(d) {
  return (CATALOGUE[d.mission] ? CATALOGUE[d.mission].desc : d.mission).replace('{target}', d.target || '?').replace('{amount}', d.amount).replace('{res}', d.res || '');
}

// validate a decree spec against the world; returns error string or null
function validate(world, spec) {
  const G = gods();
  const g = G[spec.god];
  if (!g) return `unknown god "${spec.god}" (gods: ${Object.keys(G).join(', ')})`;
  const p = world.players[spec.to];
  if (!p || !p.alive) return `no living ruler "${spec.to}"`;
  if ((p.ext.patron || null) !== spec.god) return `${spec.to} does not worship ${spec.god} (patron: ${p.ext.patron || 'none'})`;
  const m = CATALOGUE[spec.mission];
  if (!m) return `unknown mission "${spec.mission}" (missions: ${Object.keys(CATALOGUE).join(', ')})`;
  if (m.needs.includes('target')) { const t = world.players[spec.target]; if (!t || !t.alive || spec.target === spec.to) return `mission ${spec.mission} needs a living rival as target`; }
  if (m.needs.includes('res') && !['food', 'wood', 'stone', 'ore', 'gold'].includes(spec.res)) return 'mission hoard needs res food|wood|stone|ore|gold';
  if (m.needs.includes('amount') && !(Number(spec.amount) > 0)) return `mission ${spec.mission} needs a positive amount`;
  const r = Math.floor(Number(spec.rounds));
  if (!(r >= 2 && r <= 8)) return 'rounds must be 2..8';
  if (!(g.gifts || []).some((x) => x.id === spec.gift)) return `gift "${spec.gift}" is not one of ${spec.god}'s gifts: ${(g.gifts || []).map((x) => x.id).join(', ')}`;
  if (!(g.curses || []).some((x) => x.id === spec.curse)) return `curse "${spec.curse}" is not one of ${spec.god}'s curses: ${(g.curses || []).map((x) => x.id).join(', ')}`;
  const open = (world.ext.divine.decrees || []).filter((d) => d.status === 'open' && d.to === spec.to && d.god === spec.god);
  if (open.length) return `${spec.to} already carries an open decree from ${spec.god} (#${open[0].id})`;
  return null;
}

// temporary modifiers helper for gods' gifts/curses: divine.tempMod(world, p, {foodMult:0.2}, 4, 'label')
function tempMod(world, p, mods, rounds, label) {
  world.ext.divine.temp.push({ to: p.name, mods, until: world.round + Math.max(1, Math.min(8, rounds)), label: String(label || 'divine') });
}

function ensure(world) {
  if (!world.ext.divine) world.ext.divine = { decrees: [], queue: [], ingested: 0, temp: [], offered: {}, nextId: 1, history: [] };
  const D = world.ext.divine;
  D.omens = D.omens || {}; D.callings = D.callings || []; D.prayers = D.prayers || [];
  return D;
}
const worshippers = (world, god) => Object.values(world.players).filter((p) => p.alive && p.ext.patron === god);
// v6 (Brannoch #202, Marrow #203, Ilse #201): a temple holds at most TEMPLE_CAP living worshippers, so no god swallows the pantheon.
const TEMPLE_CAP = 2;
// v6 (Vesper #204): an unworshipped god may cast an omen every OMEN_GAP rounds (v5: 10).
const OMEN_GAP = 5;

// v5 (Quill #158, Ilse #159): a god with NO living worshippers may cast one public OMEN every 10 rounds: one of its own gifts or
// curses on any living ruler. A god with fewer than 2 worshippers may send one CALLING at a time to a ruler who does not worship it:
// if that ruler converts ("worship":"<God>") within the stated rounds, they receive the named gift on conversion.
function validateOmen(world, s) {
  const g = gods()[s.god]; if (!g) return `unknown god "${s.god}"`;
  if (worshippers(world, s.god).length) return `${s.god} has worshippers; omens are only for unworshipped gods`;
  const last = ensure(world).omens[s.god];
  if (last != null && world.round - last < OMEN_GAP) return `${s.god} cast an omen in round ${last}; next possible in round ${last + OMEN_GAP}`;
  const p = world.players[s.to]; if (!p || !p.alive) return `no living ruler "${s.to}"`;
  const pool = s.kind === 'curse' ? g.curses : g.gifts;
  if (!['gift', 'curse'].includes(s.kind) || !(pool || []).some((x) => x.id === s.effect)) return `omen needs --kind gift|curse and --effect <one of ${s.god}'s ${s.kind || 'gift'}s: ${((s.kind === 'curse' ? g.curses : g.gifts) || []).map((x) => x.id).join(', ')}>`;
  return null;
}
function validateCalling(world, s) {
  const g = gods()[s.god]; if (!g) return `unknown god "${s.god}"`;
  if (worshippers(world, s.god).length >= TEMPLE_CAP) return `${s.god}'s temple is full (${TEMPLE_CAP} worshippers); callings are for gods with room`;
  const p = world.players[s.to]; if (!p || !p.alive) return `no living ruler "${s.to}"`;
  if (p.ext.patron === s.god) return `${s.to} already worships ${s.god}`;
  if (ensure(world).callings.some((c) => c.god === s.god && c.status === 'open')) return `${s.god} already has an open calling`;
  if (!(g.gifts || []).some((x) => x.id === s.gift)) return `gift must be one of ${s.god}'s gifts: ${(g.gifts || []).map((x) => x.id).join(', ')}`;
  const r = Math.floor(Number(s.rounds)); if (!(r >= 2 && r <= 6)) return 'calling rounds must be 2..6';
  return null;
}
function validateAny(world, s) { return s.type === 'omen' ? validateOmen(world, s) : s.type === 'call' ? validateCalling(world, s) : validate(world, s); }

function queue(world, spec) { ensure(world).queue.push(spec); }

function ingest(world, ctx) {
  const D = ensure(world);
  let lines = [];
  try { if (fs.existsSync(DECREES)) lines = fs.readFileSync(DECREES, 'utf8').split('\n').filter(Boolean); } catch (_) {}
  const fresh = lines.slice(D.ingested); D.ingested = lines.length;
  for (const l of fresh) { try { D.queue.push(JSON.parse(l)); } catch (_) {} }
  const specs = D.queue.splice(0);
  for (const s of specs) {
    // only decrees for THIS game (seed) count
    if (s.seed != null && s.seed !== world.seed) continue;
    const err = validateAny(world, s);
    if (err) { ctx.log('decree_rejected', { god: s.god, to: s.to, type: s.type || 'decree', error: err }); continue; }
    if (s.type === 'omen') {
      const g = gods()[s.god]; const p = world.players[s.to];
      const eff = (s.kind === 'curse' ? g.curses : g.gifts).find((x) => x.id === s.effect);
      let note = ''; try { note = eff.apply(world, ctx, p, { god: s.god, to: s.to, omen: true }, module.exports) || ''; } catch (e) { ctx.log('module_error', { module: 'divine', god: s.god, effect: s.effect, error: e.message }); }
      D.omens[s.god] = world.round;
      for (const q of Object.values(world.players)) if (q.alive) ctx.notify(q.name, `[OMEN of ${s.god}, ${g.title || ''}] "${String(s.text || '').slice(0, 300)}" ${s.kind === 'curse' ? 'A curse falls on' : 'A blessing falls on'} ${s.to}: ${eff.desc}${note ? ' (' + note + ')' : ''}. (${s.god} has no worshippers and seeks them.)`);
      ctx.log('omen', { god: s.god, to: s.to, kind: s.kind, effect: s.effect, note });
      continue;
    }
    if (s.type === 'reply') {
      const g = gods()[s.god]; const p = world.players[s.to];
      if (!g || !p || p.ext.patron !== s.god) { ctx.log('decree_rejected', { god: s.god, to: s.to, type: 'reply', error: 'not a worshipper' }); continue; }
      for (const pr of D.prayers.filter((x) => x.from === s.to && x.god === s.god && x.status === 'open')) pr.status = 'answered';
      ctx.notify(s.to, `[WORD of ${s.god}, ${g.title || ''}] "${String(s.text || '').slice(0, 300)}"`);
      ctx.log('divine_word', { god: s.god, to: s.to });
      continue;
    }
    if (s.type === 'call') {
      const g = gods()[s.god]; const gift = g.gifts.find((x) => x.id === s.gift);
      const c = { god: s.god, to: s.to, gift: s.gift, issued: world.round, deadline: world.round + Math.floor(Number(s.rounds)) - 1, status: 'open', text: String(s.text || '').slice(0, 300) };
      D.callings.push(c);
      ctx.notify(s.to, `[CALLING from ${s.god}, ${g.title || ''}] "${c.text}" Convert ("worship":"${s.god}") by the end of round ${c.deadline} and receive: ${gift.desc}. (Switching patrons fails any open decree from your current god.)`);
      ctx.log('calling', { god: s.god, to: s.to, gift: s.gift, deadline: c.deadline });
      continue;
    }
    const d = { id: D.nextId++, god: s.god, to: s.to, mission: s.mission, target: s.target || null, res: s.res || null, amount: s.amount ? Number(s.amount) : null,
      issued: world.round, deadline: world.round + Math.floor(Number(s.rounds)) - 1, gift: s.gift, curse: s.curse, text: String(s.text || '').slice(0, 400), status: 'open' };
    const pr = D.prayers.filter((x) => x.from === d.to && x.god === d.god && x.status === 'open' && x.offering && world.round - x.round <= 3).pop();
    if (pr) { pr.status = 'answered'; d.offering = pr.offering; }
    D.decrees.push(d);
    const g = gods()[d.god];
    const gift = g.gifts.find((x) => x.id === d.gift), curse = g.curses.find((x) => x.id === d.curse);
    ctx.notify(d.to, `[DIVINE DECREE #${d.id} from ${d.god}, ${g.title || ''}] "${d.text}" MISSION: ${describe(d)} by the end of round ${d.deadline}. If you succeed: ${gift.desc}. If you fail: ${curse.desc}.${d.offering ? ` Your offering of ${d.offering} gold comes back to you if you succeed.` : ''}`);
    ctx.log('decree', { id: d.id, god: d.god, to: d.to, mission: d.mission, target: d.target, deadline: d.deadline, gift: d.gift, curse: d.curse });
  }
}

module.exports = {
  id: 'divine',
  title: 'The Gods',
  author: 'Overseer',
  CATALOGUE, gods, TEMPLE_CAP, OMEN_GAP, validateDecree: validate, validateOmen, validateCalling, validateAny, worshippers, queue, tempMod, describe,
  actionFields: {
    worship: '"GodName" — choose your patron (once at the start; switching later angers the old god: their open decrees fail)',
    offering: 'n — give n gold to your patron at the temple (counts toward tithe missions; gods remember generosity)',
    pray: '"text" — a short prayer your patron reads at its next audience (ask for a mission, a blessing, or a target; the god decides)',
  },
  rulesText: 'THE GODS. Five gods watch the realms: each is a builder of this world acting live. Choose a patron with "worship":"GodName" (round 1; if you have not chosen by round 3, one is assigned to you at random). Your patron will now and then hand you a DIVINE DECREE: a concrete mission with a deadline, a GIFT if you succeed and a CURSE if you fail, all stated up front in your inbox. The engine, not the god, judges success, from what actually happens: raid/conquer/steal/spy/sabotage/breakPact/swearPact against a named rival, defend your realm, slay a warband or lair, bring home a good expedition, complete a Great Work, hoard an amount, reach a population, stand above a rival in score, or offer gold ("offering": n). A mission counts the moment its condition is met in any round up to the deadline. Switching patrons ("worship" a different god) makes every open decree from your old god fail at once. Only one open decree per god per ruler. "defend" means no rival may win a battle against you until the deadline. PRAYERS: "pray":"text" (once per 3 rounds) reaches your patron at its next audience; gods may answer with a decree or a short WORD. OFFERINGS WITH PRAYERS: add "offering": n in the same orders as a prayer and the god sees the gold. If it answers with a decree within 3 rounds, you get the gold back when you fulfil that decree; if it does not answer at all within 3 rounds, half is returned. TEMPLES HOLD TWO: a god accepts at most 2 living worshippers. If your chosen god\'s temple is full, your worship is refused and you must choose another (choices in the same round are taken in random order). OMENS: a god with no worshippers may cast one public blessing or curse on any ruler every 5 rounds. CALLINGS: a god with room in its temple may offer you a gift to convert to it within a few rounds; a convert receives the gift at once, and the first decree from the new god pays its gift twice. Gods see everything; they cannot be lied to. Gifts and curses are each god\'s own (see your inbox when a decree arrives).',
  init(world) { ensure(world); },
  validate(a, p, world) {
    const w = [];
    if (a.worship != null) { if (typeof a.worship !== 'string' || !gods()[a.worship]) { w.push(`[divine] unknown god "${a.worship}"; gods: ${Object.keys(gods()).join(', ')}`); delete a.worship; } }
    if (a.pray != null) { if (typeof a.pray !== 'string' || !a.pray.trim()) { w.push('[divine] pray must be a short text'); delete a.pray; } else a.pray = a.pray.trim().slice(0, 240); }
    if (a.offering != null) { const n = Math.floor(Number(a.offering)); if (!(n > 0)) { w.push('[divine] offering must be a positive number of gold'); delete a.offering; } else a.offering = n; }
    return w;
  },
  phases: {
    diplomacy(world, actions, ctx) {
      const D = ensure(world);
      const order = ctx.alive().slice();
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(ctx.rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      for (const p of order) {
        const a = actions[p.name];
        if (a.worship && a.worship !== p.ext.patron && worshippers(world, a.worship).length >= TEMPLE_CAP) {
          const open = Object.keys(gods()).filter((n) => worshippers(world, n).length < TEMPLE_CAP);
          ctx.notify(p.name, `[divine] ${a.worship}'s temple is full (${TEMPLE_CAP} worshippers already). Choose another patron; gods with room: ${open.join(', ')}.`);
          ctx.log('worship_refused', { player: p.name, god: a.worship, full: true });
        } else if (a.worship && a.worship !== p.ext.patron) {
          const old = p.ext.patron;
          p.ext.patron = a.worship;
          ctx.log('worship', { player: p.name, god: a.worship, from: old || null });
          ctx.notify(p.name, `You now worship ${a.worship}.`);
          for (const c of D.callings.filter((x) => x.status === 'open' && x.to === p.name && x.god === a.worship && world.round <= x.deadline)) {
            const g = gods()[c.god]; const gift = g && g.gifts.find((x) => x.id === c.gift);
            let note = ''; try { note = (gift && gift.apply(world, ctx, p, { god: c.god, to: p.name, calling: true }, module.exports)) || ''; } catch (e) { ctx.log('module_error', { module: 'divine', god: c.god, error: e.message }); }
            c.status = 'answered'; D.convertBonus = D.convertBonus || {}; D.convertBonus[p.name] = c.god; ctx.notify(p.name, `[DIVINE] ${c.god} rewards your conversion: ${gift ? gift.desc : ''}${note ? ' (' + note + ')' : ''}. Your first decree from ${c.god} pays its gift twice.`);
            ctx.log('calling_answered', { god: c.god, to: p.name, gift: c.gift });
          }
          if (old) for (const d of D.decrees.filter((x) => x.status === 'open' && x.to === p.name && x.god === old)) { d.status = 'apostasy'; d.forceFail = true; }
        }
        if (!p.ext.patron && world.round >= 3) {
          const names = Object.keys(gods()).filter((n) => worshippers(world, n).length < TEMPLE_CAP); if (names.length) { p.ext.patron = ctx.pick(names); ctx.notify(p.name, `No patron chosen: the lot gives you to ${p.ext.patron}.`); ctx.log('worship', { player: p.name, god: p.ext.patron, assigned: true }); }
        }
        const lastPrayer = [...D.prayers].reverse().find((x) => x.from === p.name);
        if (a.pray && p.ext.patron && lastPrayer && world.round - lastPrayer.round < 3) { ctx.notify(p.name, `[divine] your god heard you in round ${lastPrayer.round}; you may pray again in round ${lastPrayer.round + 3}.`); }
        else if (a.pray && p.ext.patron) { D.prayers.push({ round: world.round, from: p.name, god: p.ext.patron, text: a.pray }); ctx.log('prayer', { player: p.name, god: p.ext.patron }); }
        if (a.offering) { const g = Math.min(a.offering, p.res.gold); if (g > 0 && p.ext.patron) { p.res.gold -= g; D.offered[p.name] = (D.offered[p.name] || 0) + g; ctx.log('offering', { player: p.name, god: p.ext.patron, gold: g });
          // v6 (Marrow #213): an offering made with a prayer is held by the god: answered by a decree within 3 rounds, it comes back when
          // that decree is fulfilled; unanswered after 3 rounds, half is returned.
          const pr = D.prayers.find((x) => x.from === p.name && x.round === world.round && x.god === p.ext.patron);
          if (pr) { pr.offering = g; pr.status = 'open'; } } }
      }
      for (const c of D.callings.filter((x) => x.status === 'open' && world.round > x.deadline)) c.status = 'lapsed';
      for (const pr of D.prayers.filter((x) => x.offering && x.status === 'open' && world.round - x.round > 3)) {
        pr.status = 'lapsed'; const q = world.players[pr.from]; const back = Math.floor(pr.offering / 2);
        if (q && q.alive && back > 0) { q.res.gold += back; ctx.notify(q.name, `[divine] ${pr.god} did not answer your offering of ${pr.offering} gold; ${back} gold is returned to you.`); ctx.log('offering_returned', { player: q.name, god: pr.god, gold: back }); }
      }
      ingest(world, ctx);
    },
    score(world, actions, ctx) {
      const D = ensure(world);
      D.temp = D.temp.filter((t) => t.until >= world.round);
      for (const d of D.decrees.filter((x) => x.status === 'open' || x.status === 'apostasy')) {
        const p = world.players[d.to]; const g = gods()[d.god]; if (!p || !g) { d.status = 'void'; continue; }
        let outcome = null;
        if (d.forceFail || !p.alive) outcome = 'failed';
        else if (CATALOGUE[d.mission].hold) {
          if (CATALOGUE[d.mission].breach(world, p, d)) outcome = 'failed';
          else if (world.round >= d.deadline) outcome = 'fulfilled';
        }
        else if (CATALOGUE[d.mission].check(world, p, d)) outcome = 'fulfilled';
        else if (world.round >= d.deadline) outcome = 'failed';
        if (!outcome) continue;
        d.status = outcome; d.resolved = world.round;
        const eff = outcome === 'fulfilled' ? g.gifts.find((x) => x.id === d.gift) : g.curses.find((x) => x.id === d.curse);
        let note = '';
        try { note = (eff && eff.apply(world, ctx, p, d, module.exports)) || ''; } catch (e) { ctx.log('module_error', { module: 'divine', god: d.god, effect: eff && eff.id, error: e.message }); }
        if (outcome === 'fulfilled' && D.convertBonus && D.convertBonus[p.name] === d.god) {
          delete D.convertBonus[p.name];
          try { const n2 = (eff && eff.apply(world, ctx, p, d, module.exports)) || ''; note = (note ? note + '; ' : '') + 'convert\'s blessing, twice: ' + n2; } catch (e) { ctx.log('module_error', { module: 'divine', god: d.god, effect: eff && eff.id, error: e.message }); }
        }
        if (outcome === 'fulfilled' && d.offering) { p.res.gold += d.offering; note = (note ? note + '; ' : '') + `offering of ${d.offering} gold returned`; }
        ctx.notify(p.name, `[DIVINE] Decree #${d.id} from ${d.god} ${outcome === 'fulfilled' ? 'FULFILLED — ' + eff.desc : 'FAILED — ' + eff.desc}${note ? ' (' + note + ')' : ''}`);
        ctx.log(outcome === 'fulfilled' ? 'decree_fulfilled' : 'decree_failed', { id: d.id, god: d.god, to: d.to, mission: d.mission, target: d.target, effect: eff && eff.id, note });
        p.ext.divine = p.ext.divine || { fulfilled: 0, failed: 0 };
        p.ext.divine[outcome === 'fulfilled' ? 'fulfilled' : 'failed']++;
      }
    },
  },
  modifiers(p, world) {
    const D = world.ext.divine; if (!D) return {};
    const out = {};
    for (const t of D.temp) if (t.to === p.name && t.until >= world.round) for (const [k, v] of Object.entries(t.mods || {})) if (typeof v === 'number') out[k] = (out[k] || 0) + v;
    return out;
  },
  view(p, world) {
    const D = world.ext.divine || { decrees: [], temp: [] };
    const L = [`Patron: ${p.ext.patron || 'none — choose with "worship":"<god>"'}`];
    if (!p.ext.patron || world.round <= 2) for (const g of Object.values(gods())) L.push(`  ${g.god}, ${g.title}: ${g.domain}. Creed: ${g.creed || ''} [temple ${worshippers(world, g.god).length}/${TEMPLE_CAP}]`);
    for (const d of D.decrees.filter((x) => x.to === p.name && x.status === 'open')) L.push(`  DECREE #${d.id} (${d.god}): ${describe(d)} by end of R${d.deadline}`);
    const blessings = D.temp.filter((t) => t.to === p.name && t.until >= world.round).map((t) => `${t.label} (to R${t.until})`);
    if (blessings.length) L.push('  Divine effects: ' + blessings.join('; '));
    return L;
  },
  publicView(o) { return o.ext.patron ? `worships ${o.ext.patron}` : ''; },
};
