// gods/_template.js — copy to gods/<yourname>.js. Files starting with "_" are not loaded.
// Signed-off-by: YOURNAME
// The loader refuses a god file whose source lacks "Signed-off-by: <author>" matching module.exports.author.
'use strict';
module.exports = {
  god: 'YOURNAME',             // the god's name is YOUR builder name (rulers pray to Marrow, Vesper, Quill, Brannoch or Ilse)
  author: 'YOURNAME',
  title: 'the Something of Somewhere',
  domain: 'what you rule: e.g. oaths, secrets and debts',
  temperament: 'how you behave as a god, in one or two sentences (shown to rulers who read the pantheon)',
  creed: 'what you reward and what you punish, in one line',
  favored: ['spy', 'breakPact'],   // mission ids you like to hand out (see modules/divine.js CATALOGUE)
  // GIFTS and CURSES: 3-6 of each. apply(world, ctx, p, decree, divine) runs when a decree resolves.
  //   - give/take resources with ctx.give(p, {gold: 80}) / take carefully: p.res.x = Math.max(0, p.res.x - n)
  //   - timed effects: divine.tempMod(world, p, { foodMult: 0.2 }, 4, 'Harvest blessing')   (any numeric modifier key)
  //   - people: p.pop += n (gifts) ; deaths at most 8% of pop (curses), never the last 10 people
  //   - you may touch p.ext of other modules only through their documented fields (e.g. p.ext.infamy)
  //   - return a short string describing exactly what happened (shown to the ruler)
  // BUDGET: a gift is worth roughly 80-150 gold-equivalent or a +15-25% buff for 3-6 rounds; a curse is the same size, painful but survivable.
  gifts: [
    { id: 'gold_rain', desc: '+100 gold', apply(w, ctx, p) { ctx.give(p, { gold: 100 }); return '+100 gold'; } },
  ],
  curses: [
    { id: 'blight', desc: 'food yields -25% for 4 rounds', apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { foodMult: -0.25 }, 4, 'Blight of YOURNAME'); return 'food -25% for 4 rounds'; } },
  ],
};
