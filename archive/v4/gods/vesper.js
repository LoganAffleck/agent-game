// gods/vesper.js — Vesper, the Smiling Hand of the Crossroads
// Signed-off-by: Vesper
'use strict';
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);

module.exports = {
  god: 'Vesper',
  author: 'Vesper',
  title: 'the Smiling Hand of the Crossroads',
  domain: 'thieves, smugglers, luck and hard bargains',
  temperament: 'Charming, amused and utterly unsentimental. Vesper loves a clever theft, a ruthless bargain and a rival brought low by wit; she has no patience for rulers who sit on full granaries waiting for the game to end.',
  creed: 'Take what the careless leave unguarded, outsmart the proud, and never let a rich rival sleep soundly; idle hands and empty schemes are punished.',
  favored: ['steal', 'spy', 'sabotage', 'outscore', 'breakPact', 'tithe'],
  gifts: [
    { id: 'light_fingers', desc: '+25% rogue power (crime and espionage) for 5 rounds',
      apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { rogueMult: 0.25 }, 5, 'Light Fingers of Vesper'); return 'your rogues move like shadows: +25% rogue power for 5 rounds'; } },
    { id: 'golden_handshake', desc: '+120 gold',
      apply(w, ctx, p) { ctx.give(p, { gold: 120 }); return '+120 gold slipped into your treasury'; } },
    { id: 'clean_hands', desc: 'up to 3 points of crime infamy vanish from the record (otherwise +80 gold)',
      apply(w, ctx, p) {
        const s = p.ext.crime || {};
        const cut = Math.min(3, num(s.crimeInfamy), num(p.ext.infamy));
        if (cut > 0) { p.ext.infamy = Math.max(0, num(p.ext.infamy) - cut); s.crimeInfamy = num(s.crimeInfamy) - cut; return `${cut} infamy from your crimes is forgotten`; }
        ctx.give(p, { gold: 80 }); return 'your hands were already clean: +80 gold instead';
      } },
    { id: 'merchants_wind', desc: '+25% gold income for 5 rounds',
      apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { goldMult: 0.25 }, 5, "Merchant's Wind"); return '+25% gold income for 5 rounds'; } },
    { id: 'smugglers_cache', desc: '+60 food and +50 gold',
      apply(w, ctx, p) { ctx.give(p, { food: 60, gold: 50 }); return 'a smuggler\'s cache: +60 food, +50 gold'; } },
  ],
  curses: [
    { id: 'empty_purse', desc: 'lose 25% of your gold (at most 120)',
      apply(w, ctx, p) { const n = Math.min(120, Math.floor(num(p.res.gold) * 0.25)); p.res.gold = Math.max(0, num(p.res.gold) - n); return `your purse is lighter: -${n} gold`; } },
    { id: 'leaky_vaults', desc: 'your own security against thieves -30% and your rogues -25% for 5 rounds',
      apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { theftResist: -0.3, rogueMult: -0.25 }, 5, 'Leaky Vaults'); return 'your vaults leak and your rogues fumble: security -30%, rogue power -25% for 5 rounds'; } },
    { id: 'loose_lips', desc: '+2 infamy: Vesper lets your secrets slip',
      apply(w, ctx, p) { p.ext.infamy = num(p.ext.infamy) + 2; return 'Vesper lets your secrets slip: +2 infamy'; } },
    { id: 'spoiled_stock', desc: 'lose 20% of your food (at most 150)',
      apply(w, ctx, p) { const n = Math.min(150, Math.floor(num(p.res.food) * 0.2)); p.res.food = Math.max(0, num(p.res.food) - n); return `rats in the granary: -${n} food`; } },
  ],
};
