# Tester

This file is part of the `resume` skill: a section number or quoted heading in it names a section of
[its SKILL.md](../SKILL.md).

## 5. Build: the tester

- A job changes code unless every file it changes is documentation. Once a slice that adds or changes tests is
  committed, dispatch the `tester` seat naming the job worktree, the job branch, the slice's commit, each behaviour the
  slice added or changed, and the exact focused test command and test count its handoff named.
- Create a private clone folder in the job's ignored .claude/worklog/. Use `mktemp -d` in system temp outside
  Git checkouts to make a private temporary folder. Record both absolute paths in the worklog before dispatch
  and give them to the tester. Write its report and receipts in the worklog. If cleanup is unconfirmed, settle
  the recorded temporary folder first, then the clone folder, under closeout's Disposable job cleanup.
- A behaviour the tester reports `green` goes back to a builder as a true review finding does, unless the session
  refutes it by running the break itself, before any review dispatch: a `strict-tdd` claim through the review-repair
  route of [strict-construction.md](strict-construction.md). The tester then runs once more on the repaired behaviours;
  a behaviour still `green` is settled as "6. Verify and review" settles a finding after two repair cycles whose true
  findings do not mostly land on additions the card does not name. A behaviour reported `untested` or `failing before
  any break`, or missing from the report, is settled by the session before review and never counts as `red`. A tester
  that cannot be dispatched, or returns no report, leaves every behaviour missing from the report. No tester run counts
  as a review round.
- Mark a behaviour `reusable` in the dispatch only where the repository's testing strategy lets a tester run discharge
  that behaviour's required mutation, and only on the plan's last slice to change any file; dispatch every other
  behaviour unmarked, and name as each reusable behaviour's break the plausible mutation the plan records for its
  claim. For each reusable behaviour reported `red`, save its receipt lines in the worklog word for word. Before review
  the session executes and logs every required mutation that strategy does not let a tester run discharge, and before
  delivery, when the head moved, it checks again as that strategy says each claim that relied on a tester run. The
  tester replaces no other evidence that strategy requires.
