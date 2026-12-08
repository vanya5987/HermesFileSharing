#!/usr/bin/env bash
# Install mini workflow bundle: skills + agents + templates + handoff wrapper.
set -euo pipefail

B="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEVIN="${XDG_CONFIG_HOME:-$HOME/.config}/devin"
SKILLS_DIR="$DEVIN/skills"
AGENTS_DIR="$DEVIN/agents"

mkdir -p "$SKILLS_DIR" "$AGENTS_DIR" "$HOME/.ai/templates" "$HOME/.local/bin"

copy_dir() {
  local src="$1" parent="$2" name
  name="$(basename "$src")"
  if [[ -e "$parent/$name" && "${FORCE:-0}" != "1" ]]; then
    echo "skip  $name (exists; FORCE=1 to overwrite)"; return 0
  fi
  rm -rf "$parent/$name"; cp -r "$src" "$parent/$name"; echo "put   $name"
}

for d in "$B"/skills/*/; do copy_dir "$d" "$SKILLS_DIR"; done
for f in "$B"/agents/*.md; do copy_dir "$f" "$AGENTS_DIR"; done
for f in "$B"/templates/ai/*.md; do
  if [[ -e "$HOME/.ai/templates/$(basename "$f")" && "${FORCE:-0}" != "1" ]]; then
    echo "skip  ~/.ai/templates/$(basename "$f") (exists)"
  else
    cp "$f" "$HOME/.ai/templates/"; echo "put   ~/.ai/templates/$(basename "$f")"
  fi
done
install -m 0755 "$B/tools/local-bin/handoff" "$HOME/.local/bin/handoff" \
  && echo "put   ~/.local/bin/handoff" || echo "skip  ~/.local/bin/handoff"

cat <<'EOF'
Done. plann2/review-gate need the 4 agent profiles (already installed).
EOF
