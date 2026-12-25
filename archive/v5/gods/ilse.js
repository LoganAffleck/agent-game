// gods/ilse.js — Ilse, the Hungry Sky: goddess of storms, harvests and the lean years.
// Signed-off-by: Ilse
'use strict';
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : 0);
const SOIL = ['plains', 'river', 'forest'];

module.exports = {
  god: 'Ilse',
  author: 'Ilse',
  title: 'the Hungry Sky',
  domain: 'storms, harvests, famine and the taking of what the land will not give',
  temperament: 'Capricious and unsentimental. The sky gives to those who reach for it and starves those who wait; she sends her faithful out to raid, rob and hoard when the lean years come, and remembers who obeyed.',
  creed: 'Reward the bold who take bread in a hungry year; punish the timid who sit on empty fields.',
  favored: ['raid', 'steal', 'hoard', 'sabotage', 'explore', 'outscore'],
  gifts: [
    { id: 'golden_harvest', desc: 'food yields +25% for 4 rounds', apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { foodMult: 0.25 }, 4, 'Golden harvest of Ilse'); return 'food +25% for 4 rounds'; } },
    { id: 'storm_wrack', desc: '+100 gold washed up by the storm', apply(w, ctx, p) { ctx.give(p, { gold: 100 }); return '+100 gold'; } },
    { id: 'tailwind', desc: 'attack +20% for 4 rounds (the wind at your back)', apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { attack: 0.2 }, 4, 'Tailwind of Ilse'); return 'attack +20% for 4 rounds'; } },
    {
      id: 'sweet_rain', desc: 'soil restored to full fertility, +40 food',
      apply(w, ctx, p) {
        const s = p.ext && p.ext.weather && p.ext.weather.soil;
        if (s && typeof s === 'object') for (const t of SOIL) if (typeof s[t] === 'number') s[t] = 1;
        ctx.give(p, { food: 40 });
        return 'all soil back to 100% fertility, +40 food';
      },
    },
    {
      id: 'drifters', desc: '+8 people blown in by the storms (if housing allows; otherwise +60 food)',
      apply(w, ctx, p) {
        const room = Math.max(0, ctx.housing(p) - p.pop);
        const n = Math.min(8, room);
        if (n > 0) { p.pop += n; return `+${n} people`; }
        ctx.give(p, { food: 60 }); return 'no room for drifters: +60 food instead';
      },
    },
  ],
  curses: [
    { id: 'blight', desc: 'food yields -25% for 4 rounds', apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { foodMult: -0.25 }, 4, 'Blight of Ilse'); return 'food -25% for 4 rounds'; } },
    {
      id: 'hail', desc: 'hail ruins 15% of your food and wood (at most 150 of each)',
      apply(w, ctx, p) {
        const f = Math.min(150, Math.floor(num(p.res.food) * 0.15)), wd = Math.min(150, Math.floor(num(p.res.wood) * 0.15));
        p.res.food = Math.max(0, num(p.res.food) - f); p.res.wood = Math.max(0, num(p.res.wood) - wd);
        return `hail ruined ${f} food and ${wd} wood`;
      },
    },
    {
      id: 'tired_earth', desc: 'all soil loses 15 points of fertility (floor 50%)',
      apply(w, ctx, p) {
        p.ext = p.ext || {}; p.ext.weather = p.ext.weather || {};
        const s = (p.ext.weather.soil = p.ext.weather.soil && typeof p.ext.weather.soil === 'object' ? p.ext.weather.soil : {});
        for (const t of SOIL) s[t] = Math.max(0.5, (typeof s[t] === 'number' ? s[t] : 1) - 0.15);
        return 'all soil -15% fertility';
      },
    },
    {
      id: 'lightning', desc: 'lightning destroys one building (never a wonder or Great Work) and -5 happiness',
      apply(w, ctx, p) {
        const pool = Object.entries(p.buildings || {}).filter(([k, v]) => num(v) > 0 && k !== 'grand_library');
        p.happiness = Math.max(0, num(p.happiness) - 5);
        if (!pool.length) return 'lightning struck empty ground; -5 happiness';
        const [k] = pool[Math.floor(ctx.rng() * pool.length)];
        p.buildings[k] -= 1; if (p.buildings[k] <= 0) delete p.buildings[k];
        return `lightning destroyed a ${k}; -5 happiness`;
      },
    },
    {
      id: 'fever_wind', desc: 'a fever wind kills 5% of your people (never below 10)',
      apply(w, ctx, p) {
        const n = Math.max(0, Math.min(Math.floor(p.pop * 0.05), p.pop - 10));
        p.pop -= n;
        return `${n} people died of the fever wind`;
      },
    },
  ],
};
