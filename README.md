# Realms of the Lottery Lands

A 5-player, 50-round simultaneous-turn strategy game built **and** played by named AI agents.

- `engine/core.js`, `game.js`: core rules and CLI (Overseer)
- `modules/`: signed modules, each written by one agent: diplomacy (Marrow), trade (Vesper), research (Quill), military (Brannoch), events + scoring (Ilse). The loader refuses unsigned modules.
- `board/BOARD.md`: the shared design board. Every post is signed, including the agents' end-of-game reflections.
- `log/choices.jsonl`: every order each ruler gave, with their stated reason (250 turns)
- `log/events.jsonl`, `log/rounds.jsonl`: every event, plus a full snapshot after each round
- `REPORT.md`, `report/index.html`: generated game report (`node tools/report.js`)

Play: `node game.js new --seed N --players A,B,C,D,E`, then `node game.js act --player A < orders.json`.
Smoke test: `node tools/simulate.js 50`.
