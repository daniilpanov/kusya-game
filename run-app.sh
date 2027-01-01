#!/bin/bash
# Local launcher: starts the PHP built-in server in the foreground.
# Usage: ./run-app.sh   Env: PORT (default 18080)   Stop: Ctrl+C
#
# Runtime state (db/) is local; Docker uses the kusya_db named volume.

set -u

cd "$(dirname "$0")" || exit 1
source ./permissions.sh || exit 1

# Shared games need other-write (0777 dirs, 0666 files); db/ stores set
# 0600/0700 explicitly in api/store-write.php.
umask "$KUSYA_GAMES_UMASK"

PORT="${PORT:-18080}"

if ! command -v php >/dev/null 2>&1; then
    echo "ERROR: 'php' not found in PATH (install PHP 8.2 in this environment, or use run-docker.sh for the Docker stack)" >&2
    exit 1
fi

mkdir -p db/sessions db/assistant-state resources/games || {
    echo "ERROR: cannot create runtime directories" >&2
    exit 1
}
export KUSYA_ASSISTANT_STATE="${KUSYA_ASSISTANT_STATE:-$PWD/db/assistant-state}"

# Owner-only runtime state; keep tracked .gitignore/.gitkeep untouched.
if ! chmod 0700 db db/sessions db/assistant-state; then
    perms_warn "cannot restrict db/ to 0700"
fi
if ! find db -maxdepth 2 -type f ! -name '.gitignore' ! -name '.gitkeep' -exec chmod 0600 {} + 2>/dev/null; then
    perms_warn "some files in db/ could not be set to 0600"
fi

# Shared game content.
games_fix_permissions resources/games

echo "Kusya Novell: http://localhost:$PORT (Ctrl+C to stop)"
exec php -d upload_max_filesize=32M -d post_max_size=32M -S "0.0.0.0:$PORT" router.php
