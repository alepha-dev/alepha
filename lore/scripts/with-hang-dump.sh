#!/usr/bin/env bash
#
# Runs a command, and when it outlives its deadline, says what it was doing
# before failing the step (#Q4789).
#
# `lore-e2e-cli`'s `yarn build` normally takes two minutes and sometimes hung
# until the job's own timeout. A job cancelled at its timeout keeps no step
# log, so nothing ever said which process was waiting on what. Under this
# wrapper the step fails on its own deadline, well before the job's, and its
# log keeps:
#
#   1. the process tree, with each process's age, CPU and memory;
#   2. for every Node process, the JavaScript stack and the libuv handles it
#      holds, from a diagnostic report written on SIGUSR2. That needs the
#      caller to export `NODE_OPTIONS=--report-on-signal` (and
#      `--report-directory=<dir>`, named again as HANG_REPORT_DIR here), so
#      every Node process the command starts listens for it.
#
# Usage: with-hang-dump.sh <seconds> <command...>

set -uo pipefail

deadline="$1"
shift
reports="${HANG_REPORT_DIR:-${RUNNER_TEMP:-/tmp}/node-reports}"
mkdir -p "$reports"

# Its own process group, so the whole tree is found and stopped together.
setsid "$@" &
pid=$!

waited=0
while kill -0 "$pid" 2>/dev/null; do
  if [ "$waited" -ge "$deadline" ]; then
    echo "::error::'$*' still running after ${deadline}s: dumping what it waits on"
    echo "::group::Process tree"
    ps -eo pid,ppid,pgid,etime,pcpu,rss,args --forest
    echo "::endgroup::"

    group=$(ps -o pgid= -p "$pid" | tr -d ' ')
    # By executable, not by name: Node names its main thread
    # `node-MainThread`, which is what `pgrep -x node` would compare.
    for member in $(pgrep -g "$group" || true); do
      case "$(readlink "/proc/$member/exe" 2>/dev/null)" in
        */node) kill -USR2 "$member" 2>/dev/null || true ;;
      esac
    done
    sleep 5
    for report in "$reports"/*.json; do
      [ -e "$report" ] || continue
      echo "::group::Node report $(basename "$report")"
      node -e '
        const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
        const h = r.header ?? {};
        console.log(`pid ${h.processId}: ${(h.commandLine ?? []).join(" ")}`);
        console.log("JavaScript stack:");
        for (const line of r.javascriptStack?.stack ?? []) console.log(`  ${line}`);
        console.log("Active libuv handles:");
        for (const handle of r.libuv ?? []) {
          if (handle.is_active) console.log(`  ${JSON.stringify(handle)}`);
        }
        console.log("Workers:", (r.workers ?? []).length);
      ' "$report" || cat "$report"
      echo "::endgroup::"
    done

    kill -TERM -- "-$group" 2>/dev/null || true
    sleep 5
    kill -KILL -- "-$group" 2>/dev/null || true
    exit 124
  fi
  sleep 1
  waited=$((waited + 1))
done

wait "$pid"
