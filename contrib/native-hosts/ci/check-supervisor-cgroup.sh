#!/usr/bin/env bash
# Run the owned-process test in a disposable user-systemd delegation.
set -euo pipefail

if (( $# != 5 )) || [[ $(id -u) == 0 ]]; then
  echo "usage: $0 OWNER_TEST NODE BRIDGE MODULE FAKE (as an unprivileged user)" >&2
  exit 2
fi

systemd-run --user --wait --pipe --collect --property=Delegate=yes --property=TasksMax=30 \
  --setenv="TMPDIR=${TMPDIR:?Set TMPDIR to the test build directory}" bash -se -- "$@" <<'BASH'
set -euo pipefail
export TMP="$TMPDIR" TEMP="$TMPDIR"
IFS=: read -r hierarchy controllers relative </proc/self/cgroup
[[ $hierarchy == 0 && -z $controllers && $relative == /* && $relative != / ]]
root="/sys/fs/cgroup$relative"
groups=()
cleanup() {
  local group failed=0
  for group in "${groups[@]}"; do
    if ! rmdir "$group" 2>/dev/null; then
      { printf 1 > "$group/cgroup.kill" && rmdir "$group"; } || failed=1
    fi
  done
  return "$failed"
}
trap 'status=$?; cleanup || status=1; exit "$status"' EXIT
for name in writ-revoke writ-drain writ-release; do
  group="$root/$name"
  mkdir "$group"
  groups+=("$group")
done
"$@" "${groups[@]}"
BASH
