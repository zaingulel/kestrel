---
description: Each seat is an agent role with a narrow charter. This page shows which seat does what in a job and how work passes between seats.
---

# The seats

## Summary

A seat is an agent role with a narrow charter and no more tools than that charter needs. Use this page to see which
seat does what in a job, and how work passes from one seat to another. Before you plan a job or settle a
review, read it, so each piece of work reaches the seat built for it. The seat files hold each charter, and the
[`resume`](../.agents/skills/resume/SKILL.md) skill says when the session dispatches each seat.

The session that talks to the owner coordinates and never builds, with two exceptions. It edits a wording-only change
itself, and it makes a mechanical change itself where three conditions hold. It plans the cards that need no architect, hands
every other edit to a builder seat, settles reviews and delivers.
[`AGENTS.md`](../AGENTS.md#runtime-notes) sets that out, and defines both exceptions, under "Runtime notes".

## Mental model

| Seat | What it does | Edits files? | Its report ends with |
|---|---|---|---|
| `explorer` | Locates code and returns findings with file and line references; judges nothing | No | No set line |
| `architect` | Plans changes routed to the architect under [Planning](AI-WORKFLOW-job.md#planning) | No | `plan delivered in full` for a plan or the [preview reply's finish line](../.agents/skills/resume/references/visual.md#plan-from-a-mockup) |
| `plan-reviewer` | Reads the fixed plan before any build, for feasibility, scope, coherence and security | No | `plan review delivered in full` |
| `builder-lite` | Builds a mechanical slice that strong checks verify and that leaves no judgment | Yes | `final on-disk state = ...` |
| `builder` | Builds one bounded slice whose plan leaves no consequential judgment | Yes | `final on-disk state = ...` |
| `builder-max` | The builder charter at higher capability, chosen first where uncertainty or the cost of a defect warrants it | Yes | `final on-disk state = ...` |
| `tester` | After a slice adds or changes tests, breaks each new behaviour on purpose in an isolated clone under the job's ignored worklog and reports every break its tests left green | Its private clone and test-run temporary files | No set line |
| `reviewer` | Challenges the final diff and traces a material failure path through callers and tests | No | `review delivered in full` |
| `reviewer-supplemental` | Applies the same charter independently and picks its own failure path | No | `review delivered in full` |
| `security-reviewer` | Reviews a change that widens a surface the `security review` row of the Surfaces table names | No | `security review delivered in full` |
| `oracle` | Reasons through one named unresolved problem: a novel design, an independent derivation or a stalled diagnosis | No | `brief delivered in full` |

The `explorer` and `builder-lite` seats run on cheaper models. By default only the seats
[`AGENTS.md`](../AGENTS.md#runtime-notes) names under "Runtime notes" reach the costliest models; the owner's
instruction or seat settings file overrides that. A builder's higher
capability never widens its scope. [Why it is shaped this way](AI-WORKFLOW.md#why-it-is-shaped-this-way) explains how
the agents choose a seat by the judgment a slice still holds.

## How it works

```mermaid
flowchart LR
    accTitle: Who hands what to whom between the seats
    accDescr: The coordinating session hands work to the architect, plan reviewer, builder and primary reviewer. The normal authorized dual-runtime route also calls the supplemental reviewer. Security reviewer, explorer and oracle dispatches remain conditional. Each reviewer, the architect, the oracle and the security reviewer can send a bounded lookup directly to an explorer.
    O[Coordinating session]
    O -->|planner handoff| A[architect]
    A -->|fixed plan, where a plan review is required| PR[plan-reviewer]
    PR -->|findings| O
    O -->|builder handoff, one slice| B[builder]
    B -->|diff and focused evidence| O
    O -->|final tree| R[reviewer]
    R -->|findings| O
    O -.->|normal authorized dual-runtime route: same frozen tree| RS[reviewer-supplemental]
    RS -.->|independent findings| O
    O -.->|trust perimeter widened| S[security-reviewer]
    O -.->|locate only| E[explorer]
    O -.->|named escalation| X[oracle]
    A -.->|bounded lookup| E
    X -.->|bounded lookup| E
    S -.->|bounded lookup| E
    R -.->|bounded lookup| E
    RS -.->|bounded lookup| E
    click A href "/.claude/agents/architect"
    click PR href "/.claude/agents/plan-reviewer"
    click B href "/.claude/agents/builder"
    click R href "/.claude/agents/reviewer"
    click RS href "/.claude/agents/reviewer-supplemental"
    click S href "/.claude/agents/security-reviewer"
    click E href "/.claude/agents/explorer"
    click X href "/.claude/agents/oracle"
```

The preceding diagram shows who hands what to whom, and each seat name here links that seat's charter. The
coordinating session is the only seat that talks to every other seat. It sends the
[architect](../.claude/agents/architect.md) a planner handoff. Where the card requires a plan review, the fixed plan
goes to the [plan reviewer](../.claude/agents/plan-reviewer.md). A [builder-lite](../.claude/agents/builder-lite.md),
[builder](../.claude/agents/builder.md) or [builder-max](../.claude/agents/builder-max.md) receives one slice and
returns its diff with focused evidence. The [reviewer](../.claude/agents/reviewer.md) reads the final tree and returns
findings rather than fixes. On the normal authorized dual-runtime route, the
[supplemental reviewer](../.claude/agents/reviewer-supplemental.md) independently reads the same frozen tree and returns findings.
[The review route](../.agents/skills/cross-review/SKILL.md#1-dispatch-the-required-seats-as-configured) owns how both passes stay independent.
A dotted arrow carries a dispatch only when its condition holds. A widened trust perimeter
calls the [security reviewer](../.claude/agents/security-reviewer.md) and a named escalation calls the
[oracle](../.claude/agents/oracle.md). The session, architect, oracle, security reviewer and each reviewer ask
their own [explorer](../.claude/agents/explorer.md) for bounded location work.

### Handoffs

Every dispatch to a builder is a filled copy of [the builder template](../.agents/templates/builder-handoff.md). It
carries the slice, its claim, the construction mode, the working directory and the files to edit. It also carries the
evidence, the observer, the independent oracle, the focused verification command and the stop condition. Every
dispatch to the architect is a filled copy of [the planner template](../.agents/templates/planner-handoff.md). It
carries the decision, the scope, the discovery, the judgment asked for, the deliverable and the stop condition.

The handoff hook refuses a handoff with a missing labelled line or an unfilled slot. It checks builder handoffs on both
runtimes, and architect handoffs on Claude Code. The hook checks shape only, never whether the plan is sound or
followed. A builder checks the same lines itself before it edits, and stops on a decision the plan left open.

A builder proves only its own slice. The full suite, every commit and the convergence evidence stay with the
coordinating session, as [the `resume` skill](../.agents/skills/resume/SKILL.md#5-build) says under "5. Build".
[Enforcement and instruction](AI-WORKFLOW-enforcement.md) explains how the hook works on each runtime.

### Discovery on each runtime

On both runtimes, the seat that needs the lookup receives the Explorer's map privately, checks the cited
code and makes its own judgment. [The handoff hook](AI-WORKFLOW-enforcement.md#the-handoff-hook-on-each-runtime)
limits the protected seats' helper choices. The architect and other specialists can use a completed map
or request their own bounded lookup. [The `resume` skill](../.agents/skills/resume/SKILL.md#4-plan) owns those
dispatches.

Each full reviewer traces a failure path even when the result is clean. Once both complete reviews validate,
one reviewer can take a focused question about a material uncertainty. [The review route](../.agents/skills/cross-review/SKILL.md#2-settle-the-findings)
owns the follow-up and keeps the peer's findings private.

### One charter on two runtimes

Each seat has one charter, written once for Claude Code under `.claude/agents/` and once for Codex under
`.codex/agents/`. The two bodies must match, except for how each runtime invokes a skill: `/{{NAME}}` on Claude Code,
`${{NAME}}` on Codex. A check compares them and checks the runtime settings around each body on their own. A repository's
own custom seat needs no counterpart on the other runtime, but the check still validates its definition.

The supplemental seats point to the primary reviewer charter body for their runtime. Each keeps its own settings,
so sharing the review lenses does not replace the primary model or change the supplemental model.

### Plan review across model families

The `plan-reviewer` reads a `plan-first` card's plan before any builder starts. Normally the other model family
reviews it: a Claude-written plan goes to Codex, and a Codex-written plan to Claude. A writer's own family tends to repeat its
mistakes, so the other family is more likely to catch a plausible one. [The `resume`
skill](../.agents/skills/resume/SKILL.md#4-plan) owns which cards get the review, and [the `cross-review`
skill](../.agents/skills/cross-review/SKILL.md#4-review-a-plan-before-the-build) owns how it runs.

### Standards enter at planning

Every seat that plans, builds or reviews code reads the coding standards before it starts, as
[`AGENTS.md`](../AGENTS.md#coding-standards-and-the-executed-test-bar) says. The standards also set what a test or tool
may cost, and the plan makes that choice. A builder cannot change a plan once it arrives. So a standard read only at
build time reaches the work after the plan fixes its design, and a finding then costs a replan.

### Seat settings in an adopting repository

Each seat file sets its seat's model and effort, and on Claude Code its turn limit. Those values are defaults. An
adopting repository may name another value for a seat in its own seat settings file. An override changes a value the
seat file already carries, never its instructions. A render command applies that file
to the seat files, and every release update applies it again. A guide page that names a seat's model names the
default. [The `shared-files` skill](../.agents/skills/shared-files/SKILL.md#repository-settings-and-requirements) owns
how a repository overrides a seat and what an override may not do.

## Where the rules live

- The seat files under `.claude/agents/` and `.codex/agents/`: each seat's charter, tools, model, effort and turn limit.
- [`AGENTS.md`](../AGENTS.md#runtime-notes) under "Runtime notes" and "Codex model routing": which seats exist, which
  seats reach the costliest models and how the session dispatches a seat.
- [`AGENTS.md`](../AGENTS.md#coding-standards-and-the-executed-test-bar) under "Coding standards and the executed test
  bar": which seats read the coding standards.
- [The builder template](../.agents/templates/builder-handoff.md) and
  [the planner template](../.agents/templates/planner-handoff.md): the labelled lines of each handoff, and what to do
  with a capped builder.
- [The `resume` skill](../.agents/skills/resume/SKILL.md#4-plan) under "4. Plan" and "5. Build": who plans, which plans
  get a review, which builder takes a slice and what a builder may run.
- [The `cross-review` skill](../.agents/skills/cross-review/SKILL.md): how a review or a plan review runs on the other
  model family.
- [The `shared-files` skill](../.agents/skills/shared-files/SKILL.md#repository-settings-and-requirements): how a
  repository overrides a seat, and the limits on an override.

## Failure modes

- **A seat reaches its turn limit.** A capped reply lacks the finish line for its deliverable in
  [Mental model](#mental-model). A capped seat never resumes. A fresh builder takes any remaining builder work
  as a smaller slice. The [planning step](../.agents/skills/resume/SKILL.md#4-plan) handles specialist caps and
  unplanned replies.
- **A handoff leaves a decision open.** The plan settles judgment that would make a handoff unreliable, or the session
  splits the slice smaller. The session never absorbs it by editing, and a builder that meets it stops and asks.
- **A handoff is incomplete.** The handoff hook refuses it. On Codex it also refuses a builder dispatch with no saved
  handoff, and every tool call of a builder thread that started without one.
- **A handoff is complete but wrong.** The hook passes it, because it checks shape only. The plan review, the builder's
  own stop rule and the final review catch a wrong handoff instead.
- **The plan-review seat is unreachable.** Another seat reviews the plan and the pull request body says so.
  [The `resume` skill](../.agents/skills/resume/SKILL.md#4-plan) owns that route under "4. Plan".
- **The two runtimes' charters differ.** The commit check names the seat, both files and the differing lines. A builder
  corrects both charters together at their source, and an adopter receives the correction through a release update.
- **A seat file and the seat settings file disagree.** The contract test fails and names the seat. It stays red until
  the render command applies the settings file and the session commits the result. Every command that applies the
  settings file refuses one that breaks an override limit before it writes anything.

## Key files

- `.claude/agents/` and `.codex/agents/`: the seat files.
- `.agents/templates/builder-handoff.md` and `.agents/templates/planner-handoff.md`: the handoff templates.
- `.claude/hooks/check-builder-handoff.mjs` and `.codex/hooks/check-builder-handoff.mjs`: the handoff hooks, which share
  `scripts/lib/handoff-check.mjs`.
- `scripts/lib/check-agents.mjs`: the check that compares charters across the runtimes.
- `scripts/lib/seat-settings.mjs`: the seat settings file's path, schema and what it refuses.
- `docs/CODING-STANDARDS.md`: the standards every planning, building and reviewing seat reads.

## Where to go next

- [The life of one change](AI-WORKFLOW-job.md) shows where each seat acts in a job.
- [The evidence bar](AI-WORKFLOW-evidence.md) explains what a builder's report must prove.
- [Enforcement and instruction](AI-WORKFLOW-enforcement.md) separates what the handoff hook refuses from what rests on
  an instruction.
