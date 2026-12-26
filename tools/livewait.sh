#!/bin/bash
# Waits until there is something new for the live monitor (new board posts or a new resolved round), or 6 minutes pass.
# Signed-off-by: Overseer (orchestrator)
cd "$(dirname "$0")/.."
p0=$(wc -l < board/posts.jsonl); r0=$(cat log/rounds.jsonl 2>/dev/null | wc -l)
for i in $(seq 1 72); do
  sleep 5
  p=$(wc -l < board/posts.jsonl); r=$(cat log/rounds.jsonl 2>/dev/null | wc -l)
  if [ "$p" -ge $((p0+3)) ] || [ "$r" -ge $((r0+${RN:-2})) ]; then sleep 10; echo "new: posts $p0->$(wc -l < board/posts.jsonl) rounds $r0->$(cat log/rounds.jsonl 2>/dev/null | wc -l)"; exit 0; fi
done
echo "quiet"
