# Strict construction and clerical corrections

This file is part of the `resume` skill: a section number or quoted heading in it names a section of
[its SKILL.md](../SKILL.md).

- **Strict construction has two handoffs.** For each `strict-tdd` claim, first dispatch a test-only handoff,
  carrying a `Stage: test-only` line: its approved plan and file list allow evidence changes only, with independently grounded expectations and the
  failing observation to log: meaningful red, or the absence failure the plan declared under the `tdd`
  skill's declared-failure route. When it returns, commit every change the stage made as one stage commit
  whose message names the claim and says it ends at expected red; the **Chronology audit** below reads
  that commit. Inspect the actual diff and run-log receipt before dispatching any
  implementation. Confirm the failure meets the local testing strategy's behavioural-red qualifications and
  comes from the claimed defect or missing safeguard, rather than the oracle, or is exactly the absence failure
  the plan declared. Confirm no implementation was slipped into the test-only stage. A red run that selected
  more or fewer tests than the frozen identities is rerun with the exact selection. A failure that does not
  qualify stops, before any implementation, for classification by the seat that wrote the plan: a genuinely
  absent baseline takes the strategy's no-baseline alternative as "4. Plan" says, so it never becomes a
  chronology gap. Before implementation dispatch, record the claim, accepted red receipt and coordinator
  validation verdict in the existing branch worklog, explicitly confirming that the inspected diff contains
  evidence-only changes. Carry that record into the implementation handoff with the validated test contract
  fixed: test identities, assertions, expected values and their source. The implementation handoff carries a
  `Stage: implementation` line, one `Frozen test: <file> :: <full title>` line per frozen identity and one or more
  `Red receipt:` lines, each a failing run-log receipt copied whole, together naming every frozen test. Before that
  dispatch the coordinator reads each receipt in the job worktree's run log and confirms it is the exact failing run
  of its frozen test: the command names the file and whole title, and the recorded outcomes show that test failing and
  nothing unrelated failing or passing. No hook checks the `Stage:`, `Frozen test:` or `Red receipt:` lines. The
  `reasons:` line under a receipt, never copied into a handoff, replaces the validation rerun where it shows the
  claimed failure; the coordinator still reruns where the receipt's outcomes are unread (`tests=unread`, a nested run,
  a load failure, no `reasons:` line), where a message does not show the claimed reason, and where the counts show an
  unintended skip or todo (the exact-selection rule above). The chronology audit's
  stage-commit read stays too. Validate once per coherent claim or
  newly distinct safeguard, not per assertion. A newly discovered safeguard stops for classification before
  editing. An incorrect oracle stops for coordinator revalidation and an explicit revised contract before work
  resumes; a builder never quietly edits the frozen assertions to obtain green. The testing strategy owns
  qualifying evidence and alternative admissions; these stages change no mode or owner gate. The session makes no
  part of a `strict-tdd` claim itself, as "5. Build" says.
- **Review repairs.** A true review finding that a `strict-tdd` claim's safeguard is wrong or incomplete, or that
  a distinct behaviour of the claim has no test, is repaired through the same two handoffs: the test-only
  handoff writes the missing test and logs its red against the reviewed tree before any fix, and the
  implementation handoff follows validation. A strict repair never writes its test and fix in one handoff. A
  repair's new test that passes on the reviewed tree logs no red. When the behaviour it covers is present at the
  job base, it is an `existing behaviour` test: it takes the `evidence-required` route with its executed mutation
  and goes to no owner. Otherwise the behaviour was built before its test: the chronology audit treats it as code before
  red, a test-order gap that settles on an executed mutation of that code, never on the owner unless no mutation can be
  made.
- **Clerical corrections.** After planning and required plan review are complete, the coordinator may authorize and
  record a clerical correction. This route is unavailable while owner approval of the completed plan is pending,
  whether from the optional gate or an owner instruction; it introduces no approval requirement when none applies
  and changes no work-pick meaning.

  Source evidence must prove equivalence to the already frozen intended invocation: effective executable,
  arguments, environment and full file/title identities. If that intention was not fixed, return to the seat
  that wrote the plan. Admit only literal spelling, path or shell-quoting repair within unchanged anchored
  exact-selection structure and frozen-set cardinality. Changes to anchors, alternation, regular-expression
  escaping semantics, globs, flags, configuration, environment prefixes or test population do not qualify.
  Quoting repairs must produce the effective arguments/environment already intended. Preserve outcome, scope,
  file list, observer, assertions, expected
  values, oracle, evidence order/timing, construction mode, reviews and owner decisions. Authorization wording
  and ambiguous meaning are excluded.

  Record old/new text, reason and identity proof in the existing worklog and revised handoff; provide that
  record to final review and summarize in the pull request. Builders perform file edits, except in a change the
  session makes itself as "5. Build" says, and cannot self-authorize.
  Uncertain equivalence returns to the seat that wrote the plan; incorrect oracles use existing coordinator
  revalidation and revised-contract steps. Existing required plan review and fresh final-tree review remain.
  Owner-requested preapproval revisions follow Plan
  approval.

  Invalid, misselected or collection-failure receipts supply no meaningful red. Strict construction requires
  the red the plan names, with the correct frozen identities and coordinator validation, before implementation.
  Correcting plan text does not invalidate an actually correct receipt; existing receipt policy applies.
  Implementation already completed without valid red goes to the **Chronology audit** below, which alone
  decides whether the gap is a slip or a test-order gap settled on an executed mutation; later checks cannot manufacture
  earlier evidence.
