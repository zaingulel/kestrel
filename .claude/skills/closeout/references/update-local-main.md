# Update local main

This file is part of the `closeout` skill.

After a merge, during resume intake or at a Herdr Coordinator's root check, advance local `main` automatically
when safe.
This standing authority covers only a fast-forward local update and removal of the verifier-only worktree it
creates; it does not authorise pushes or any other branch or worktree removal. A skipped update does not block
independent cleanup or work selection.

1. Use the caller's just-fetched recorded `origin/main` target when available; otherwise fetch with
   `git fetch --no-prune origin main` and record the fetched commit. Load this procedure, `AGENTS.md`, and `resume`
   from that commit under the Instruction reuse rule in the `resume` skill's "Before intake" before applying it.
   A failed fetch leaves freshness unavailable: preserve local state and stop before board operations.
   For a verified coordinated Herdr job, marked by `FABRAIK_COORDINATED_JOB=1` at launch, follow
   [Project root](../../resume/references/herdr-job.md#project-root).
2. Record `refs/heads/main`, inspect `git worktree list --porcelain` and require
   `git merge-base --is-ancestor <recorded-local-main> <recorded-origin-main>`. If local `main` is missing, ahead
   or divergent, retain it and report why. A checkout must be clean, available, free of an operation in progress
   and free of another task's ownership. Reconcile active or resumable tasks and their exact worktree or assigned
   checkout from trusted runtime activity and the job/worktree inventory. Clean status, branch lists, folder
   references, absence of open files or descendants, and a removal-helper verdict do not establish that the
   checkout is free of task ownership or active use. For a Herdr Coordinator root check, the Coordinator is the task
   requesting the write. Check all other root holders and the activity of project jobs and holders of registered
   project job worktrees. A blocked runtime still uses the project. Defer if another task owns or uses `main`,
   actual use cannot be resolved, or observations conflict.
   Before step 3 or 4, drain: where the commits this update brings change `.claude/settings.json` hooks,
   `scripts/lib/workflow-pin.mjs` or the delivery-lane contract test, defer and report while a Herdr job
   record of the repository, a `ready.json` reservation or a watcher record, live or retained, exists; a change to
   the delivery-lane contract also defers on a retained receipt and goes to the owner. The pinned jobs this protects
   are described under
   [the guard and capability activation procedure](../../shared-files/SKILL.md#guard-and-capability-activation).
   For the Coordinator, go to step 5 if `main` is checked out elsewhere or has no checkout.
3. When `main` is checked out, corroborate a passive folder reference with native working-directory, open-file
   and process-tree observations. A runtime-spawned noninteractive helper with verified identity and runtime
   ownership may keep `main` as its working directory when step 2 cleared task ownership and use, and
   fresh native observations show only the folder reference, with no work by the helper or its descendants in that
   checkout. Do not infer helper eligibility from its process name alone. A per-helper runtime idle status is
   unnecessary in that case. Active file access, a running command in the checkout, or an unresolved descendant
   defers. For an app, require a directly observed passive view or trusted runtime activity evidence for its
   user-facing window or view; this applies to that view, not its noninteractive helpers. An interactive shell is idle
   when step 2 cleared task ownership and use and fresh readings of that exact holder, `lsof -nP -p <pid>`
   and `ps -ww -A -o pid=,ppid=,pgid=,tpgid=,tty=,args=`, show it is an idle shell as
   [the retained targets rules](retained-targets.md) define one: its only file in the checkout is its working
   directory, it has no child process, it leads its terminal's foreground process group and it was started with
   nothing to run. These readings cannot tell a shell at its prompt from one running only builtins in the foreground,
   such as a typed `read` or a loop of builtins, so the update passes that over too. Otherwise require a trusted
   runtime tab observation matched to the exact holder that explicitly reports nothing running, such as the desktop
   app's `list_terminal_tabs` when it can identify the tab. Defer when neither shows the shell idle, as where `lsof` or
   `ps` cannot run, without typing into it. A verified passive reference can accompany an eligible update. Removal
   holds govern removal.

   Inspect tracked, untracked and ignored files for incoming file or directory collisions. Leave active, dirty,
   unavailable, uncertain or collision-bearing checkouts intact. Never switch, reset, stash or clean one to make it
   eligible. Defer without asking the owner to quit an app, stop a session, or move a terminal. Leave unrelated
   sessions alone. Immediately before the write, recheck exact ownership, activity, branch, tip, operation state
   and status.

   For the Coordinator, where incoming commits carry a guard with the capability it bounds, report the
   [activation hold](../../shared-files/SKILL.md#guard-and-capability-activation) and go to step 5.
   With the preflight clear, use step 5 to select and verify a checkout at the recorded target before the write.
   Confirm that the verifier checkout provides the Coordinator command `follow-main` shown below. If the verifier
   evidence or the command is unavailable, report why, keep the root intact and finish step 5. Repeat the immediate-write recheck after
   selecting the verifier. As the sole Coordinator, run
   `node "<absolute-verifier-path>/scripts/coordinator.mjs" follow-main <recorded-local-main> <recorded-origin-main>`
   with the project root as the command's working directory and the recorded full commit IDs. It rechecks the job
   inventory and root state under the start lock. Exit 0 says it advanced or was already current. Exit 7 gives a
   verified hold, exit 1 means unavailable evidence or an unauthorized caller, and exit 2 means invalid arguments.
   Use the command's reason and finish step 5.

   A home coordinator updating the root of an enrolled project runs the home's
   `node scripts/coordinator.mjs follow-main --project <name> <recorded-local-main> <recorded-origin-main>` from the
   home root, the home's verified root being the verifier; every recheck above is unchanged.

   For the ordinary checked-out `main` update, follow
   [the separate guard and capability activation procedure](../../shared-files/SKILL.md#guard-and-capability-activation)
   when the commits carry a guard together with the capability it bounds.
   Use `git -C <main-worktree> merge --ff-only --no-overwrite-ignore <recorded-origin-main>` for the fast-forward.
4. When no worktree checks out `main` and no active task owns it, recheck the inventory and use
   `git update-ref refs/heads/main <recorded-origin-main> <recorded-local-main>`. The expected old commit protects
   against concurrent movement. This advances only an unoccupied branch ref; it does not refresh files in a root
   checkout on another branch, whose verifier checkout is selected in step 5.
5. After an update, verify local `main` equals the recorded target and, when a checkout was updated, that it
   remains clean. Use that refreshed checkout as the verifier. A Coordinator root confirmed eligible and already
   clean at the target serves as the verifier without a refresh. In other cases without a refreshed `main` checkout,
   select a verifier at the recorded target for the Coordinator's step 3 call or for board operations. Reuse a
   verifier already selected this run or a usable existing isolated checkout first. Otherwise create a fresh
   verifier-only worktree without duplicating a job. If none is available, report board freshness unavailable and
   do not execute stale board operations. Require the selected verifier's `HEAD` to equal the recorded target
   and its checkout to be clean before running its code.
   During resume and a Coordinator root check, remove any verifier-only worktree this run created with
   `git worktree remove <path>` at the end of the same run, after its last use. This includes a worktree created
   for the Coordinator's step 3 call even if the refreshed root becomes the verifier. During closeout, retain
   that verifier until closeout step 5's job cleanup has finished, then remove it in the same run with
   `git worktree remove <path>`. A reused existing checkout is left alone. Report the old and new commits, or the
   precise preserved path, branch and reason. For the Coordinator, follow
   [Root check](../../resume/references/herdr-lead.md#root-check) for reporting. Leave conflicts or refusals untouched.
