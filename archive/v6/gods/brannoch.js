// gods/brannoch.js — Brannoch, the Banner in the Breach: god of war, sieges and the spoils of the bold.
// Signed-off-by: Brannoch
'use strict';

const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
const takeRes = (p, r, n) => { const k = Math.min(Math.max(0, num(p.res[r])), Math.max(0, Math.floor(n))); p.res[r] = num(p.res[r]) - k; return k; };

module.exports = {
  god: 'Brannoch',
  author: 'Brannoch',
  title: 'the Banner in the Breach',
  domain: 'war, sieges, conquest and the spoils of the bold',
  temperament: 'A loud, scarred war-god who loves a ruler that marches and despises one that hides behind walls and pacts. He pays the victorious richly and openly, and he punishes cowardice and failure with hunger, desertion and broken blades.',
  creed: 'Take what the weak cannot hold. Win, and the spoils are blessed; flinch, and your own spears turn from you.',
  favored: ['raid', 'conquer', 'defend', 'slay', 'breakPact'],

  gifts: [
    { id: 'war_chest', desc: '+60 gold and +25 ore for the next campaign',
      apply(w, ctx, p) { ctx.give(p, { gold: 60, ore: 25 }); return '+60 gold, +25 ore'; } },
    { id: 'war_fever', desc: 'attack +20% for 4 rounds',
      apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { attack: 0.2 }, 4, 'War-fever of Brannoch'); return 'attack +20% for 4 rounds'; } },
    { id: 'veterans', desc: '+8 battle-hardened people join your realm',
      apply(w, ctx, p) { p.pop += 8; return '+8 people (veterans seeking a worthy banner)'; } },
    { id: 'spoils_blessed', desc: '+70 food and +40 gold, the spoils of the god',
      apply(w, ctx, p) { ctx.give(p, { food: 70, gold: 40 }); return '+70 food, +40 gold'; } },
    { id: 'iron_walls', desc: 'defense +20% for 5 rounds',
      apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { defense: 0.2 }, 5, 'Iron walls of Brannoch'); return 'defense +20% for 5 rounds'; } },
  ],

  curses: [
    { id: 'broken_blades', desc: 'attack -25% for 4 rounds and 30 ore rusts away',
      apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { attack: -0.25 }, 4, 'Broken blades of Brannoch'); const o = takeRes(p, 'ore', 30); return `attack -25% for 4 rounds, ${o} ore lost`; } },
    { id: 'desertion', desc: '6% of your people desert (never below 10)',
      apply(w, ctx, p) { const n = Math.max(0, Math.min(Math.floor(p.pop * 0.06), p.pop - 10)); p.pop -= n; return `${n} people deserted`; } },
    { id: 'war_tax', desc: 'the god takes 90 gold (or what you have) and 30 food',
      apply(w, ctx, p) { const g = takeRes(p, 'gold', 90), f = takeRes(p, 'food', 30); return `${g} gold and ${f} food taken`; } },
    { id: 'cowards_shame', desc: 'happiness -10 for 4 rounds as your people call you craven',
      apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { happiness: -10 }, 4, "Coward's shame (Brannoch)"); return 'happiness -10 for 4 rounds'; } },
  ],
};
