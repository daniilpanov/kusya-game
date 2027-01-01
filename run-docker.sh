#!/bin/bash
# Docker launcher: sets resources/games permissions and, with --up,
# starts the stack and verifies writes from inside the container.
# Runtime state lives in the kusya_db named volume.
# On /mnt/c (drvfs), retries chmod via a one-off root container.

set -u

cd "$(dirname "$0")" || exit 1
source ./permissions.sh || exit 1

MODE="fix"
case "${1:-}" in
    --up) MODE="up" ;;
    --help | -h)
        echo "Usage:"
        echo "  ./run-docker.sh          fix resources/games permissions only"
        echo "  ./run-docker.sh --up     fix + docker compose up -d + verify"
        echo "  ./run-docker.sh --help"
        exit 0
        ;;
    "") ;;
    *)
        echo "ERROR: unknown argument '$1' (try --help)" >&2
        exit 2
        ;;
esac
if [ "$#" -gt 1 ]; then
    echo "ERROR: only one argument expected (try --help)" >&2
    exit 2
fi

die() {
    echo "ERROR: $*" >&2
    exit 1
}

warn() {
    echo "WARN: $*" >&2
}

require_docker() {
    command -v docker >/dev/null 2>&1 || die "docker not found in PATH (inside WSL: install Docker Engine or enable Docker Desktop WSL integration for this distro)"
    docker compose version >/dev/null 2>&1 || die "'docker compose version' failed: compose plugin unavailable for this distro/user"
}

is_drvfs() {
    case "$PWD" in
        /mnt/*) return 0 ;;
    esac
    local fstype
    fstype="$(df -T --output=fstype . 2>/dev/null | tail -n 1 | tr -d '[:space:]')"
    case "$fstype" in
        9p | drvfs | vfat | ntfs | fuse*) return 0 ;;
    esac
    return 1
}

# Compose interpolation prefers the shell env over .env; match that order,
# including optional quotes, "export" prefixes and trailing comments/CR.
resolve_port() {
    if [ -n "${KUSYA_PORT:-}" ]; then
        printf '%s\n' "$KUSYA_PORT"
        return
    fi
    if [ -f .env ]; then
        local line
        line="$(sed -n 's/^[[:space:]]*\(export[[:space:]]*\)\?KUSYA_PORT[[:space:]]*=[[:space:]]*\(.*\)/\2/p' .env | tail -n 1)"
        line="${line%$'\r'}"
        line="${line%%#*}"
        line="${line#"${line%%[![:space:]]*}"}"
        line="${line%"${line##*[![:space:]]}"}"
        case "$line" in
            \"*\") line="${line#\"}"; line="${line%\"}" ;;
            \'*\') line="${line#\'}"; line="${line%\'}" ;;
        esac
        case "$line" in ''|*[!0-9]*) ;; *) printf '%s\n' "$line"; return ;; esac
    fi
    printf '8080\n'
}

probe_writable_running() {
    local cid
    cid="$(docker compose ps --status running -q apache 2>/dev/null)"
    [ -n "$cid" ] || return 1
    docker compose exec -T -u www-data apache sh -c \
        'p=/var/www/html/resources/games/.kusya-write-probe && touch "$p" && rm -f "$p" && p=/var/www/html/db/.kusya-write-probe && touch "$p" && rm -f "$p"' >/dev/null 2>&1
}

apply_host_fix() {
    echo "== fixing permissions on the host filesystem: chmod -R a+rwX resources/games"
    games_fix_permissions resources/games
}

apply_container_root_fix() {
    warn "project lives on a Windows drive (drvfs/NTFS): unix permissions are emulated there, host chmod may be a no-op"
    echo "== trying one-off root container: chmod inside the bind mount"
    require_docker
    if docker compose run --rm -u root --entrypoint sh apache -c \
        'chmod -R a+rwX /var/www/html/resources/games'; then
        echo "container-side chmod done (the probe after --up decides)"
    else
        warn "container-side chmod failed; the www-data write probe after startup decides"
    fi
}

[ -f docker-compose.yml ] || die "docker-compose.yml not found in $PWD (run this from the project root)"
mkdir -p resources/games || die "cannot create resources/games"

fix_skipped=0
if [ "$MODE" = "up" ] && command -v docker >/dev/null 2>&1 && ! games_needs_fix resources/games && probe_writable_running; then
    echo "== resources/games permissions already OK and www-data can write; skipping fix"
    fix_skipped=1
fi

if [ "$fix_skipped" -eq 0 ]; then
    if is_drvfs; then
        apply_container_root_fix
    else
        apply_host_fix
    fi
fi

if [ "$MODE" = "fix" ]; then
    echo "Permissions fix applied. Start the stack with: ./run-docker.sh --up"
    exit 0
fi

if [ ! -f .env ] && [ -f .env.example ]; then
    cp .env.example .env
    warn "created .env from .env.example; set a real KUSYA_ADMIN_PASS before exposing the instance"
fi

require_docker
echo "== docker compose up -d --build"
docker compose up -d --build || die "docker compose up failed (see above)"

attempt=0
until probe_writable_running; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 15 ]; then
        echo "ERROR: www-data still cannot write after startup." >&2
        echo "Expected: chmod -R a+rwX resources/games (dirs 0777, files 0666)." >&2
        echo "If the project is on C: (NTFS), the file share emulates unix permissions and may ignore chmod even from a root container." >&2
        echo "Reliable fixes: move/clone the project into the WSL filesystem (e.g. ~/kusya-game) and re-run, or check Docker Desktop file sharing for C:." >&2
        echo "Container state/logs: docker compose ps; docker compose logs apache" >&2
        exit 1
    fi
    sleep 1
done

echo "OK: stack is up and www-data can write. Open: http://localhost:$(resolve_port)"
