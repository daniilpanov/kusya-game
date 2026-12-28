#!/bin/bash
# Launcher for one ephemeral assistant run.
# Args: LOCK_FILE TIMEOUT_SEC PROMPT_FILE CONFIG_DIR EVENTS_FILE STDERR_FILE SESSION_ID MODEL GAME_DIR
# Holds an exclusive flock for the game, runs opencode with a timeout, and
# appends a final {"type":"kusya.finished","exitCode":N} line to the events file.
set -u

LOCK_FILE="$1"
TIMEOUT_SEC="$2"
PROMPT_FILE="$3"
CONFIG_DIR="$4"
EVENTS_FILE="$5"
STDERR_FILE="$6"
SESSION_ID="$7"
MODEL="$8"
GAME_DIR="$9"

OPENCODE_BIN="${KUSYA_OPENCODE_BIN:-opencode}"

exec 9>"$LOCK_FILE"
if ! flock -n 9; then
    printf '{"type":"kusya.finished","exitCode":75,"note":"assistant lock busy"}\n' >> "$EVENTS_FILE"
    exit 75
fi

cd "$GAME_DIR" || exit 1
export XDG_CONFIG_HOME="$CONFIG_DIR"

ARGS=(run --standalone --agent kusya-assistant --format json --auto)
if [ -n "$SESSION_ID" ]; then
    ARGS+=(--session "$SESSION_ID")
fi
if [ -n "$MODEL" ]; then
    ARGS+=(--model "$MODEL")
fi

PROMPT_TEXT="$(cat "$PROMPT_FILE")"
timeout -k 10s "${TIMEOUT_SEC}s" "$OPENCODE_BIN" "${ARGS[@]}" "$PROMPT_TEXT" >> "$EVENTS_FILE" 2>> "$STDERR_FILE"
CODE=$?

printf '{"type":"kusya.finished","exitCode":%s}\n' "$CODE" >> "$EVENTS_FILE"
exit "$CODE"
