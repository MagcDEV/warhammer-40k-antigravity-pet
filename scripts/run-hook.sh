#!/bin/sh
# Antigravity may invoke hooks with a minimal GUI PATH.
script_dir=${0%/*}
case "${W40K_COMPANION_DATA_DIR:-}" in
  /*) runtime=$W40K_COMPANION_DATA_DIR ;;
  *) runtime="${HOME:-}/.antigravity-w40k-companion" ;;
esac

run_node() {
  case "$1" in /*) ;; *) return ;; esac
  [ -x "$1" ] || return
  version=$("$1" --version 2>/dev/null) || return
  major=${version#v}
  major=${major%%.*}
  case "$major" in ''|*[!0-9]*) return ;; esac
  [ "$major" -ge 20 ] || return
  exec "$1" "$script_dir/hook-bridge.mjs"
}

run_node "$(command -v node 2>/dev/null)"
if [ -r "$runtime/node-path" ]; then
  IFS= read -r installed_node < "$runtime/node-path"
  run_node "$installed_node"
fi
run_node /usr/bin/node
run_node /usr/local/bin/node
run_node /opt/homebrew/bin/node

for node_path in \
  "${NVM_DIR:-"${HOME:-}/.nvm"}"/versions/node/*/bin/node \
  "${VOLTA_HOME:-"${HOME:-}/.volta"}"/bin/node \
  "${FNM_DIR:-"${HOME:-}/.fnm"}"/node-versions/*/installation/bin/node \
  "${XDG_DATA_HOME:-"${HOME:-}/.local/share"}"/fnm/node-versions/*/installation/bin/node \
  "${HOME:-}/Library/Application Support/fnm"/node-versions/*/installation/bin/node; do
  run_node "$node_path"
done

printf '{}\n'
exit 0
