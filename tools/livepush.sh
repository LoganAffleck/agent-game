#!/bin/bash
# prints db_write_files ops for whatever is new (play phase): turns/rounds/board/status + war-table frames
cd "$(dirname "$0")/.."
A=$(node tools/live.js --phase "${1:-play}" --version "${VERSION:-v5}" | node -e "const a=JSON.parse(require('fs').readFileSync(0));console.log(JSON.stringify(a.map(x=>({op:'set',path:x.path,file_path:x.file}))))")
B=$( [ "${1:-play}" = play ] && [ -f log/setup.json ] && node tools/frames.js --version "${VERSION:-v5}" || echo "[]")
node -e "console.log(JSON.stringify([...JSON.parse(process.argv[1]),...JSON.parse(process.argv[2])]))" "$A" "$B"
