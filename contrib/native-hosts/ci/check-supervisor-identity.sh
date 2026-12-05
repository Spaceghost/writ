#!/usr/bin/env bash
# Run in a disposable Fedora guest with fixture UID and GID 1001 reserved.
set -euo pipefail

if (( $# != 5 || EUID != 0 )); then
  echo "usage: $0 OWNER_TEST NODE BRIDGE MODULE FAKE (as root in a disposable guest)" >&2
  exit 2
fi

exec systemd-run --wait --pipe --collect --property=Delegate=yes --property=DelegateSubgroup=launcher --property=KillMode=control-group --property=TasksMax=30 \
  --property=RuntimeMaxSec=60s --setenv="TMPDIR=${TMPDIR:?Set TMPDIR to the test build directory}" \
  bash -se -- "$@" <<'BASH'
set -euo pipefail
export TMP="$TMPDIR" TEMP="$TMPDIR"
IFS=: read -r hierarchy controllers relative </proc/self/cgroup
[[ $hierarchy == 0 && -z $controllers && $relative == /*/launcher ]]
root="/sys/fs/cgroup${relative%/launcher}"
printf '+pids\n' > "$root/cgroup.subtree_control"
owner=$1
shift

for control in protected cgroup.procs cgroup.threads missing-task-limit unlimited-tasks writable-task-limit \
               namespace-denied landlock-unavailable missing-image-pin different-image-pin invalid-program early-exit timeout \
               policy-timeout expired unknown-worker malformed-admission \
               clock-advances clock-crosses-expiry clock-unavailable worker-exit interpreter-exit role-exit; do
  parent="$root/writ-$control"
  worker="$parent/worker"
  target="$parent/target"
  mkdir "$parent"
  if [[ $control != missing-task-limit ]]; then
    printf '+pids\n' > "$parent/cgroup.subtree_control"
  fi
  mkdir "$worker" "$target"
  if [[ $control != missing-task-limit && $control != unlimited-tasks ]]; then
    printf '1\n' > "$worker/pids.max"
  fi
  if [[ $control == writable-task-limit ]]; then
    chown 1001:1001 "$worker/pids.max"
  fi
  case $control in
    protected)
      "$owner" --identity-owner "$@" "$worker" "$target"
      grep -qx 'max 1' "$worker/pids.events"
      ;;
    namespace-denied)
      setpriv --bounding-set=-sys_admin -- "$owner" --identity-owner-namespace-denied "$@" "$worker" "$target"
      ;;
    cgroup.*)
      chown 1001:1001 "$parent/$control"
      "$owner" --identity-owner-refuses-migration "$@" "$worker" "$target" "$control"
      ;;
    *) "$owner" "--identity-owner-$control" "$@" "$worker" "$target" ;;
  esac
  rmdir "$worker" "$target" "$parent"
done
BASH