- **Chronology audit.** Before dispatching the review, and again for each `strict-tdd` review repair before its first
  repair pass by a reviewer seat or its settlement by the session, whichever comes first, audit each `strict-tdd` claim's worklog, stage commit and diff for the red and the coordinator
  validation "5. Build" requires. A record whose red receipt selected exactly the frozen identities and whose
  validation verdict was recorded before implementation dispatch is complete. Any other gap is settled by its kind:

  | Chronology gap | What the record shows | Who settles it |
  |---|---|---|
  | Paperwork slip | The four conditions below hold, but the validation verdict was recorded after implementation dispatch or not at all | The coordinating session |
  | Selection slip | The four conditions below hold, but the red run selected tests beyond the frozen identities | The coordinating session |
  | Test-order gap settled on proof | Code before red: implementation for the claim existed before its frozen tests logged their red, or the record cannot show which came first, and a valid executed mutation proves those tests | The coordinating session |
  | Test-order gap with no possible break | Code before red where no mutation of that code can be made | The owner |

  The four conditions: the test-only stage held evidence changes only, shown by a validation verdict recorded before
  implementation dispatch or by the stage commit's diff; its red receipt was logged in that stage, and no earlier
  receipt shows a frozen identity passing with the same frozen assertions under the same validated contract, since a
  pass before the stage strengthened those assertions, or under a contract since revised, shows nothing about order; the
  stage report shows the red its handoff named: each frozen identity run and failing for the claimed reason, or the run
  stopped by exactly the absence failure the plan declared; and the frozen identities and assertions are unchanged
  since, except through a recorded revised contract. A gap that is both slips is settled as both. Each of these is code
  before red: implementation built in the same handoff as its test, or before it; red obtained by removing, reverting or
  stashing implementation; a red run that left out a frozen identity, other than by stopping at the absence failure the
  plan declared, or failed for a reason neither qualifying nor declared; and a review repair whose new test passed on
  the reviewed tree when the behaviour it covers is absent at the job base. An `existing behaviour` test is never
  a chronology gap and never an owner question: a review repair's new test that passes on the reviewed tree is one
  when its behaviour is present at the job base, and it takes the `evidence-required` route with its executed
  mutation.

  To settle a slip, record in the worklog, marked as made at this audit, the evidence each condition rests on: the
  stage commit where its diff shows the stage held evidence changes only, or the validation verdict recorded before
  implementation dispatch and the red receipt it accepted where that is the proof; the quoted red receipt line; and
  the check of the frozen contract. For a paperwork slip that record is also its validation verdict. Name the slip
  with that evidence on the claim's row of the pull request body's Test receipts. A selection slip's red discharges no
  discrimination proof: the claim takes the executed mutation the `tdd` skill names. A test-order gap settles
  on proof: cite that mutation where its receipts still hold for the frozen tests and their code, or have it run as that
  skill says. A late test without that proof goes back for it, and one a mutation leaves green goes to a builder
  under a revised test contract; neither reaches the owner. Name the gap with its receipts on the claim's Test receipts
  row as a test-order gap settled on proof. No mutation can be made only when no change to the code in the job worktree
  makes the focused test fail by its own assertion and pass once restored: the code lies outside the worktree, or every
  break stops the test running. Only that gap goes to the owner before review, to decide only whether to accept the
  claim without its red run; its discrimination proof stays under the strategy's alternative or stop rule, and the
  protected-invariant mutation still applies. Follow `AGENTS.md`'s Owner gates and Compact instructions: record the gap
  and accepted scope, quoting the exact question and owner approval verbatim. Reuse that acceptance only within the
  session that obtained it and its exact scope, following those gates after compaction; do not repeatedly ask about the
  same accepted gap there. A fresh session cannot infer approval from an earlier session, worklog or memory. A new claim
  or gap outside that acceptance needs its own decision.
