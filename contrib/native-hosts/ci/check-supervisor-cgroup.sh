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
for name in writ-revoke writ-drain writ-release writ-loss; do
  group="$root/$name"
  mkdir "$group"
  groups+=("$group")
done
"$@" "${groups[@]}"
BASH

# Keep the observer outside the service whose main process will be killed.
crash_dir=$(mktemp -d "$TMPDIR/writ-crash.XXXXXXXX")
unit="writ-${crash_dir##*/}.service"
leaf=
cleanup_crash() {
  if [[ -n $leaf && -w $leaf/cgroup.kill ]]; then
    printf 1 >"$leaf/cgroup.kill" || :
  fi
  systemctl --user stop "$unit" 2>/dev/null || :
  systemctl --user reset-failed "$unit" 2>/dev/null || :
  rm -rf -- "$crash_dir"
}
trap cleanup_crash EXIT
systemd-run --user --unit="$unit" --wait --pipe \
  --property=Delegate=yes --property=KillMode=control-group --property=TasksMax=30 \
  --property=TimeoutStopSec=5s --property=RuntimeMaxSec=60s \
  --setenv="TMPDIR=$crash_dir" bash -se -- "$@" >"$crash_dir/service.log" 2>&1 <<'BASH' &
set -euo pipefail
IFS=: read -r hierarchy controllers relative </proc/self/cgroup
[[ $hierarchy == 0 && -z $controllers && $relative == /* && $relative != / ]]
leaf="/sys/fs/cgroup$relative/writ-crash-worker"
mkdir "$leaf"
owner=$1
shift
exec "$owner" --crash-owner "$@" "$leaf"
BASH
service=$!

for ((i = 0; i < 300; i++)); do
  if grep -q '^READY supervisor crash' "$crash_dir/service.log"; then break; fi
  if ! kill -0 "$service" 2>/dev/null; then break; fi
  sleep 0.1
done
if ! grep -q '^READY supervisor crash' "$crash_dir/service.log"; then
  cat "$crash_dir/service.log"
  exit 1
fi
relative=$(systemctl --user show -p ControlGroup --value "$unit")
[[ $relative == /* && $relative != / ]]
leaf="/sys/fs/cgroup$relative/writ-crash-worker"
grep -qx 'populated 1' "$leaf/cgroup.events"
systemctl --user kill --kill-whom=main --signal=KILL "$unit"
if wait "$service"; then
  cat "$crash_dir/service.log"
  exit 1
fi
cat "$crash_dir/service.log"
[[ $(systemctl --user show -p ExecMainCode --value "$unit") == 2 &&
   $(systemctl --user show -p ExecMainStatus --value "$unit") == 9 ]]
if ! grep -qx 'populated 0' "$leaf/cgroup.events" 2>/dev/null && [[ -e $leaf/cgroup.events ]]; then
  echo "worker cgroup still populated after supervisor crash" >&2
  exit 1
fi
echo 'PASS supervisor_service_crash_empties_subtree: systemd emptied the populated worker cgroup after the supervisor died by SIGKILL'
