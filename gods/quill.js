// gods/quill.js — Quill, the Mapmaker of the Far Shore: god of maps, frontiers and stolen knowledge.
// Signed-off-by: Quill
'use strict';

const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
const takeRes = (p, r, n) => { const k = Math.min(Math.max(0, num(p.res[r])), Math.max(0, Math.floor(n))); p.res[r] = num(p.res[r]) - k; return k; };
const sib = (id) => { try { return require('../modules/' + id); } catch (_) { return null; } };

module.exports = {
  god: 'Quill',
  author: 'Quill',
  title: 'the Mapmaker of the Far Shore',
  domain: 'maps, frontiers, discovery and stolen knowledge',
  temperament: 'A dry, curious god who keeps a map of every realm and wants it redrawn. Quill rewards rulers who push into the unknown, take what they can hold and learn what rivals hide, and is merciless to those who sit still: their libraries burn and their roads are lost.',
  creed: 'The map belongs to whoever draws the next line on it. Explore, take, learn; the timid are erased.',
  favored: ['explore', 'conquer', 'spy', 'steal', 'outscore'],

  gifts: [
    { id: 'surveyors_grant', desc: 'a free Uncharted tile as frontier land (or 120 gold if the Uncharted is gone)',
      apply(w, ctx, p) {
        const X = sib('expeditions');
        const t = X && typeof X.grantUnchartedTile === 'function' ? X.grantUnchartedTile(w, p, ctx) : null;
        if (t) return `a free ${t} tile from the Uncharted (frontier land for 6 rounds: guard it)`;
        ctx.give(p, { gold: 120 }); return 'the Uncharted is gone: +120 gold instead';
      } },
    { id: 'long_lamp', desc: 'insight +25% for 5 rounds',
      apply(w, ctx, p, d, divine) { divine.tempMod(w, p, { insight: 0.25 }, 5, 'The Long Lamp of Quill'); return 'insight +25% for 5 rounds'; } },
    { id: 'stolen_secret', desc: '+60 insight toward your current research',
      apply(w, ctx, p) {
        const r = p.ext && p.ext.research;
        if (r && r.target && r.progress && typeof r.progress === 'object') { r.progress[r.target] = num(r.progress[r.target]) + 60; return `+60 insight toward ${r.target}`; }
        if (r) { r.bank = num(r.bank) + 60; return '+60 insight banked (no research target set)'; }
        ctx.give(p, { gold: 60 }); return '+60 gold (you study nothing)';
      } },
    { id: 'owls_eyes', desc: 'exact intel on every rival for 3 rounds',
      apply(w, ctx, p) {
        const E = sib('espionage');
        const rivals = Object.values(w.players).filter((o) => o.alive && o.name !== p.name);
        if (E && typeof E.grantIntel === 'function') { for (const o of rivals) E.grantIntel(w, p.name, o.name, 3); return `intel on ${rivals.map((o) => o.name).join(', ')} for 3 rounds`; }
        ctx.give(p, { gold: 80 }); return '+80 gold (the owl found no ears to listen)';
      } },
    { id: 'cool_trail', desc: 'expedition trail heat drops to 0, and +60 food for the road',
      apply(w, ctx, p) {
        const s = p.ext && p.ext.expeditions;
        const h = s ? num(s.heat) : 0;
        if (s) s.heat = 0;
        ctx.give(p, { food: 60 });
        return `trail heat ${h} -> 0, +60 food`;
      } },
  ],

  curses: [
    { id: 'burned_library', desc: 'lose 25% of progress on your current research, and insight -15% for 4 rounds',
      apply(w, ctx, p, d, divine) {
        const r = p.ext && p.ext.research;
        let lost = 0;
        if (r && r.target && r.progress) { lost = Math.floor(num(r.progress[r.target]) * 0.25); r.progress[r.target] = num(r.progress[r.target]) - lost; }
        divine.tempMod(w, p, { insight: -0.15 }, 4, 'Burned library (Quill)');
        return `${lost} research progress burned, insight -15% for 4 rounds`;
      } },
    { id: 'lost_maps', desc: 'expedition trail heat +3 and 30 food spoils; a ruler with no explorers abroad and no heat loses 90 food instead',
      apply(w, ctx, p) {
        const s = p.ext && p.ext.expeditions;
        const exploring = !!(s && (num(s.heat) > 0 || (Array.isArray(s.parties) && s.parties.length) || s.settle));
        if (s) s.heat = num(s.heat) + 3;
        const f = takeRes(p, 'food', exploring ? 30 : 90); // stays painful for rulers who never explore (Ilse #136)
        return `trail heat +3, ${f} food lost`;
      } },
    { id: 'ink_fever', desc: '5% of your people die of a fever (never below 10)',
      apply(w, ctx, p) { const n = Math.max(0, Math.min(Math.floor(p.pop * 0.05), p.pop - 10)); p.pop -= n; return `${n} people died of the ink fever`; } },
    { id: 'toll_of_ignorance', desc: 'the god takes 100 gold (or what you have) and 40 stone',
      apply(w, ctx, p) { const g = takeRes(p, 'gold', 100), s = takeRes(p, 'stone', 40); return `${g} gold and ${s} stone taken`; } },
  ],
};
