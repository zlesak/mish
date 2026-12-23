# shellcheck shell=bash
# Parts of smoke.sh that tools/ci runs against stubs; uses its pass/fail/check, dc, headers and security_headers.

# probe_unreachable <exit code> <label> <output>: true, after one failed check naming the error, when a probe ended
# with 3 (no connection, or a certificate it cannot verify): nothing was measured, so its checks are not run.
probe_unreachable() {
  [ "$1" = 3 ] || return 1
  fail "$2: not checked, $(grep -m1 ' error: ' <<<"$3" || echo 'the probe got no answer')"
}

# The root files of a release besides its HTML documents. The placeholder release has neither: `current` points at
# `placeholder` (release-init) until a deploy switches it. Every other release must have both; the status says nothing
# here, since nginx answers a missing root file with index.html. Sets CURRENT_RELEASE for the checks that need the
# placeholder's own files.
check_release_root_files() {
  local path
  CURRENT_RELEASE="$(dc exec -T nginx readlink /srv/releases/current | tr -d '\r' || true)"
  if [ "$CURRENT_RELEASE" = placeholder ]; then
    echo "  (skip /page-init.js and /mf-manifest.json: no release is deployed, current is the placeholder)"
    return 0
  fi
  for path in /page-init.js /mf-manifest.json; do
    check "$path: a file of release $CURRENT_RELEASE" dc exec -T nginx test -f "/srv/releases/current$path"
    security_headers "$path" "$(headers "$BASE$path")" page
  done
}
