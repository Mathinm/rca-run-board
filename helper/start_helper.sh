#!/usr/bin/env bash
# Start the RCA Run Board helper. Run it from your normal WSL terminal so it
# inherits GEMINI_API_KEY and your PATH (kubectl, docker, kind).
set -euo pipefail
cd "$(dirname "$0")"
STATE="${RCA_HELPER_HOME:-$HOME/.rca-helper}"

if [ ! -f "$STATE/config.json" ]; then
  read -rp "Your name for the board (mathin / pandu / snehitha / parinitha): " NAME
  NAME="$(echo "$NAME" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
  mkdir -p "$STATE" && chmod 700 "$STATE"
  cat > "$STATE/config.json" <<EOF
{
  "member": "${NAME:-$USER}",
  "repo_dir": "$(cd .. && pwd)",
  "cleanup_namespaces": "hotel-reservation social-network",
  "auto_push": true
}
EOF
  echo "saved $STATE/config.json"
fi

if [ ! -d .venv ]; then
  echo "first run: setting up the helper (one time)..."
  python3 -m venv .venv
  .venv/bin/pip install -q -r requirements.txt
fi

[ -z "${GEMINI_API_KEY:-}" ] && echo "warning: GEMINI_API_KEY is not set in this shell - agent runs will fail"
exec .venv/bin/python rca_helper.py
