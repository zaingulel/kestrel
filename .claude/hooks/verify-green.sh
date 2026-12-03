#!/bin/sh
# Stop hook — turn-end "green before done" gate: the product gate, then lint.
# Blocks the turn from finishing on a failed product check or a lint error, so "lint before done" is
# enforced at 100% instead of by memory. Tests stay at pre-push and CI — this hook lints only, to
# keep the per-turn cost in seconds.
# First, an executable scripts/gates/stop (the product gate) runs on every Stop, its output on stderr;
# it owns its own trigger. Applicable same-state evidence reuses lint; otherwise lint runs when src/
# has pending changes. Conversation-only and docs-only turns are untouched by it. A change outside
# `src/` gets no Stop-time lint; pre-push and CI lint it.
#
# One convention for a deliberate pass, shared with the Codex twin:
#   exit 0, silent        — no pending check or applicable lint evidence;
#                           an absent product gate changes nothing, and a passing one adds only its own output
#   exit 0, stated reason — could not verify (no project root resolved, an unenterable root, a root
#                           git cannot inspect, a required tool absent, or lint unable to evaluate, exit 75):
#                           the applicable observation did not complete, and stderr says so; a product
#                           gate that could not verify states its own reason and exits 0
#   exit 2, stated reason — verified and failed, including a product gate that exited non-zero or is
#                           not executable
# The unenterable-root exit code deliberately diverges from the Codex twin's exit 2: a root this
# twin resolved from `git rev-parse` is the repository the hook is already inside, so in practice
# that branch is only reached for the CLAUDE_PROJECT_DIR fallback — an environment value that may
# simply be stale (a deleted or renamed worktree), which is could-not-verify, not verified-failed.
input=$(cat)

# Avoid the Stop-hook infinite loop: if we already forced one continuation, let it stop.
case "$input" in *'"stop_hook_active"'*true*) exit 0 ;; esac

# A pinned job's own copy of this hook lives under its pinned workflow root; resolve it before the
# `cd` below so a relative hook path still names it.
hook_root=
[ -z "$FABRAIK_WORKFLOW_ROOT" ] || hook_root=$(cd "$(dirname "$0")/../.." && pwd)

