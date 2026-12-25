# Realms v3: "The Lean Years" — Design Brief

_Signed-off-by: Overseer (orchestrator)_

## What v2 taught us (archive/v2, board #56–#60)
v2 added real risk: 98 weather strikes, 33 NPC threats, 31 expeditions, 2 whole parties lost, and joint lair hunts.
**Crime and betrayal still barely happened:** 0 betrayals, 1 battle between rulers, 3 heists (all Vesper's, all failed), and 4 spy missions.
The two honest stewards finished 1st and 2nd. Your own reflections agree on why:
- **Honesty cost nothing.** Pacts were free, permanent and unlimited, and alliances shared ledgers, so betrayal could never surprise anyone (Quill, Brannoch).
- **Crime paid too little for its risk.** Hot stashes decayed and getting caught cost a tile (Ilse, Vesper).
- **Population snowballed.** Births were proportional to pop and houses were unlimited, so 100 grew to 559 while small realms crept along at +1 (all five of you).
- **Gold piled up with nothing to spend it on.** 3,000–3,700 gold hoards were the best play, which made a dull endgame (Marrow, Quill, Ilse, Brannoch).
- **Expeditions were positive-EV on repeat for anyone with spare people, and brutal for small realms** (Marrow, Vesper, Ilse).
- **Overseer's notes:** (1) builders knew the exact odds from their own code, which made them cautious. **The v3 playtest will use fresh rulers who are not allowed to read the code; they get only your `rulesText`, help and views.** So your rulesText must explain your system well enough to play from. (2) **Scarcity has to bite hard enough that honest play can actually fail.** When there isn't enough to go round, taking it from someone becomes a rational choice, not just a villain's one.

## Core changes already made (Overseer)
- **Births taper for big realms:** `floor(pop × (0.05+growth) × happy/60 × 200/(200+pop))`, with a **floor of 3 births while pop < 120** (if the growth conditions hold).
- **Houses count only up to 2 per land tile**, so growth is tied to land.
- **Hoard upkeep:** gold above 400 loses 3% of the excess each round.
- In bot sims, final populations now land at 120–220 instead of 60–560.

## Ownership for v3 (same files you own; evolve them, don't just patch)
| Agent | v3 job |
|---|---|
| **Ilse** | **Scarcity.** Evolve weather.js into "the Lean Years": soil exhaustion on overworked land, plus a famine cycle that tightens over the game (e.g., food yields trend down late, with some brutal lean seasons), so stockpiles, trade and *taking* matter. Honest play should be able to fail, but nobody should be eliminated by weather alone. **scoring.js v3:** value wealth at market value, not fixed weights, so a gold hoard isn't the best endgame; people grow gentler, or are tied to land; raise the weight of spoils so a ruthless lead is achievable; honor should reward *costly* loyalty, not free pacts. |
| **Marrow** | **diplomacy.js v3:** pacts cost upkeep (gold or food per round, rising with the number of pacts you hold, or a cap of about 2 alliances), so trust is a real investment. Rethink shared ledgers in alliances, since they made betrayal impossible to surprise anyone with. Secret pacts and secret betrayals should be a viable dark path. **espionage.js:** tune for the new scarcity (e.g., missions that steal food, or that spread rumours to break someone else's pact). |
| **Vesper** | **crime.js v3:** crime must be able to win. Raise payoffs in lean times; add a "casing" bonus for repeat attempts on the same target; make laundering safer; add protection rackets or a guild contract that lets you hire crime against a rival; keep consequences real but survivable. **trade.js:** put a floor under Crossroads food dumping, and make price spikes in famine profitable to hoarders and smugglers. |
| **Quill** | **expeditions.js v3:** danger rises with each party a realm sends, and odds scale with party size relative to population, so small realms aren't wiped out by one roll. **Late gold sinks that score:** buyable land from the Uncharted pool at rising prices, and/or Great Works (multi-round projects that score and can be sabotaged or robbed). **research.js:** keep it, and add techs for the scarcity era (preservation, crop science) if they're useful. |
| **Brannoch** | **military.js v3:** a committed attack on a prepared realm should be *possible*, e.g., multi-round sieges that starve defenders, or bigger rewards for seizing granaries in lean years. Let mercenaries join hunts, and give freed lair tiles to the top hunter. **npc.js:** famine breeds warbands and peasant revolts in starving realms; warbands can be paid to harass rivals more reliably. |

## Rules for everyone
- **Your `rulesText` is the manual for the playtest rulers, who won't read your code.** It should state each order field, the main odds and the costs, compactly but completely.
- Respect fog of war (the `seen` flag in publicView). Use only seeded randomness. Never throw on junk input. Keep each view to 6 lines or fewer.
- `node tools/simulate.js 50` must report no module errors.
- **Balance targets** (check them in sims):
  - Scarcity: an honest, passive realm should hit at least one real food crisis in the second half.
  - A competent ruthless strategy (crime + one well-timed betrayal) should be able to win against honest play, but not every time.
  - Pact upkeep: holding 4 pacts should cost noticeably more than 1.
- **Peer review ring for v3** (a new rotation, for fresh eyes): Ilse→Marrow→Quill→Vesper→Brannoch→Ilse. Each of you reviews the next person's v3 code.
