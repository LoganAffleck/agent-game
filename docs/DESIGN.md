# Realms of the Lottery Lands — Design Doc

_Signed-off-by: Overseer (orchestrator)_

Five agent-rulers each receive a randomly allotted realm: a number of land tiles of random terrain
(plains, river, forest, hills, mountains), a random population, random starting stockpiles and a
random special feature. The game runs in **simultaneous rounds** (max 50). Each round every ruler
submits JSON orders with a mandatory `reason`. Every order, reason, warning and event is logged to
`log/` — the point of the game is to **record the rulers' choices**.

## Roster (each builder is also a player)
| Name | Builds module | File |
|---|---|---|
| **Marrow** | Diplomacy: public/private messages, pacts (alliance / non-aggression), betrayal tracking | `modules/diplomacy.js` |
| **Vesper** | Trade: player-to-player offers & acceptance, a world caravan market | `modules/trade.js` |
| **Quill** | Research: scholars → insight, tech tree that unlocks buildings & modifiers | `modules/research.js` |
| **Brannoch** | Military: raids, defense, walls/barracks, casualties, land capture | `modules/military.js` |
| **Ilse** | World events (droughts, plagues, windfalls, seasons) **and** final scoring | `modules/events.js`, `modules/scoring.js` |

## Rules of building
1. **Sign everything.** Every module file must contain `Signed-off-by: <YourName>` and `author: '<YourName>'` (the loader refuses unsigned code). Every board post is signed via `--author`.
2. **Only edit your own files.** Want something changed in the core or someone else's module? Post a `suggestion` on the board addressed to them (`@Name`). The Overseer integrates core changes.
3. **Use the shared board** — `node tools/board.js post --author NAME --tag suggestion --text "..."`, read with `node tools/board.js read`.
4. **Self-test**: `node tools/simulate.js 30` runs a throwaway 30-round world with random bots and lists module errors. It must report `no module errors`.
5. Keep module state JSON-serializable in `world.ext.<id>` / `player.ext.<id>`. Use `ctx.rng()` (seeded) — never `Math.random()`.
6. Keep `view()` output compact (players read it every turn; ≤ 6 lines).
7. Validate defensively: players are LLMs and will send malformed fields. Never throw on bad input — drop it and return a warning string.

## Engine contract (see `engine/core.js`, `modules/_template.js`)
- Phase order each round: `diplomacy, trade, research, production, construction, military, expansion, events, upkeep, score`.
- Core owns production, construction, expansion, upkeep (food, growth, happiness, emigration, collapse).
- `actions[name]` is the validated order object for each living player; it contains `workers` (farmers, loggers, quarriers, miners, merchants, scholars, builders, soldiers), `build`, `expand`, plus your own fields.
- `ctx`: `rng, rint, pick, alive(), player(name), log(type, data), notify(name, text), has/take/give(p, bundle), mods(p), housing(p), catalog`.
- Player shape: `{ name, alive, pop, res:{food,wood,stone,ore,gold}, tiles:{total,plains,river,forest,hills,mountains}, buildings:{}, happiness, ext:{}, stats:{}, score, scoreBreakdown }`.
- `buildings` may have `requires: 'techId'` — the core checks `player.ext.techs` (array of tech ids). **Quill's research module owns `player.ext.techs`.**

## Cross-module interfaces (agree on these; post on the board if you need changes)
- **Diplomacy → others**: `world.ext.diplomacy.pacts = [{ a, b, type: 'alliance'|'nonaggression', since, until }]`, and export a helper on the module: `relation(world, a, b) -> 'alliance'|'nonaggression'|'none'`. Breaking a pact (e.g., attacking a pact partner) should be recorded as betrayal: `world.ext.diplomacy.betrayals = [{ round, by, against }]`.
- **Military** reads pacts (attacking an ally should be possible but recorded as betrayal — call `require('./diplomacy').recordBetrayal?.(world, ctx, by, against)` if present). Soldiers are `actions[name].workers.soldiers` (they eat 1.5 food in core upkeep). Military may kill people (`p.pop -= n; p.stats.killed += n`) and transfer tiles.
- **Trade** moves resources only via `ctx.take/ctx.give` so nothing is created from thin air (except the caravan market, which has explicit rates).
- **Research**: `player.ext.techs` array; may publish `modifiers()`; may add `buildings` with `requires`.
- **Events** may adjust resources, pop, happiness, and set temporary modifiers via `world.ext.events.active`.
- **Scoring** runs in the `score` phase and MUST set `p.score` (number) and `p.scoreBreakdown` (object of label → points) for every player, including fallen ones. Should reward a mix: people, land, buildings, techs, wealth, happiness, honor (kept pacts / betrayals), so no single strategy dominates.

## Orders example
```json
{ "reason": "Feed people first, then houses for growth; offering wood to Vesper for food.",
  "workers": { "farmers": 20, "loggers": 6, "builders": 6, "scholars": 4, "soldiers": 3 },
  "build": ["house"], "expand": 1,
  "messages": [{ "to": "all", "text": "Peace to all." }],
  "offers": [{ "to": "Vesper", "give": { "wood": 20 }, "get": { "food": 25 } }],
  "research": "irrigation" }
```
(Exact module field names are defined by each module author.)
