#!/usr/bin/env bash
# Install dependencies, generate extension pairing config, configure Cursor MCP,
# and symlink the skill into Claude Code and Cursor skill folders.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL="$REPO/skills/browser-automate"

cd "$REPO"
npm ci
node scripts/setup-extension.js
node scripts/configure-cursor-mcp.js

chmod +x \
  "$SKILL"/scripts/*.sh \
  "$SKILL"/scripts/*.py \
  "$SKILL"/scripts/read_session.js \
  "$REPO"/mcp-server/server.mjs \
  "$REPO"/scripts/setup-extension.js \
  "$REPO"/scripts/configure-cursor-mcp.js

for dest in "$HOME/.claude/skills" "$HOME/.cursor/skills"; do
  mkdir -p "$dest"
  target="$dest/browser-automate"
  if [[ -e "$target" && ! -L "$target" ]]; then
    echo "Skipping $target: exists and is not a symlink" >&2
    continue
  fi
  ln -sfn "$SKILL" "$target"
  echo "Linked $target -> $SKILL"
done

cat <<EOF

Browser Automate is configured.

One manual Chrome step remains:
1. Open chrome://extensions
2. Enable Developer mode
3. Click "Load unpacked"
4. Choose: $REPO/extension
5. Pin Browser Automate Bridge
6. Restart Cursor

To authorize a page, open its tab and click the extension icon. The badge must say ON.
EOF
