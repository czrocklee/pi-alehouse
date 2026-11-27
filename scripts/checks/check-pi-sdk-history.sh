#!/usr/bin/env bash
# Isolated SDK-log feasibility experiment. No real model, credentials or backend switch.
set -euo pipefail
umask 077
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$ROOT_DIR/scripts/checks/fixture-environment.sh"
alehouse_clear_subagent_env
export PI_JEV_APPROVAL_MODE=shadow
unset PI_JEV_API_KEY_FILE PI_ALEHOUSE_PERMISSION_ROOT PI_ALEHOUSE_POLICY_ROOT
if [[ $# -ne 2 || "${1:-}" != --output ]]; then
    echo "Usage: $0 --output NEW_EVIDENCE_DIRECTORY" >&2
    exit 2
fi
if ! PI_EXECUTABLE="$(command -v pi)"; then
    echo "Pi is not installed or is not on PATH." >&2
    exit 1
fi
mkdir -m 700 -- "$2"
OUTPUT="$(cd -- "$2" && pwd)"
echo "SDK history evidence (including failures): $OUTPUT"
mkdir -m 700 -- "$OUTPUT/home" "$OUTPUT/agent"
install -m 600 "$ROOT_DIR/resources/alehouse-presets.json" "$OUTPUT/agent/alehouse-presets.json"
export HOME="$OUTPUT/home" XDG_CONFIG_HOME="$OUTPUT/home/.config" \
    PI_CODING_AGENT_DIR="$OUTPUT/agent" PI_CODING_AGENT_SESSION_DIR="$OUTPUT/sessions" \
    PI_OFFLINE=1 PI_TELEMETRY=0
node "$ROOT_DIR/test/support/managed-authority.mjs" "$ROOT_DIR" "$OUTPUT/agent" "$OUTPUT"
timeout -k 5s 120s node "$ROOT_DIR/test/host/sdk-history.mjs" "$PI_EXECUTABLE" "$OUTPUT"
