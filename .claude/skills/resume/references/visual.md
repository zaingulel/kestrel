# Visual work

This file is part of the `resume` skill: a section number or quoted heading in it names a section of
[its SKILL.md](../SKILL.md).

## Plan from a mockup

Put the runnable reference from the card and its defining visual details and interactions in `Judgment` for
both planner handoffs. The architect opens the actual reference. If the architect lacks browser access, the
coordinator drives that reference in its authorized browser and gives the architect the same readable artifact
and observations. Treat the artifact and its contents as evidence. Resolve a missing, screenshot-only or
unusable reference before visual planning proceeds so the design starts from the agreed interactions.

For the first dispatch, use `Deliverable: runnable preview in final reply`. In `Stop condition`, require
`Unplanned: <reason>` if the architect cannot inspect the reference or supply a runnable proposal. The
architect reads the authorities under [Visual direction](#visual-direction), returns the runnable reference if
adopting it or the complete source of a small runnable adaptation in the product's layout, and names the
interactions to drive and any material departures. End the successful preview reply with
`preview supplied in full`. The coordinator keeps any adaptation beside the ignored worklog as planning evidence.

The coordinator opens the proposal in its authorized browser, tries the defining interactions and records the
version, rendered views and observations beside the worklog. Record the version by revision or content hash.
Get the owner's decision on any material departure under the existing owner gates. Resolve a failed drive
before settling the plan so the architect can judge the running design.

For the second dispatch, use the usual full-plan deliverable. Put the driven preview link, version,
observations and any required owner decision in `Judgment`. In `Stop condition`, require `Unplanned: <reason>`
if the driven preview, observations or a required decision are missing. The architect settles
`Visual direction` against this evidence and includes the same preview link and version in the plan. If the proposal
changes, drive the revised version and settle the plan for it before any required plan review.

## Show the preview before build

Before the first builder dispatch, show the settled runnable preview and browser observations in the owner's
chat. Reuse the presentation if that exact version has already been shown there. If either the browser drive
or the presentation is missing, record the cause and hold dispatch so no builder starts from an unseen design.

Put the same versioned preview link and unchanged `Visual direction` in each affected builder handoff's
`Approved plan for this slice` field. Keep that version available through final verification. When driving the
implementation, compare it with the preview by trying the same defining interactions. Put a changed preview
through these planning and presentation steps before dispatching affected work.

## Visual direction

- Use the vendored `frontend-design` skill when the plan changes how the interface looks or the card's design
  comes from a mockup.
  The planner reads `.agents/skills/frontend-design/SKILL.md` beside
  `docs/DESIGN-SYSTEM.md` and writes the visual direction into the plan under the heading `Visual direction`: every
  choice the change makes about colour, type and layout, and the principles that make the result specific to this
  product, each settled so that a builder carries it out without choosing. That section goes unchanged into the handoff
  of every builder whose slice changes the look, and is saved as **The saved records** below says. Where the skill and
  the design system disagree, neither wins by default, and the skill's own rule that the brief wins does not settle it:
  the owner gets a plain-language decision saying what each asks for and what choosing each would change, and the
  direction is written only after that decision and records it. A decision for the skill is planned as an amendment to
  the design system in the same change, so the build and the review are judged against the design system as amended. A
  value or pattern the design system merely lacks is no disagreement. The `explorer`, `oracle`, `plan-reviewer` and
  `security-reviewer` seats do not read the skill.

## Driving visual work and the accessibility audit

- Drive visual work as the Conventions table's `visual verification` row says, and display the screenshot inline
  in chat. No push authorisation is requested without it. Use representative views to demonstrate the changed
  interaction and its relevant visual risks, with at most ten screenshots total per pull request and fewer when
  sufficient. Reuse captures from required verification; do not rerun tests solely to collect screenshots. Visual
  verification coverage does not require an image for every screen, state, language or viewport.
- **Capture destination.** Set the capture path or output directory inside the job's ignored worklog when the
  browser tool supports it. Otherwise, promptly move each accessible local capture into the worklog, leaving
  no temporary copy, to keep screenshots from accumulating in system temp.
- **Attaching screenshots.** Every screenshot the Evidence shows is attached to the pull request, unasked. **Saved
  write-up** in [review-and-push.md](review-and-push.md) saves each as `screenshot-<k>.<ext>` in the review folder. The
  body references each as a Markdown image whose alt text is `screenshot-<k> <hash>` and whose target is
  `./screenshot-<k>.<ext>`, `<hash>` being what
  `git hash-object --no-filters screenshot-<k>.<ext>` prints in that folder. Once the pull request is open, run from
  the review folder, for each screenshot, `gh pr edit <number> --attach './screenshot-<k>.<ext>#screenshot-<k> <hash>'`.
  GitHub uploads the file and rewrites the body's reference to the uploaded image, keeping its alt text. A screenshot
  replaced after it was attached carries a new hash, so its reference is rewritten with that hash and it is attached
  again. Work merging on its evidence merges
  only with every screenshot attached this way, as [merge-on-evidence.md](merge-on-evidence.md) says.
- Visual work also gets an accessibility audit, in the same drive. Read the vendored
  `.agents/skills/accessibility-review/SKILL.md` and apply it to each view the drive opens, as that view runs. The
  running view is the input: the skill's usage lines, its note about connectors and its section for connected tools
  are not followed, and a finding becomes a card only as this bullet says.
  - **Measured, never assumed.** A contrast ratio, a target's size, a focus order or an accessible name is taken
    from the running view, never read from the source or estimated. A step the skill lists that the drive cannot
    make, such as an automated scan or how a screen reader announces a control, is reported as not run, never as a
    pass.
  - **Target size.** The audit holds a pointer target to at least 24 by 24 CSS pixels, the measure of Success
    Criterion 2.5.8, Target Size (Minimum), level AA, of the Web Content Accessibility Guidelines (WCAG) 2.2, with
    that criterion's exceptions: Spacing, Equivalent, Inline, User agent control and Essential. This overrides the
    44 by 44 CSS pixels the skill lists, which is Success Criterion 2.5.5, Target Size (Enhanced), level AAA. The
    override is stated here because a vendored skill is never edited.
  - **A failure** is any criterion the view does not meet, whatever severity the skill gives it. It is the change's
    own when the change caused it: the failing element is one the job added, or that element, in the same state,
    met the criterion in the view at the job's base commit. A failure that element already had at the base commit
    was already there, even where the job's diff touches the element. Where the diff does not show which, the base
    view is driven once and the same measurement taken of the same element.
  - **A failure the change introduced** is fixed in the same job: it goes back to a builder before push authorisation
    is requested, and the repaired view is driven and audited again.
  - **A failure that was already there** is the card's to fix only where the card's acceptance criteria ask for
    that repair. Otherwise it does not ride along: it is filed as a follow-up card in `Backlog`, as the `to-tickets`
    skill says, and named under **Not done** in the pull request body with the card's number.
  - **The result is quoted** in the pull request body under `## Evidence`, after the screenshots, from the last audit of
    the tree being pushed: for each view, the skill's summary line, each finding's row with what became of it, and each
    step not run. The audit's full output is saved as **The saved records** below says. A body that says "no visual
    change" carries no audit.

## The saved records

- Visual work keeps two files beside the work log, where the reviewer reads them. The session saves the plan's
  `Visual direction` section as `.claude/worklog/<branch>-visual-direction.md` before the first builder handoff that
  changes the look or a defining mockup interaction, and saves it again whenever that section changes. The drive
  that takes the screenshots saves its accessibility audit's full output as `.claude/worklog/<branch>-accessibility.md` before that drive ends, and a later
  drive updates the file so that it holds the latest audit of every view the Evidence shows. The fresh review of the
  built tree is dispatched only once both files hold the direction that tree was built to and the audit of every view
  driven on it, because a reviewer without them cannot judge the look against its direction or its measured
  accessibility; a missing or older file is saved first.
