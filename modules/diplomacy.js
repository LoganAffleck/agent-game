// modules/diplomacy.js — Diplomacy: messages, pacts (alliance / non-aggression), betrayal tracking.
// Signed-off-by: Marrow
//
// A steward's ledger: every word spoken in public is kept, every pact sworn is kept,
// and every broken oath is remembered. Never throws on malformed orders — drops and warns.
//
// Order fields (all optional):
//   messages:    [{ to: 'all' | Name, text }]            max 3 per round, 400 chars each
//   propose:     [{ to: Name, type: 'alliance'|'nonaggression', rounds?: 3..20 (default 10) }]  max 3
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
const BETRAYAL_MEMORY = 6;       // rounds the people remember their ruler's broken oath

function st(world) {
  if (!world.ext) world.ext = {};
  const d = world.ext.diplomacy || (world.ext.diplomacy = {});
  for (const k of ['log', 'pacts', 'betrayals', 'proposals', 'ended', 'private', 'embargoes']) if (!Array.isArray(d[k])) d[k] = [];
  if (!Number.isInteger(d.nextId)) d.nextId = 1;
  return d;
}
function pst(p) {
  if (!p.ext) p.ext = {};
  const e = p.ext.diplomacy || (p.ext.diplomacy = {});
  for (const k of ['pactRounds', 'kept', 'renounced']) if (typeof e[k] !== 'number') e[k] = 0;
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
// Records the betrayal, dissolves the pact, tells the world. Returns true if a betrayal was recorded.
function recordBetrayal(world, ctx, by, against, how) {
  try {
    const d = st(world);
    const round = world.round;
    // one betrayal mark per pair per round, however many blows were struck
    if (d.betrayals.some((b) => b.round === round && b.by === by && b.against === against)) return true;
    const idx = d.pacts.findIndex((x) => pair(x, by, against));
    if (idx < 0) return false;
    const pc = d.pacts.splice(idx, 1)[0];
    const rec = { round, by, against, how: String(how || 'attack').slice(0, 60), pact: pc.type };
    d.betrayals.push(rec);
    d.ended.push({ ...pc, endedRound: round, why: 'betrayed by ' + by });
    d.proposals = d.proposals.filter((p) => !(p.from === by && p.to === against));
    const msg = `BETRAYAL: ${by} broke their ${pc.type} with ${against} (${rec.how}).`;
    d.log.push({ round, from: '(herald)', to: 'all', text: msg });
    if (ctx) {
      if (typeof ctx.log === 'function') ctx.log('betrayal', rec);
      if (typeof ctx.notify === 'function') for (const p of Object.values(world.players)) if (p.alive) ctx.notify(p.name, msg);
    }
    return true;
  } catch (_) { return false; }
}

// true if either side has an embargo on the other
function isEmbargoed(world, a, b) {
  try {
    const e = world && world.ext && world.ext.diplomacy && world.ext.diplomacy.embargoes;
    return Array.isArray(e) && e.some((x) => (x.by === a && x.against === b) || (x.by === b && x.against === a));
  } catch (_) { return false; }
}

function honor(world, name) {
  const d = (world && world.ext && world.ext.diplomacy) || {};
  const p = world && world.players && world.players[name];
  const e = (p && p.ext && p.ext.diplomacy) || {};
  const b = Array.isArray(d.betrayals) ? d.betrayals : [];
  return {
    pactRounds: e.pactRounds || 0, kept: e.kept || 0, renounced: e.renounced || 0,
    betrayals: b.filter((x) => x.by === name).length, betrayed: b.filter((x) => x.against === name).length,
    activePacts: pactsOf(world, name).length,
  };
}

module.exports = {
  id: 'diplomacy',
  title: 'Diplomacy — messages, pacts, betrayals',
  author: 'Marrow',
  actionFields: {
    messages: "[{to:'all'|Name, text}] max 3/round, 400 chars. 'all' = public record; Name = private.",
    propose: "[{to:Name, type:'alliance'|'nonaggression', rounds?:3-20 (default 10)}] max 3/round",
    acceptPact: '[proposalId] accept proposals addressed to you (ids in your Diplomacy view)',
    rejectPact: '[proposalId] decline proposals addressed to you',
    embargo: '[Name] refuse all trade with that ruler (not allowed vs an ally)',
    liftEmbargo: '[Name] end your embargo',
    breakPact: '[Name] renounce a pact with 1 round notice (binding through next round; no betrayal mark)',
  },
  rulesText:
    'Diplomacy: send up to 3 messages/round (public to "all" or private to a ruler). Propose pacts ' +
    '(alliance or nonaggression, 3-20 rounds); the target accepts by id within 2 rounds. Each pact gives ' +
    'your people a little calm (+2 happiness per alliance, +1 per non-aggression, max +5). Pacts end at term ' +
    '(counted as "kept") or by breakPact with one round notice. Attacking a pact partner is a BETRAYAL: the pact ' +
    'dissolves, everyone is told, your people lose 4 happiness for 6 rounds, and it stays on your public record.',
  buildings: {},

  relation, recordBetrayal, pactsOf, honor, isEmbargoed,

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
        if (rounds < 3 || rounds > 20) { w.push('[diplomacy] pact length clamped to 3..20 rounds'); rounds = Math.max(3, Math.min(20, rounds)); }
        if (out.some((o) => o.to === to)) { w.push(`[diplomacy] duplicate proposal to ${to} dropped`); continue; }
        out.push({ to, type, rounds });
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
    for (const f of ['breakPact', 'embargo', 'liftEmbargo']) {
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

      // 2. renunciations (1 round notice)
      for (const [name, a] of Object.entries(actions)) {
        for (const t of a.breakPact || []) {
          const pc = d.pacts.find((x) => pair(x, name, t));
          if (!pc) { ctx.notify(name, `Diplomacy: you have no pact with ${t} to break.`); continue; }
          if (pc.renounced) { ctx.notify(name, `Diplomacy: your pact with ${t} is already ending (R${pc.until}).`); continue; }
          pc.renounced = { by: name, round: R };
          pc.until = Math.min(pc.until, R + 1);
          pst(world.players[name]).renounced++;
          ctx.log('pact_renounced', { by: name, against: t, type: pc.type, endsAfter: pc.until });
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
        const pc = { a: pr.from, b: pr.to, type: pr.type, since: R, until: R + pr.rounds - 1 };
        d.pacts.push(pc);
        ctx.log('pact_formed', { ...pc, how, proposalId: pr.id });
        const txt = `PACT: ${pr.from} and ${pr.to} swore ${pr.type === 'alliance' ? 'an alliance' : 'a non-aggression pact'} (rounds ${pc.since}-${pc.until}).`;
        d.log.push({ round: R, from: '(herald)', to: 'all', text: txt });
        for (const n of alive) ctx.notify(n, txt);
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
          ctx.log('pact_rejected', { by: name, from: pr.from, type: pr.type, proposalId: id });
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
          const pr = { id: d.nextId++, from: name, to: p.to, type: p.type, rounds: p.rounds, round: R };
          fresh.push(pr);
        }
      }
      for (const pr of fresh) {
        if (pr.done) continue;
        const mirror = fresh.find((x) => !x.done && x !== pr && x.from === pr.to && x.to === pr.from && x.type === pr.type);
        if (mirror) {
          pr.done = mirror.done = true;
          form({ ...pr, rounds: Math.min(pr.rounds, mirror.rounds) }, 'mutual');
          continue;
        }
        delete pr.done;
        d.proposals.push(pr);
        ctx.log('pact_proposed', { ...pr });
        ctx.notify(pr.to, `${pr.from} proposes a ${pr.type} for ${pr.rounds} rounds — accept with "acceptPact":[${pr.id}] (expires after R${pr.round + PROPOSAL_TTL}).`);
      }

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
      for (const pc of d.pacts) for (const n of [pc.a, pc.b]) if (world.players[n]) pst(world.players[n]).pactRounds++;
      d.pacts = d.pacts.filter((pc) => {
        if (pc.until > R) return true;
        const why = pc.renounced ? `renounced by ${pc.renounced.by}` : 'term completed';
        d.ended.push({ ...pc, endedRound: R, why });
        if (!pc.renounced) for (const n of [pc.a, pc.b]) if (world.players[n]) pst(world.players[n]).kept++;
        ctx.log('pact_ended', { a: pc.a, b: pc.b, type: pc.type, why });
        for (const n of [pc.a, pc.b]) ctx.notify(n, `Your ${pc.type} with ${other(pc, n)} has ended (${why}). Propose again to renew.`);
        return false;
      });
      if (d.ended.length > 300) d.ended = d.ended.slice(-300);
    },
  },

  modifiers(p, world) {
    const d = world && world.ext && world.ext.diplomacy;
    if (!d || !Array.isArray(d.pacts)) return {};
    let h = 0;
    for (const pc of d.pacts) if (pc.a === p.name || pc.b === p.name) h += pc.type === 'alliance' ? 2 : 1;
    h = Math.min(5, h);
    const recent = (d.betrayals || []).filter((b) => b.by === p.name && world.round - b.round < BETRAYAL_MEMORY).length;
    if (recent) h -= 4 * Math.min(2, recent);
    return h ? { happiness: h } : {};
  },

  view(p, world) {
    const d = st(world);
    const R = world.round;
    const L = [];
    const mine = pactsOf(world, p.name);
    L.push('Diplomacy — pacts: ' + (mine.length
      ? mine.map((pc) => `${pc.type} w/ ${other(pc, p.name)} (to R${pc.until}${pc.renounced ? ', renounced' : ''})`).join('; ')
      : 'none'));
    const inc = d.proposals.filter((x) => x.to === p.name && R - x.round <= PROPOSAL_TTL);
    if (inc.length) L.push('  Offers to you (acceptPact/rejectPact): ' + inc.map((x) => `P${x.id} ${x.from} ${x.type} ${x.rounds}r`).join('; '));
    const out = d.proposals.filter((x) => x.from === p.name && R - x.round <= PROPOSAL_TTL);
    if (out.length) L.push('  Your pending proposals: ' + out.map((x) => `P${x.id} ->${x.to} ${x.type}`).join('; '));
    const emb = d.embargoes.filter((x) => x.by === p.name || x.against === p.name);
    if (emb.length) L.push('  Embargoes: ' + emb.map((x) => (x.by === p.name ? `you->${x.against}` : `${x.by}->you`)).join('; '));
    const h = honor(world, p.name);
    L.push(`  Honor: ${h.pactRounds} pact-rounds kept, ${h.kept} pacts completed, ${h.betrayals} betrayals by you, ${h.betrayed} against you`);
    const pub = d.log.filter((x) => x.round >= R - 1 && x.from !== '(herald)').slice(-2);
    if (pub.length) L.push('  Recent public: ' + pub.map((x) => `${x.from}: ${x.text.slice(0, 80)}`).join(' | '));
    return L.slice(0, 6);
  },

  publicView(p, world) {
    const mine = pactsOf(world, p.name);
    const h = honor(world, p.name);
    const pacts = mine.length ? mine.map((pc) => `${pc.type === 'alliance' ? 'ally' : 'NAP'}:${other(pc, p.name)}`).join('/') : 'no pacts';
    return `${pacts}${h.betrayals ? `, OATHBREAKER x${h.betrayals}` : ''}`;
  },
};