# A home holds `.agents/home-projects.json` as a regular file under a real `.agents` folder in the
# operating root: this hook's own checkout, or the checkout owning the pin store it sits in. There the
# turn-end root is that operating root, except in a linked worktree of the home, which keeps its own
# top level. A shell hook cannot import workflowRoots/containedEntry from workflow-pin.mjs, so this
# mirrors their rule.
home_root=${hook_root:-$(cd "$(dirname "$0")/../.." && pwd)}
home_commit=${home_root##*/}
home_store=${home_root%/*}
case "$home_store" in
  */fabraik-workflow)
    case "$home_commit" in
      *[!0-9a-f]*) ;;
      *)
        if [ "${#home_commit}" -eq 40 ] || [ "${#home_commit}" -eq 64 ]; then
          home_root=${home_store%/*}
          home_root=${home_root%/*}
        fi
        ;;
    esac
    ;;
esac
if [ -d "$home_root/.agents" ] && [ ! -L "$home_root/.agents" ] &&
  [ -f "$home_root/.agents/home-projects.json" ] && [ ! -L "$home_root/.agents/home-projects.json" ]; then
  in_home=yes
else
  in_home=no
fi

# Resolve the repository this hook is actually running in first, exactly as the Codex twin does:
# CLAUDE_PROJECT_DIR stays at the session's original project root, so for a session working inside
# a worktree the root checkout is clean, `-- src` matched nothing, and the gate passed on exactly
# the change it exists to check. The environment value remains the fallback for a run with no
# work tree under it.
root=$(git rev-parse --show-toplevel 2>/dev/null)
[ -n "$root" ] || root="$CLAUDE_PROJECT_DIR"
# Under a home the turn-end root is the home root, except for a shell in a linked worktree of the
# home itself (same git common directory), which keeps its own top level; a project clone, a folder
# outside git or an unreadable common directory takes the home root.
if [ "$in_home" = yes ]; then
  shell_common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
  home_common=$(cd "$home_root" 2>/dev/null && git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
  if [ -z "$root" ] || [ -z "$shell_common" ] || [ "$shell_common" != "$home_common" ]; then
    root=$home_root
  fi
fi
# POSIX `cd ""` SUCCEEDS, so an empty (not merely unset) value would slide past the `||` guard
# below and leave the gate running working-directory-relative, where its pathspecs match nothing.
if [ -z "$root" ]; then
  echo "Stop gate: no Git work tree here and CLAUDE_PROJECT_DIR is empty, so no project root resolved." >&2
  exit 0
fi
cd "$root" 2>/dev/null || { echo "Stop gate: cannot enter project root ($root), so no project root resolved." >&2; exit 0; }
# The product gate owns its own trigger, so it runs on every Stop that reaches here. A lost file
# mode must not silently switch the product checks off, so a non-executable gate blocks.
gate="$root/scripts/gates/stop"
if [ -e "$gate" ]; then
  [ -x "$gate" ] || { echo "Stop gate: $gate is not executable, so the product gate cannot run. Fix: chmod +x $gate" >&2; exit 2; }
  "$gate" >&2
  gate_status=$?
  if [ "$gate_status" -ne 0 ]; then
    echo "Stop gate: product gate scripts/gates/stop exited $gate_status. Fix before finishing." >&2
    exit 2
  fi
fi
# `git status … 2>/dev/null` alone cannot distinguish a clean tree from git FAILING (not a work
# tree, git absent, dubious ownership) — and a failure must not read as the silent verified pass.
if ! pending=$(git status --porcelain -- src 2>/dev/null); then
  echo "Stop gate: git could not inspect the resolved project root, so the lint observation is unavailable." >&2
  exit 0
fi
[ -n "$pending" ] || exit 0
# The lint preconditions below run node, so without it the observation is unavailable, never a
# parse failure.
command -v node >/dev/null 2>&1 || { echo "Stop gate: node is not on PATH, so the lint observation is unavailable." >&2; exit 0; }
command -v npm >/dev/null 2>&1 || { echo "Stop gate: npm is not on PATH, so the lint observation is unavailable." >&2; exit 0; }
package_check=$(node -e '
  const fs = require("node:fs");
  try {
    const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
    const lint = pkg?.scripts?.lint;
    process.exit(typeof lint === "string" && lint.trim() ? 0 : 3);
  } catch (error) {
    console.error(error?.stack ?? error);
    process.exit(2);
  }
' 2>&1)
package_status=$?
case "$package_status" in
  0) ;;
  3)
    echo "Stop gate: package.json has no declared lint script, so the lint observation is unavailable." >&2
    exit 0
    ;;
  *)
    printf 'Stop gate: package.json could not be read and parsed. Fix before finishing.\n%s\n' "$package_check" >&2
    exit 2
    ;;
esac
eslint_bin=""
eslint_dir=$root
while :; do
  if [ -x "$eslint_dir/node_modules/.bin/eslint" ]; then
    eslint_bin="$eslint_dir/node_modules/.bin/eslint"
    break
  fi
  eslint_parent=$(dirname "$eslint_dir")
  [ "$eslint_parent" = "$eslint_dir" ] && break
  eslint_dir=$eslint_parent
done
if [ -z "$eslint_bin" ]; then
  echo "Stop gate: the installed ESLint executable is unavailable, so the lint observation is unavailable." >&2
  exit 0
fi

reuse_root=$root
# A pinned job takes its receipt policy from the pinned copy this hook runs from, never from the
# worktree's editable run-log.mjs.
[ -z "$hook_root" ] || reuse_root=$hook_root
reuse_mode=dirty
reuse_lint=no
# Self-contained hooks repeat this bridge; reusableLocalChecks owns receipt policy.
# shellcheck disable=SC2016 # The single-quoted text is a Node script; its $ and backticks are JavaScript, not shell.
if reuse_probe=$(node --input-type=module -e '
  import { pathToFileURL } from "node:url";
  const { reusableLocalChecks } = await import(pathToFileURL(process.argv[2]).href);
  const value = reusableLocalChecks({ allowDirty: process.argv[3] === "dirty" });
  if (!(value.head === null || (typeof value.head === "string" && /^[0-9a-f]{40}$/.test(value.head))) ||
      typeof value.lint !== "boolean" || typeof value.scripts !== "boolean") process.exit(2);
  console.log(`${value.head ?? "unknown"} ${value.lint ? "yes" : "no"} ${value.scripts ? "yes" : "no"}`);
' -- . "$reuse_root/scripts/run-log.mjs" "$reuse_mode" </dev/null 2>/dev/null); then
  case "$reuse_probe" in
    *'
'*) ;;
    *)
      if IFS=' ' read -r probe_head probe_lint probe_scripts probe_extra <<REUSE
$reuse_probe
REUSE
      then
        case "$probe_head" in
          ''|*[!0-9a-f]*) ;;
          *)
            if [ "${#probe_head}" -eq 40 ] && [ -z "$probe_extra" ]; then
              case "$probe_lint:$probe_scripts" in
                yes:yes|yes:no|no:yes|no:no)
                  reuse_lint=$probe_lint
                  ;;
              esac
            fi
            ;;
        esac
      fi
      ;;
  esac
fi
[ "$reuse_lint" = yes ] && exit 0

out=$(npm run lint 2>&1)
lint_status=$?
[ "$lint_status" -eq 0 ] && exit 0
if [ "$lint_status" -eq 75 ]; then
  printf 'Stop gate: npm run lint could not run (exit 75), so the lint observation is unavailable.\n%s\n' "$out" >&2
  exit 0
fi
printf 'Stop gate: npm run lint exited %s. Fix before finishing.\n%s\n' "$lint_status" "$out" >&2
exit 2
