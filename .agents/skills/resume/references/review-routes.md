# Review routes

This file is part of the `resume` skill: a section number or quoted heading in it names a section of
[its SKILL.md](../SKILL.md).

## Reviewer preflight

A cloud build skips this preflight; "Reviews in a cloud build" in [cloud-build.md](cloud-build.md) owns its reviews.
Otherwise read the settings file on fetched `main` as `readFetchedSettings` in `scripts/lib/merge-evidence.mjs`
does. Pin the commit `git rev-parse --verify --quiet refs/remotes/origin/main^{commit}` prints. Where
`git ls-tree --full-tree --format='%(objectmode)' <commit> -- .agents/factory-settings.json` prints nothing, there is
no file, so both runtimes run and no authorization is recorded. Where it prints `100644` or `100755`, read the file
with `git show <commit>:.agents/factory-settings.json` and judge its values as `readSettingsHeader` in
`scripts/lib/runtimes.mjs` does. Any other mode, a failed command or a refused value leaves the route unknown, which
is never the default: stop, and tell the owner which step failed, never the file's text or a command's error
output, which can hold a credential.

A Codex session always runs `codex --version`, because the
[named read-only seat launcher](codex.md#named-read-only-seat-launcher) may need it at any step. Where `runtimes`
names both, the other family's command, `codex --version` from Claude Code or `claude --version` from Codex, also
runs, unless the card's outcome plainly changes only paths the repository's gate for the direct route admits whole,
not every one of them a release's notes as the repository profile names them, so that its review takes the `document` tier
of "6. Verify and review"; any doubt runs it. Before that probe, where the authorization
is not recorded, ask the question of **Cross-family authorization** in [review-and-push.md](review-and-push.md) now
rather than at review: a yes covers the job's cross-family passes and is followed by the probe, and a no takes that
section's decline route and probes no other family. "6. Verify and review" still chooses the tier; a probe chooses
nothing. No `agy` is probed, since its absence already falls back as "Optional Antigravity supplemental review" says.

A command that exits 0 and prints a version passes. Any other result stops the job before the plan, because a build
without its reviewer can only end in a held delivery. The session tells the owner which command ran, its exit status
or that it was not found, and the first line it printed, with any token, key or secret-bearing address described,
never copied. It offers two remedies: repair that tool on this machine, or move the job to a machine where the
command passes. Running one runtime for good is a settings change made as "How a repository names its runtimes" in
the [`shared-files`](../../shared-files/SKILL.md) skill says, with `crossFamilyReview` removed, since the settings
refuse it beside one runtime. In a run, a failed probe or settings read is a stop, as step 7 of
[card-session.md](card-session.md) says, since every later card on this machine would meet it too. A passing preflight does not prove the provider will answer; an
outage at review still takes the routes below.

## Plan review

When authorization is declined, or the other family's provider is evidenced out of usage, unauthenticated or failing,
run this family's own `plan-reviewer` natively by `cross-review` section 4. The pull request body records
“&lt;seat&gt; reviewed the plan; &lt;reason&gt;; the cross-family plan review was therefore not met”, with the refusal or
unavailable provider and its evidence as the reason. That record is the whole exception: an undeclared substitution
is a skip. A review that failed or was capped for any other reason is diagnosed and run again, never substituted or
claimed clean.

In a repository whose settings file names one runtime, run its own `plan-reviewer` natively and record
“&lt;seat&gt; reviewed the plan; &lt;reason&gt;; the cross-family plan review does not apply”, naming the single runtime as the
reason. An undeclared single-family review is a skip.

## The review of the final tree

For each primary-only dispatch here, use `cross-review` section 1's frozen inputs, pending list and validation,
with one fresh native context and the primary seat's configured settings. For a Codex primary, use the
[named read-only seat launcher](codex.md#named-read-only-seat-launcher) with the frozen review dispatch from
`cross-review` section 1. These routes proceed on the one validated result.

When the other family's primary `reviewer` seat cannot be reached because its provider is out of usage,
unauthenticated or failing, use the [Codex primary fallback](#codex-primary-fallback) where eligible. For other
primary-provider outages, run the same `reviewer` charter on this family's own seat. Record in the pull request body
which family reviewed, which was unavailable, how that was established, and that the cross-family gate was unmet.
This route runs one primary pass and no supplemental pass. An undeclared substitution is a skip.

In a repository whose settings file names one runtime there is no other family: the same `reviewer` charter runs on
this family's own seat, in a fresh context, and the pull request body records which family reviewed, that the
repository runs that runtime alone, and that the cross-family gate therefore does not apply. That recording is the
whole of the route: a single-family review the body does not declare is a skip. It runs one primary pass and no
supplemental pass.

When cross-family authorization is declined, run one configured primary `reviewer` on this family's own seat and no
supplemental pass. Record that cross-family review was not authorized and the cross-family gate therefore not met.

Where the `code` tier in "6. Verify and review" gives a change of release notes alone one primary pass, run the other
family's primary `reviewer`, dispatched as `cross-review` section 1 says for that family's seats, and no supplemental
pass. Cross-family authorization, the declined-authorization route and the primary-unavailability routes above apply to
it unchanged. The pull request body records the admission under `## Merge Danger`, as that section says, never as a
declaration after the review line.

On the normal authorized dual-runtime route, if only the supplemental pass is unavailable through login, rate limit
or service interruption, retain the completed primary evidence and declare the missing supplemental pass. Add no
same-family supplemental substitute. Directly after the review line, outside the collapsed findings block, write the declaration as plain body text without code fences:
```text
Supplemental review not completed: <seat>; <reason>; the supplemental cross-family review was not met.
```
Name the seat and evidenced cause. This declaration applies only where the supplemental pass is normally required, never
to the single-runtime, cloud, declined-authorization or primary-unavailability fallback routes or the release-notes
one-pass route.

For result validation, use `cross-review` section 1. The [merging-on-evidence judgement](merge-on-evidence.md)
still holds these declared limitations.

Where the add-on is on, a `sign-off` tier diff whose other family is unavailable and whose external review attempt
settles as `UNAVAILABLE` by either of the routes section 8 step 2 points to proceeds on the substituted pass plus that
record, both declared in the pull request body, because there is no further reviewer to wait for.

In a repository that runs one runtime the `sign-off` tier's first pass is the single-family review above, declared the
same way, then the external review where the add-on is on; where that review settles as `UNAVAILABLE` it proceeds on
that pass plus that record, both declared.

### Codex primary fallback

Use this fallback on the already-authorized dual-runtime route when the actual Claude Code primary dispatch reports
a usage limit, a login failure or a service interruption. Run one fresh, independent native Codex `reviewer` pass on
the frozen final tree and validate the completed verdict under `cross-review` section 1. One primary pass satisfies
this route's reviewer requirement. Record the verdict and each finding's disposition in Review findings, with zero
deferred findings.
A skipped or declined review, a capped pass, a bad invocation, unresolved findings or unavailability of only the
supplemental seat follows its existing route. The `code` tier uses the declaration below. For the `sign-off` tier,
use the [owner-skip conditions](#sign-off-fallback-with-an-owner-skip) when Greptile is on and the
[add-on-off conditions](#sign-off-fallback-with-the-add-on-off) when it is off.

In the saved write-up's `## Review`, put one visible, unindented declaration after the settled review line and
before the first `<details>`. Use plain text outside HTML comments and code fences. For the `code` tier this is the
only declaration in that slot. Publish the same line verbatim in the pull request body. For a usage limit, write
this declaration.

```text
Primary review fallback: completed=codex unavailable=claude-code cause=quota evidence=Claude Code reported its usage limit on dispatch.
```

Use `quota`, `login` or `service` for the observed cause. After `evidence=`, write a redacted, nonblank observation
from the actual attempt in one line, free of control characters, format characters and Unicode line separators.
Keep the review line in the template's base or add-on form as applicable. In the add-on form all three external
review counts are zero. The classifier validates the shape of this account-controlled declaration and the reviewer
verifies the underlying evidence and verdict. The [check contract](merge-on-evidence.md#7-push-authorisation-merging-on-evidence)
governs when this declaration clears the review hold.

For either `sign-off` form, put exactly one visible, unindented `Reviewed commit: <full lowercase commit ID>`
in `## Evidence` of each copy, outside comments, code fences and collapsed sections. Name the current job head,
which must match the pull request head at ready and merge. Follow the governing review-carry checks when a clean
final rebase moves the reviewed head. The fallback settles only the reviewer part of `check`. The applicable
security review, owner and sign-off approvals, required checks, screenshots and owner holds still apply under the
delivery route.

#### Sign-off fallback with an owner skip

Use this route for a pull request when fetched `main` has the external review add-on enabled and the owner's scoped skip
covers the head at delivery under [Deliver step 2](deliver.md#delivery). In both the saved
write-up and the pull request body, the settled `sign-off` review line uses the add-on form with
`greptile_rounds=0 greptile_raised=0 greptile_true=0`. In `## Review`, write the fallback declaration followed by
`Greptile review: skipped by owner`. Keep both lines visible, unindented and verbatim in both copies, between the
review line and the findings block. Use each declaration once in `## Review` and keep that slot to those two lines.

#### Sign-off fallback with the add-on off

Use this route for a pull request when validated fetched `main` settings leave Greptile off. A `greptile` value of
`false`, an omitted key in valid settings or a verified absent settings file means off. Unavailable or invalid
settings hold delivery.

In both copies, start `## Review` with the same visible, settled six-field `sign-off` review line with `deferred=0`.
Copy it verbatim. Put the single visible outage declaration immediately after it and before the collapsed findings.
Start the observation after `evidence=` with a visible letter or number.
Keep that slot to the outage declaration alone and leave `## Review` free of `Greptile review:` declarations.

### Optional Antigravity supplemental review

Where `.agents/factory-settings.json` sets `"supplementalReviewer": { "runtime": "antigravity" }` (with optional
`model`, defaulting to `gemini-4-neon-high`), `reviewer-supplemental` runs through `agy` on both cross-family routes
(Claude-built: Codex primary + Antigravity supplemental; Codex-built: Claude primary + Antigravity supplemental).
The `fabraik-guard` plugin's git guard also runs in the supplemental review and decides nothing else.

Launch `agy` non-interactively with terminal sandboxing, slash commands disabled and a session-only permission policy
denying direct file writes, peer-folder file reads and external MCP/URL tools (known limit: sandboxed shell commands
keep workspace access, so shell-level isolation relies on the reviewer charter). Write the session-only policy to
`<seat-out>/settings.json`:

```json
{
  "permissions": {
    "allow": [
      "command(git diff)",
      "command(git show)",
      "command(git log)",
      "command(git status)",
      "command(git rev-parse)",
      "command(git merge-base)",
      "command(git ls-files)",
      "command(git ls-tree)"
    ],
    "deny": [
      "write_file(*)",
      "read_file(<peer-out>)",
      "mcp(*)",
      "execute_url(*)",
      "download_url(*)"
    ]
  }
}
```

Then run:

```sh
agy --model <model> --sandbox --disable-slash-commands --settings <seat-out>/settings.json --output-format stream-json -p "<prompt>" > <seat-out>/events.jsonl
```

Pass the same frozen refs, `card.md`, `plan.md`, `settled.md`, pending list and peer-folder exclusion, and direct it to
read `.claude/agents/reviewer.md`, `docs/CODING-STANDARDS.md`, `docs/TESTING-STRATEGY.md` and the Surfaces and standing
security guarantees at the end of `AGENTS.md`. Validate the `result` event's `status` (`SUCCESS`) and `response`
against the JSON review object contract (plain-object entries in `findings` and `dismissed`, nonblank `failure_trace`,
not a top-level array) and the `review delivered in full` closing line; no Codex native-child receipt applies. Where
`agy` is unavailable as an executable file on `PATH`, fall back to the repository's configured supplemental seat (Codex
or Claude, matching the primary reviewer) and record the fallback in `## Review`.
