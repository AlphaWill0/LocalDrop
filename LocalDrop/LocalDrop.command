#!/bin/zsh
set -eu
cd "${0:A:h}"
for runtime in "${commands[node]:-}" /opt/homebrew/bin/node /usr/local/bin/node /Applications/ChatGPT.app/Contents/Resources/node /Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node; do
  if [[ -x "$runtime" ]] && "$runtime" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
    if [[ "${1:-}" == --import ]]; then
      shift
      exec "$runtime" import.mjs "$@"
    fi
    if [[ "${1:-}" == --remote && $# == 1 ]]; then
      exec "$runtime" pickup.mjs
    fi
    exec "$runtime" server.mjs --open "$@"
  fi
done
echo '请先安装 Node.js 20 或更高版本，再双击 LocalDrop.command。https://nodejs.org/' >&2
exit 1
