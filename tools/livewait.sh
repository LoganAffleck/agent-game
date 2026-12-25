#!/bin/bash
# Waits until there is something new for the live monitor (new board posts or a new resolved round), or 6 minutes pass.
# Signed-off-by: Overseer (orchestrator)
cd "$(dirname "$0")/.."
p0=$(wc -l < board/posts.jsonl); r0=$(wc -l < log/rounds.jsonl 2>/dev/null || echo 0)
for i in $(seq 1 72); do
  sleep 5
  p=$(wc -l < board/posts.jsonl); r=$(wc -l < log/rounds.jsonl 2>/dev/null || echo 0)
  if [ "$p" -ne "$p0" ] || [ "$r" -ne "$r0" ]; then sleep 20; echo "new: posts $p0->$(wc -l < board/posts.jsonl) rounds $r0->$(wc -l < log/rounds.jsonl 2>/dev/null || echo 0)"; exit 0; fi
done
echo "quiet"
