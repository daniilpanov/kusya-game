#!/bin/bash
# Shared permission policy for Kusya launchers (sourced, not executed).
#
# resources/games is a shared writable tree: dirs 0777, files 0666
# (chmod -R a+rwX), so arbitrary host uid/gid and the container's www-data
# can both edit the same bind mount.
# db/ is private runtime state: dirs 0700, files 0600 — enforced by
# api/store-write.php.

KUSYA_GAMES_UMASK=0000

perms_warn() {
    echo "WARN: $*" >&2
}

# True when any dir lacks 0777 or any file lacks 0666 (-perm -MODE requires all bits).
games_needs_fix() {
    local root="${1:-resources/games}"
    [ -n "$(find "$root" \( \
        -type d ! -perm -0777 -o \
        -type f ! -perm -0666 \
    \) -print -quit 2>/dev/null)" ]
}

# $1 = root; applies the shared-content policy.
games_fix_permissions() {
    local root="${1:-resources/games}"
    if ! chmod -R a+rwX "$root" 2>/dev/null; then
        perms_warn "some files in $root could not be chmod'ed; the www-data write probe after --up decides"
    fi
}
