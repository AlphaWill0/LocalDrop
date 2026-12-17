#!/bin/zsh
set -eu
cd "${0:A:h}"
if (( $# == 0 )) && [[ -t 0 ]]; then
  read -r 'source_link?粘贴 iCloud 照片链接或 HTTPS 文件直链，按回车收件：'
  printf '%s\n' "$source_link" | ./LocalDrop.command --import
else
  exec ./LocalDrop.command --import "$@"
fi
