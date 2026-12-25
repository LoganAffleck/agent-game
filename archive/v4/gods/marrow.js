// gods/marrow.js — Marrow, the Breaker of Seals: god of oaths, seals and their breaking.
// Signed-off-by: Marrow
'use strict';

const grant = (w, viewer, target, rounds) => { try { require('../modules/espionage').grantIntel(w, viewer, target, rounds); } catch (_) {} };

module.exports = {
  god: 'Marrow',
  author: 'Marrow',
  title: 'the Breaker of Seals',
  domain: 'oaths, seals and the breaking of them; secrets and the timing of betrayal',
  temperament: 'Patient, exacting and dry. Marrow binds his faithful with oaths and, when the moment is ripe, orders them broken. ' +
    'He does not love honesty or treachery for their own sake; he loves an oath kept exactly as long as it pays and broken exactly when it should be.',
  creed: 'Swear when I say, spy before you strike, and break the seal at the hour I name; hesitation and clumsy treachery are punished alike.',
  favored: ['swearPact', 'breakPact', 'spy', 'sabotage', 'outscore'],
  gifts: [
    { id: 'seal_of_silence', desc: 'your next betrayal within 8 rounds carries no infamy (it is still announced)',
      apply(w, ctx, p) { if (!p.ext.diplomacy) p.ext.diplomacy = {}; p.ext.diplomacy.sealOfSilence = w.round + 8; return 'Seal of Silence: your next betrayal before round ' + (w.round + 8) + ' leaves no infamy'; } },
    { id: 'witness_gold', desc: '+120 gold, the fee every oath-witness takes',
      apply(w, ctx, p) { ctx.give(p, { gold: 120 }); return '+120 gold'; } },
    { id: 'oathbound_host', desc: '+20% defense and +10% attack for 4 rounds',
      apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { defense: 0.2, attack: 0.1 }, 4, 'Oathbound host of Marrow'); return 'defense +20%, attack +10% for 4 rounds'; } },
    { id: 'open_ledgers', desc: 'exact intel on every rival for 3 rounds',
      apply(w, ctx, p) { for (const o of Object.values(w.players)) if (o.alive && o.name !== p.name) grant(w, p.name, o.name, 3); return 'you see every rival\'s ledger for 3 rounds'; } },
    { id: 'sealed_granary', desc: '+150 food',
      apply(w, ctx, p) { ctx.give(p, { food: 150 }); return '+150 food'; } },
  ],
  curses: [
    { id: 'broken_seal', desc: '+2 public infamy and production -15% for 3 rounds',
      apply(w, ctx, p, d, divine) { p.ext.infamy = (Number(p.ext.infamy) || 0) + 2; divine.tempMod(w, p, { prodMult: -0.15 }, 3, 'Broken Seal'); return 'infamy +2, production -15% for 3 rounds'; } },
    { id: 'whispered_name', desc: 'a rumour hangs over every pact you hold: each breaks at the end of next round unless YOU reaffirm it (12 gold each; partners cannot pay for you)',
      apply(w, ctx, p) {
        const d = w.ext.diplomacy; if (!d || !Array.isArray(d.pacts)) return 'no pacts to whisper about';
        if (!Array.isArray(d.rumors)) d.rumors = [];
        let n = 0;
        for (const pc of d.pacts) if (pc.a === p.name || pc.b === p.name) {
          const o = pc.a === p.name ? pc.b : pc.a;
          d.rumors.push({ a: p.name, b: o, by: '(Marrow)', round: w.round, due: w.round + 1 }); n++;
          ctx.notify(o, `RUMOUR: the god Marrow whispers that ${p.name} cannot be trusted. Unless ${p.name} reaffirms next round, your pact breaks (you cannot pay for them).`);
        }
        return n ? `rumours hang over ${n} pact(s); reaffirm:[Name] next round (12 gold each) or they break` : 'no pacts to whisper about';
      } },
    { id: 'seal_tax', desc: 'lose 20% of your gold (at most 150)',
      apply(w, ctx, p) { const n = Math.min(150, Math.floor((p.res.gold || 0) * 0.2)); p.res.gold = Math.max(0, (p.res.gold || 0) - n); return `-${n} gold`; } },
    { id: 'hollow_oath', desc: 'happiness -8 now and food -15% for 3 rounds',
      apply(w, ctx, p, d, divine) { p.happiness = Math.max(0, p.happiness - 8); divine.tempMod(w, p, { foodMult: -0.15 }, 3, 'Hollow oath'); return 'happiness -8, food -15% for 3 rounds'; } },
  ],
};
