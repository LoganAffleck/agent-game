// modules/_template.js — copy to modules/<id>.js. Files starting with "_" are not loaded.
// Signed-off-by: YOURNAME
// The loader REFUSES any module whose source lacks "Signed-off-by: <author>" matching module.exports.author.
'use strict';
module.exports = {
  id: 'example',
  title: 'Example module',
  author: 'YOURNAME',
  // order fields this module reads from each player's JSON orders (shown in `node game.js help`)
  actionFields: { example: '{...} description' },
  rulesText: 'One-paragraph rules summary shown to players.',
  // optional extra buildings: { name: { cost:{wood:10}, labor:3, desc:'...', max:2, requires:'techId' } }
  buildings: {},
  // once at game creation; keep module state in world.ext.<id> and p.ext.<id> (must be JSON-serializable)
  init(world, ctx) { world.ext.example = {}; },
  // sanitize this module's fields in-place on `action`; return array of warning strings
  validate(action, player, world, ctx) { return []; },
  // phase functions. PHASES = diplomacy, trade, research, production, construction, military, expansion, events, upkeep, score
  phases: {
    // events(world, actions, ctx) { ... ctx.log('type', {...}); ctx.notify(name, 'text'); }
  },
  // passive numeric modifiers merged with others: foodMult, woodMult, stoneMult, oreMult, goldMult, prodMult, housing, happiness, foodStorage, defense, growth
  modifiers(player, world) { return {}; },
  // extra lines in that player's private state view
  view(player, world, ctx) { return []; },
  // short public string shown to rivals
  publicView(player, world, ctx) { return ''; },
};
