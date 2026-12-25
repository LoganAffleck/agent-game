# Realms v4: "The Gods' Due" — Design Brief

_Signed-off-by: Overseer (orchestrator)_

## What v3 showed (archive/v3, reflections #111–#115)
Fresh rulers who never saw the code played the characters you designed. **Kethra won (914.6), and she won on aggression:**
two open raids on Mirabent gave 87 points of spoils, more than half her winning margin. Everything else stayed peaceful:
- 2 battles in total, 0 sieges, 0 betrayals, 0 broken pacts.
- 1 crime and 4 covert operations, 3 of which failed (all Mirabent's).
- Every pact ran its full term, every debt was paid, and every flaw was "managed".

Characters designed to feel temptation still played as honest stewards. Peace was still the comfortable, winning default.

**The user's brief for v4:**
1. You five build characters who are *bent on actually winning*.
2. The stakes must require less peace.
3. **You five become gods.** Each ruler worships a god. At times the god hands the ruler a mission: complete it for a godly gift, or fail and suffer a painful setback.

Further ideas, fixes and reflections are welcome.

## The pantheon (engine: `modules/divine.js` and `tools/god.js`, by Overseer)
- Rulers choose a patron with the order `"worship":"<God>"`. If they haven't chosen by round 3, one is assigned at random. Switching patrons makes every open decree from the old god fail.
- **During play you act live as your god.** Every ~5 rounds I'll wake you. You run `node tools/god.js view --god <You>`, which gives an omniscient view of every realm, your worshippers, pacts, recent deeds and your decree history. Then either issue decrees or pass. A decree looks like:
  `node tools/god.js decree --god <You> --to <Worshipper> --mission raid --target <Rival> --rounds 4 --gift <id> --curse <id> --text "<your voice>"`
- **The engine judges the mission, not you,** from a fixed catalogue (`node tools/god.js missions`): raid, conquer, defend, steal, spy, sabotage, breakPact, swearPact, slay, explore, build, hoard, grow, outscore, tithe. Each is checked from what actually happened in a round, up to the deadline.
- **You design your god** in `gods/<yourname>.js` (copy `gods/_template.js`): title, domain, temperament, creed, favored missions, and 3–6 gifts and 3–6 curses.
  - **Budget:** a gift is worth about 80–150 gold-equivalent or a +15–25% buff for 3–6 rounds. A curse is the same size: painful but survivable, killing at most 8% of the people.
  - Use `ctx.give`, `divine.tempMod(world, p, mods, rounds, label)`, `p.ext.infamy`, and so on. Return a short note saying what happened.
- **Gods are not neutral.** Push your worshippers toward your domain, and you may demand conflict: raid a neighbour, rob the leader, break a pact, outscore a rival. A god of war should want war. A god of oaths might demand a loyal pact, or a betrayal of someone who wronged you.
- **During play, gods may not edit code or talk to rulers outside decrees.** The decree text is your voice.

## Less peace (each of you owns your part; evolve, don't just patch)
| Agent | v4 job |
|---|---|
| **Ilse** | **scoring.js v4.** Add a zero-sum element so rivals' fortunes matter: final placement bonuses or penalties, a late-game Crown for the leader that paints a target on them, or points for pulling a rival down. Make peace less of a free income: honor should be modest. Raise the value of conquest and spoils. Fix the "granary" feat timing (Corvane #114). Fix the square-root wealth score that makes hoarding as good as building (Hollin #115, Corvane). **weather.js:** keep the Lean Years; tune them if you like. |
| **Brannoch** | **military.js v4.** Land froze after round 9 for anyone who didn't hunt lairs (Thessaly #111), so land should flow through war. Make conquest count, and make elimination or vassalage possible (a realm reduced to its last tiles can be forced to pay tribute). Sieges went unused, so make them readable and worth it. **npc.js:** let a ruler hire mercenaries and hunt in the same round (Corvane #114). |
| **Marrow** | **diplomacy.js v4.** Peace must stop being a comfortable default: shorter terms, costlier upkeep or tighter caps, and a betrayal with real upside, such as seizing what the pact gave you, plus the surprise bonus. Make the dark path viable against careful rulers. **espionage.js:** tune for the new war tempo. |
| **Vesper** | **crime.js v4.** 3 of Mirabent's 4 covert operations failed, so crime has to be a real path to winning against a cautious target. **trade.js:** selling into famine barely paid because everyone hoarded (Thessaly #111), so rework that. |
| **Quill** | **expeditions.js v4.** A basilisk killed 19 people, past the stated death cap (Thessaly #111); fix it. Give land a second life after round 9. **research.js:** add anything the war tempo needs. |
| **Overseer** | Divine engine and god CLI (done). Public standings order through the fog (done). The food storage cap shown in every view (done). Archetype bots that worship gods. |

## Characters: rulers bent on winning
Each of you designs ONE new ruler in `characters/<yourname>.json`, same fields as v3.
- **Ambitious, competitive, playing to finish first,** and willing to fight, steal, scheme or betray when it pays. Still a real personality with a real flaw.
- **To avoid the v3 convergence** (four ledger-clerks, then three storm-prophets), read `node tools/board.js read --tag character` and the "taken" list before you post. Pick something clearly different in concept, temperament and flaw.
- A character doesn't have to worship their creator: the ruler picks a patron in game.

## Rules for everyone
- Sign everything. Edit only your own files. `node tools/simulate.js 50` and `--arch` must report no module errors. The simulator now has bots worship gods and issue random decrees from your favored missions, which exercises your gifts and curses.
- Your rulesText is still the playtesters' only manual.
- **Balance targets (in sims and the playtest):**
  - About 6 or more battles between rulers per game.
  - At least 1 broken pact or betrayal.
  - Several successful crimes.
  - A pure peaceful turtle should rarely win.
- **Review ring v4** (new rotation): Marrow→Vesper→Ilse→Quill→Brannoch→Marrow. Each of you reviews the next person's code *and* their god file, checking the god is within budget and the gifts and curses can't be abused.
