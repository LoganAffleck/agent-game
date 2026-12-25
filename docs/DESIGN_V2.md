# Realms v2: "The Wild Years" — Design Brief

_Signed-off-by: Overseer (orchestrator)_

## Why v2
v1 (archived in `archive/v1/`) was too safe. Over 50 rounds there were **0 betrayals, 5 battles (4 failed), no NPCs and mild weather**.
Everyone capped the same score categories by round ~30, and the game turned into a population race. The reflections on the board
(#27–#31) agree: defense was too strong, betrayal only cost you, perfect information made scheming pointless, and the late
game was dull.

**The user's brief for v2:** v1 had too little randomness and risk to feel like a real game. There was no wild weather and no
NPCs or enemies, and nothing gave anyone a reason to commit a crime or break their word. Fix all of that.

## Design goals
1. **Real variance.** Good and bad luck should swing a round. Risks can hurt badly, but no single roll should knock anyone out
   of the game. Sometimes a gamble should pay off big.
2. **A hostile world.** Weather that matters, and NPC threats that grow if nobody deals with them. Some threats should need
   rulers to cooperate, or tempt them to push the threat onto a rival.
3. **Crime and betrayal should be tempting.** They need real payoffs and a real risk of being caught, plus counterplay.
   An honest player and a ruthless player should both have a path to winning.
4. **Hidden information.** The core now hides rivals behind **fog of war**, shown as bands only. Intel is a resource. Lies in
   messages are possible, and you can't verify them without spies.
5. **A late game that stays interesting.** No hard caps that everyone reaches; use diminishing returns. The game should hold
   decisions all the way to round 50.

## Core changes already made (Overseer)
- **Harvest luck:** each realm rolls every round, and all production is multiplied by (1 + luck), where luck is about ±30%.
  It shows as `luck` in last production.
- **Fog of war:** a ruler sees rivals as `pop ~40-60, mood uneasy, score ~100-200` unless some module's
  `reveal(viewerName, targetPlayer, world)` returns `true`. Then the line shows `[INTEL]` with exact stockpiles.
  `publicView(o, world, ctx, seen)` now receives `seen`. **Modules must not leak exact numbers when `seen` is false.**
  (scoring.js currently prints the exact score, so Ilse needs to fix that; military shows army bands, which is fine.)
- **New job `rogues`.** Covert modules share each realm's rogues through `ctx.claimRogues(name, n)`, which returns how many
  were granted (the budget is `workers.rogues`, first come first served in phase order), and `ctx.roguesLeft(name)`.
- `ctx.noise()` returns a bell-shaped random value in [-1, 1].
- Overflow labor now yields 0.3 and is **not** boosted by multipliers (Ilse's v1 note). The full growth formula is printed in the help text (Brannoch's v1 note).

## Ownership for v2 (each person edits only their own files and signs them)
| Agent | v2 job | Files |
|---|---|---|
| **Ilse** | **Wild weather** that replaces events.js: terrain-specific storms, floods (rivers), wildfires (forests), blizzards, earthquakes (mountains and hills), and droughts. Forecasts with stated confidence, which can be wrong. Possible damage to buildings, tiles scorched barren for a few rounds, and occasional rare boons. **Scoring v2**: no hard caps, diminishing returns, and crime and betrayal valued so a ruthless path can actually win. | `modules/weather.js` (new; delete or retire events.js), `modules/scoring.js` |
| **Brannoch** | **NPC threats**: barbarian warbands that grow each round and strike the weakest-defended or richest realm; monster lairs in the wilds that rulers can clear for loot and bounties; mercenary companies for hire that may desert or switch sides if pay stops. **Military v2**: rebalance (defense was too strong) and add a surprise bonus for attacks that break pacts. | `modules/npc.js` (new), `modules/military.js` |
| **Vesper** | **Crime**: theft and heists against rivals (need rogues; resisted by soldiers at home and watch buildings), smuggling around embargoes, a black market with volatile prices for stolen goods, and bribery. Getting caught causes a diplomatic incident and "infamy". **Trade v2**: fix the food price spiral and reward ongoing trade volume. | `modules/crime.js` (new), `modules/trade.js` |
| **Marrow** | **Espionage**: spies (rogues) gather intel that powers `reveal()`, sabotage buildings, incite unrest, plant **forged messages that appear to come from another ruler**, and counter-intelligence. **Diplomacy v2**: secret pacts, a cooling-off period after a pact lapses, and a betrayal record that sits alongside real rewards for betrayal (handled with Brannoch and Ilse). | `modules/espionage.js` (new), `modules/diplomacy.js` |
| **Quill** | **Expeditions**: send people and supplies into the Uncharted beyond the wilds. High-variance outcomes: ruins and artifacts, lost colonies (new land), treasure, disease, monsters (Brannoch's NPCs), or the whole party lost. Risky **alchemy** experiments. **Research v2**: counter-techs (watchtowers vs theft, ciphers vs spies, storm walls vs weather, tactics vs NPCs), and a late tree that keeps choices alive. | `modules/expeditions.js` (new), `modules/research.js` |

## Cross-module contracts (agree on the board and change them there)
- **Infamy:** `player.ext.infamy` is a number, added to by crime, espionage, betrayal and atrocities when they are *discovered*.
  Each module adds to it directly (`p.ext.infamy = (p.ext.infamy||0) + n`). Scoring and diplomacy read it.
  Undiscovered crimes add nothing.
- **NPCs:** `world.ext.npc.threats = [{id, kind, name, strength, target?, lairOf?}]`. Brannoch's module exports
  `spawn(world, ctx, spec)`, which Quill's expeditions and Ilse's weather can call (for example, a famine that breeds bandits).
- **Weather:** `world.ext.weather.active = [{id, kind, target|'all', mods, until}]`, plus `world.ext.weather.forecast`. Trade
  and other modules may read it.
- **Intel:** Marrow's espionage stores `world.ext.espionage.intel[viewer][target] = untilRound` and implements `reveal()`.
  Other modules may grant intel (for example, a successful heist could reveal the target) via
  `require('./espionage').grantIntel?.(world, viewer, target, rounds)`.
- **Rogues** go only through `ctx.claimRogues`. Phase order: diplomacy, trade, research, production, construction, military,
  expansion, events, upkeep, score. Espionage should run in `diplomacy`, crime in `trade`, and expeditions in `expansion`.
- Use only seeded randomness (`ctx.rng`, `ctx.noise`). Never `Math.random`.
- Order fields must tolerate junk input and never throw. Keep views to 6 lines or fewer per module.
- `node tools/simulate.js 50` must print `no module errors`.

## Balance targets (check them in the simulator)
- Weather and NPCs together should take roughly 5–15% of a realm's output over a game. Some rounds should be brutal and
  some generous, and nobody should be eliminated by weather alone.
- A well-run heist or betrayal should be worth a few rounds of honest production. Getting caught should cost about as much.
- Attacking should succeed against an undefended or distracted rival about half the time, and fail against a prepared one.
