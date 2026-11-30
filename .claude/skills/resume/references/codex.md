# Codex

This file is part of the `resume` skill: a section number or quoted heading in it names a section of
[its SKILL.md](../SKILL.md).

## 3. Start the job

- On Codex: for an authorized native run, follow [the native app route](runs.md#native-codex-app-run); otherwise a Codex-managed worktree per chat, or
  `git worktree add ../jobs/<issue> -b job/<issue> <recorded-origin-main>`. Outside the native run route, for each shell command in the job
  worktree, use `cd "<absolute-job-worktree>" && <command>` so the directory is visible to the git guard. Use this
  explicit prefix even when the tool also sets its working directory; the command runs only if the directory change
  succeeds.

## 4. Plan

Use this route to dispatch `architect`, `oracle` or `security-reviewer` on Codex. Supply scope, a completed
map or bounded lookup, the role's deliverable and an authoritative frozen card and comments snapshot. An
authorized coordinator outside the read-only boundary captures the snapshot once using the [tracker rules for
frozen reviews](../../cross-review/SKILL.md#freeze-the-inputs). Give the specialist the
snapshot in place of live tracker reads. For an owner-requested opinion asked outside a card, the question stands
in place of the snapshot.

Dispatch the installed named seat directly only when the parent's effective permissions are verified read-only,
the matching active hooks are trusted, the current depth has verified native capacity for the named seat and its
Explorer, and both the frozen snapshot and an authorized writer outside the read-only boundary are available.
Otherwise use the [named read-only seat launcher](#named-read-only-seat-launcher) from the authorized outer
coordinator with those inputs. If that coordinator cannot supply the snapshot or receive the result, report the
unavailable route and defer dispatch.

Omit OUTPUT FILE for the specialist and its `explorer` on either route. For an architect's plan, use
`Deliverable: full plan in final reply`. For an architect's preview, use the deliverable in
[mockup planning](visual.md#plan-from-a-mockup). Give the named launcher the requested mode's reply content and
finish line from that contract. The specialist verifies its Explorer's privately returned cited map before judging.
Use the same fresh-context requirements on the direct route. Verify the requested role, the model and effort the
[launcher rule](#named-read-only-seat-launcher) gives the child, terminal completion and exact final message before
accepting a deliverable or an unplanned return. The authorized
writer saves verified previews beside the worklog and complete plans and other results at their usual paths. For a
valid unplanned reply, record its reason with no deliverable. The `resume` skill under "4. Plan" handles caps and
unplanned returns.

## Named read-only seat launcher

Run from the job worktree using the [shell command form in Start the job](#3-start-the-job). An owner-requested
opinion asked outside a card runs from the checkout the session is in. Verify the installed matching hooks are active
and trusted before dispatch.
Read `<seat>`'s model and effort from `.codex/agents/<seat>.toml` for the native child. Use the same values for the
launcher unless the seat's model is Astra. For an Astra seat, use the installed primary reviewer's model and effort for
the launcher, so the relay turn does not spend the costliest model by default; where the owner's settings put Astra on
that reviewer too, use them as set. If those settings are unavailable, report the launcher unavailable. Where an owner
instruction names another model for the seat, as the `shared-files` skill says under "Model defaults", the native
child starts on that model and the verification below requires it in place of the configured one.
Prepare the route's private prompt, result and events files before starting:

```sh
codex --ask-for-approval never exec -m <launcher-model> -c model_reasoning_effort=<launcher-effort> \
  -c agents.max_depth=2 -s read-only --skip-git-repo-check --json -o <private-result> -C . - \
  < <private-prompt> > <private-events>
```

The invocation sets two levels, from launcher to named seat and from named seat to Explorer. Normal Codex session
recording lets the named seat start its Explorer. Keep the local session records and private attempt files private.
The launcher and its children run read-only with approvals set to never.

In the prompt, give the launcher the installed seat name, the scoped frozen dispatch and the mode's output contract.
Instruct the launcher to start exactly one native child. Use the installed seat name as the role and a separate task label the runtime
accepts, such as `security_reviewer` for `security-reviewer`. Start with fresh context (`fork_turns: none` where the tool
exposes it) and the requested seat's configured model and effort, or the model the owner named in place of the
configured one. If the runtime rejects the task label, correct the
label and retry with fresh context. Pass the scoped dispatch to the child and await its terminal result. The launcher
performs no review or specialist judgment.
The child replies in its final message and receives no output file path because its sandbox is read-only.

Require the requested native identity, terminal completion and the output contract for the requested mode. On success,
the launcher emits a separate progress message, `Named Codex seat completed: <seat> (<native-child-path>)`, for the
events file. It copies the child's final message verbatim as its own final reply, including the seat's completion line.
For a specialist's terminal `Unplanned: <reason>` allowed by its charter, relay the reply verbatim without a
success receipt. The receiving workflow handles the reason with no deliverable. A missing, wrong, failed or
capped child, or any other output that fails the mode's contract, returns `Named Codex seat failed: <seat>: <cause>`
with a nonblank cause and no success receipt. The command's result file holds the relay.

### Verify the native result

The authorized reader uses the launcher thread ID in the private events to identify the actual native child in the
private Codex session records or the app server's native events. Before accepting a result, use the successful native dispatch and terminal evidence to verify that the child
belongs to that launcher, has the requested role and the model and effort it was to start with, started with fresh
context and completed. Compare its final message with the result file. Ignore only the line ending added by the output writer.
Verify an unplanned return against the same native identity
and message. The launcher's progress message helps locate the child. If native completion or its message cannot be
verified, the route is unavailable and gives no deliverable. A wrong role or message mismatch invalidates the result.

## 5. Build

On Codex, save the
filled handoff as `.claude/worklog/handoffs/<task_name>.md` in the job worktree, then dispatch with that `task_name`
(letters, digits, `-` and `_` only, starting with the card number, such as `558_s2`, because the hook takes the
saved handoff from whichever of the repository's worktrees holds it) and the same text as the message. Dispatch
builders one at a time: the handoff hook refuses a builder dispatch while an earlier one in the session has not yet
started its builder, and its refusal names the record to remove if that dispatch failed. For an owner-requested
opinion asked outside a card, save the handoff the same way in the checkout the session is in, under a task name
beginning `opinion_`.

## 5. Build: waiting

  - Where active instructions require updates within 60 seconds, `wait_agent` with `timeout_ms: 50000` leaves
    headroom after an update; the actual remaining deadline controls.
  - For a process, retain one `exec` cell. Where active instructions require updates within 60 seconds, its first line
    can be `// @exec: {"yield_time_ms": 50000}`. Inside, `tools.exec_command` initially waits at most 30000 milliseconds;
    resume `session_id` with `tools.write_stdin({ session_id, chars: "", yield_time_ms: … })`, bounded by the remaining
    cell/communication interval and tool limits. Inspect each result and finish on `exit_code`. Only after the cell
    yields as running, call `wait` on its cell ID, again within the remaining deadline.

## Pre-approved runs

A pre-approved start from a plain terminal refuses; use the [native Codex app route](runs.md#native-codex-app-run) at the repository root so every card has a visible chat.
