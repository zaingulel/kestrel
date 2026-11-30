# Review routes

This file is part of the `resume` skill: a section number or quoted heading in it names a section of
[its SKILL.md](../SKILL.md).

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

On the normal authorized dual-runtime route, if only the supplemental pass is unavailable through login, rate limit
or service interruption, retain the completed primary evidence and declare the missing supplemental pass. Add no
same-family supplemental substitute. Directly after the review line, outside the collapsed findings block, write the declaration as plain body text without code fences:
```text
Supplemental review not completed: <seat>; <reason>; the supplemental cross-family review was not met.
```
Name the seat and evidenced cause. This declaration applies only where the supplemental pass is normally required, never to
the single-runtime, cloud, declined-authorization or primary-unavailability fallback routes.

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
