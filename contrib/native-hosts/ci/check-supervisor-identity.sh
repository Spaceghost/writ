#!/usr/bin/env bash
# Run in a disposable Linux guest with fixture UID and GID 1001 reserved.
set -euo pipefail

if (( $# < 5 || $# > 7 || EUID != 0 )); then
  echo "usage: $0 OWNER_TEST NODE BRIDGE MODULE FAKE [INPUT_MODULE [PUBLICATION_PROBE]] (as root in a disposable guest)" >&2
  exit 2
fi

task_limit=30
runtime=60s
if (( $# == 7 )); then
  # The publication probe runs the owner, commit binding and witness together.
  task_limit=48
  runtime=90s
fi

exec systemd-run --wait --pipe --collect --property=Delegate=yes --property=KillMode=control-group --property=TasksMax="$task_limit" \
  --property=CPUAccounting=yes --property=MemoryAccounting=yes --property=OOMPolicy=continue \
  --property=RuntimeMaxSec="$runtime" --property=LimitNOFILE=1024 --property=PrivateMounts=yes --setenv="TMPDIR=${TMPDIR:?Set TMPDIR to the test build directory}" \
  bash -se -- "$@" <<'BASH'
set -euo pipefail
export TMP="$TMPDIR" TEMP="$TMPDIR"
IFS=: read -r hierarchy controllers relative </proc/self/cgroup
[[ $hierarchy == 0 && -z $controllers && $relative == /* && $relative != / ]]
root="/sys/fs/cgroup$relative"
# Move the harness into a leaf before enabling controllers for its siblings.
mkdir "$root/launcher"
printf '%s\n' "$BASHPID" > "$root/launcher/cgroup.procs"
printf '+pids +memory +cpu\n' > "$root/cgroup.subtree_control"
owner=$1
shift
input_module=${5-}
publication_probe=${6-}
set -- "${@:1:4}"
input_cases=()
if [[ -n $input_module ]]; then
  input_cases=(input-delivery input-refused input-expired input-clock input-substituted input-migrated input-wrong-uid input-wrong-subject result result-oversize result-lost)
fi

publication_cases=()
if [[ -n $publication_probe ]]; then
  [[ -n $input_module && $publication_probe == /* && -x $publication_probe ]]
  publication_cases=(publication-committed publication-denied publication-uncertain)
fi

trees=$(mktemp -d "$TMPDIR/writ-runtime.XXXXXXXX")
runtime="$trees/runtime"
overmount="$runtime/fixture-mount"
mounted=0
cleanup_trees() {
  if (( mounted )); then umount "$overmount" || return 1; fi
  rm -rf -- "$trees"
}
trap 'status=$?; cleanup_trees || status=1; exit "$status"' EXIT
chmod 0755 "$trees"
mkdir -m 0755 "$runtime" "$overmount" "$trees/outside"
printf 'r' > "$overmount/runtime-file"
printf 'h' > "$trees/outside/host-file"
mount --bind "$trees/outside" "$overmount"
mounted=1
[[ -r $overmount/host-file && ! -e $overmount/runtime-file ]]
libs=$(ldd "$owner")
while IFS= read -r lib; do
  cp -L --parents "$lib" "$runtime"
done < <(awk '$2 == "=>" && $3 ~ /^\// { print $3 } $1 ~ /^\// { print $1 }' <<<"$libs")

for control in protected cgroup.procs cgroup.threads missing-task-limit unlimited-tasks writable-task-limit \
               missing-memory-limit unlimited-memory-limit writable-memory-limit unlimited-swap-limit writable-swap-limit memory-exhaustion \
               missing-cpu-limit unlimited-cpu-limit writable-cpu-limit writable-cpu-burst cpu-scheduler-unavailable cpu-throttle \
               namespace-denied root-denied landlock-unavailable exec-listener-unavailable seccomp-unavailable missing-image-pin different-image-pin invalid-program early-exit timeout \
               policy-timeout expired unknown-worker malformed-admission wrong-worker-receipt changed-input-receipt \
               clock-advances clock-crosses-expiry clock-unavailable worker-exit interpreter-exit role-exit "${input_cases[@]}" "${publication_cases[@]}"; do
  parent="$root/writ-$control"
  worker="$parent/worker"
  target="$parent/target"
  mkdir "$parent"
  # A fallback cap records an unexpected exec even when the leaf limit
  # is absent or unlimited. These cgroups are private to each scenario.
  printf '1\n' > "$parent/pids.max"
  if [[ $control != missing-task-limit ]]; then
    printf '+pids\n' > "$parent/cgroup.subtree_control"
  fi
  if [[ $control != missing-memory-limit ]]; then
    printf '+memory\n' > "$parent/cgroup.subtree_control"
  fi
  if [[ $control != missing-cpu-limit ]]; then
    printf '+cpu\n' > "$parent/cgroup.subtree_control"
  fi
  mkdir "$worker" "$target"
  if [[ $control != missing-cpu-limit ]]; then
    case $control in
      cpu-throttle) printf '5000 20000\n' > "$worker/cpu.max" ;;
      unlimited-cpu-limit) ;;
      *) printf '100000 100000\n' > "$worker/cpu.max" ;;
    esac
    case $control in
      writable-cpu-limit) chown 1001:1001 "$worker/cpu.max" ;;
      writable-cpu-burst) chown 1001:1001 "$worker/cpu.max.burst" ;;
    esac
  fi
  if [[ $control != missing-memory-limit ]]; then
    case $control in
      memory-exhaustion) printf '16777216\n' > "$worker/memory.max" ;;
      unlimited-memory-limit) ;;
      *) printf '67108864\n' > "$worker/memory.max" ;;
    esac
    case $control in
      clock-advances) printf '1048576\n' > "$worker/memory.swap.max" ;;
      unlimited-swap-limit) ;;
      *) printf '0\n' > "$worker/memory.swap.max" ;;
    esac
    case $control in
      writable-memory-limit) chown 1001:1001 "$worker/memory.max" ;;
      writable-swap-limit) chown 1001:1001 "$worker/memory.swap.max" ;;
    esac
  fi
  if [[ $control != missing-task-limit && $control != unlimited-tasks ]]; then
    printf '1\n' > "$worker/pids.max"
  fi
  if [[ $control == writable-task-limit ]]; then
    chown 1001:1001 "$worker/pids.max"
  fi
  case $control in
    input-delivery|input-expired|input-clock|input-substituted|input-migrated|input-wrong-uid|input-wrong-subject|result|result-oversize|result-lost)
      "$owner" "--identity-owner-$control" "$1" "$2" "$input_module" "$4" "$worker" "$target" "$runtime"
      ;;
    publication-*)
      "$owner" --identity-owner-publication "$1" "$2" "$input_module" "$4" "$worker" "$target" "$runtime" \
        "$publication_probe" "${control#publication-}"
      ;;
    protected)
      "$owner" --identity-owner "$@" "$worker" "$target" "$runtime"
      grep -qx 'max 1' "$worker/pids.events"
      ;;
    namespace-denied)
      setpriv --bounding-set=-sys_admin -- "$owner" --identity-owner-namespace-denied "$@" "$worker" "$target" "$runtime"
      ;;
    root-denied)
      setpriv --bounding-set=-sys_chroot -- "$owner" --identity-owner-root-denied "$@" "$worker" "$target" "$runtime"
      ;;
    cgroup.*)
      chown 1001:1001 "$parent/$control"
      "$owner" --identity-owner-refuses-migration "$@" "$worker" "$target" "$runtime" "$control"
      ;;
    *) "$owner" "--identity-owner-$control" "$@" "$worker" "$target" "$runtime" ;;
  esac
  case $control in
    protected|clock-advances|memory-exhaustion|cpu-throttle) expected_events=1 ;;
    *) expected_events=0 ;;
  esac
  if ! grep -qx "max $expected_events" "$parent/pids.events"; then
    echo "unexpected worker execution count in $control" >&2
    cat "$parent/pids.events" >&2
    exit 1
  fi
  if [[ $control == cpu-throttle ]]; then
    awk '$1 == "nr_throttled" && $2 > 0 { print "INFO worker cgroup CPU throttled periods", $2; found = 1 }
         END { exit !found }' "$worker/cpu.stat"
  fi
  if [[ $control == memory-exhaustion ]]; then
    grep -qx 'oom_kill 1' "$worker/memory.events.local"
  fi
  rmdir "$worker" "$target" "$parent"
done
BASH
