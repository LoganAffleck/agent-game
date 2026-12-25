#!/bin/bash
# prints db_write_files ops for whatever is new (play phase)
cd "$(dirname "$0")/.."
node tools/live.js --phase "${1:-play}" --version "${VERSION:-v5}" | node -e "const a=JSON.parse(require('fs').readFileSync(0));console.log(JSON.stringify(a.slice(0,50).map(x=>({op:'set',path:x.path,file_path:x.file}))))"
