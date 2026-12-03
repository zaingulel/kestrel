---
name: tdd
description: 'The test-first method for building a feature or fixing a bug at our bar: red-green in vertical slices, deterministic where possible, with the shared test labels, discrimination proof and receipt rules, non-tautological, tested at the real interface. The builder reads this before writing tests; invoke "/tdd" to apply it directly.'
---

This is the METHOD and the shared evidence rules every repository keeps: test labels, the declared-failure route,
discrimination proof and receipts. The local `docs/TESTING-STRATEGY.md` owns WHICH evidence a claim needs: its
construction modes, observers, suites and subject floors, such as trust, security, privacy, honesty or a local
tripwire. A local subject floor wins and keeps its stricter mode or mutation. A local sentence that restates a rule
below without tying it to a subject floor is stale: the rule here applies, and the local document is not edited for
it. In PLANNING it is a design lens: pick the seam, name the failing test and where its expected value comes
from independently, and treat hard-to-test as a design smell. In BUILDING it is the loop below. In REVIEW it is an
adversarial audit: attack each new test against the anti-patterns and check the discrimination proof
"Discrimination proof" below selects.

## The loop (red then green, one slice at a time)

Applies in full when strict test-first sequencing is selected under the testing-strategy authority; a builder
outside that selection follows its handed-off construction mode and owes the final discrimination evidence
"Discrimination proof" below selects, with expected values from an independent oracle. Permission to group focused
evidence does not change the strict test-first learning cycle below.

- **Meaningful red before green.** For one coherent claim, write the smallest focused set of cases needed to expose it,
  with independently fixed expectations, and run it through `node scripts/run-log.mjs`. The local testing strategy owns
  qualifying behavioural red, including its production-import distinction, and absent-baseline alternatives other than the
  declared failure "Test labels" below owns. Follow
  `resume`'s staged dispatch under "5. Build": the test-only handoff ends at the expected red it names, and
  implementation starts only after coordinator validation with the test contract fixed. An incorrect oracle returns for
  revalidation and an explicit revised contract.
- **Green.** In the implementation stage, write only enough code to pass the validated case set.
- **Vertical slices.** One coherent claim's focused case set, then its minimal implementation, repeat. A claim
  may contain related material behaviours or cases; additional assertions or related cases alone do not create
  another checkpoint. Independently distinct safeguards or claims start their own cycle. Preserve the validated
  test contract and expectations. The first slice is a tracer bullet: one path end-to-end, then build outward.
- **Refactor only after green**, as the separate Simplify step.

## What a good test is

- **Tests behaviour through the real public interface**: at the evidence route `docs/TESTING-STRATEGY.md` names
  for this claim (the driven UI, or the function that owns the rule), never a private detail; it survives an
  internal rename.
- **Deterministic wherever possible.** Seed randomness (keep draw-order parity), pin dates and fixtures, no
  wall-clock or network. Validate REAL behaviour against the real fixtures the `fixtures` row of the
  Conventions table in `.agents/REPOSITORY.md` names, never a synthetic one.
- **Asserts the actual promise, not a structural proxy.** For visual promises — order, placement, visibility —
  assert the RENDERED result (computed style, bounding box, `toBeVisible`), never DOM order or an attribute.
- **Rejects plausible wrong behaviour.** Meet the proof "Discrimination proof" below selects; the orchestrator
  validates qualifying ordinary red-green evidence and performs required convergence mutations.

## Anti-patterns (the three ways a test lies)

- **Implementation-coupled:** asserts internals or a side channel; tell: breaks on a refactor with behaviour
  unchanged.
- **Tautological:** the expected value is recomputed the way the code computes it. Expected values come from an
  INDEPENDENT source: a hand-computed literal, a worked example, the spec.
- **Horizontal slicing:** batching tests for unrelated claims or independently distinct safeguards before
  implementing any of them, instead of completing one coherent claim's red-then-green cycle.

## Mocking

Mock only at real system boundaries (external APIs, the clock, randomness); never your own code or internal
collaborators.

## Test labels

Each new test in a plan's claim record carries one label. `new behaviour`: the behaviour is absent at the job base, the
merge-base with `origin/main`, so the test must fail first, and its claim is `strict-tdd` with both handoffs.
`existing behaviour`: the behaviour is already present at the job base, so the test cannot fail first; the executed
mutation, a deliberate break of the code it covers, proves it. A test the plan identifies is its own
`evidence-required` claim built before any claim that changes that code, and a review repair's test takes the mutation
route `resume`'s `references/strict-construction.md` names. An `existing behaviour` test never reaches the owner as a
chronology gap.

A `strict-tdd` claim takes the declared-failure route only when its runnable baseline is genuinely absent: no existing
public interface can observe the missing behaviour, so its test can only fail because its code does not exist yet (a
missing module, file, command or symbol, or a compile error). Difficulty running an existing system does not establish
an absent baseline, and a test that reaches for a not-yet-created module where an existing interface could observe the
behaviour does not qualify. Before implementation the plan fixes acceptance examples with independently sourced
expectations and names a sufficient alternative: its observer, bounded implementation increments, the exact failure
that absence gives, and the executed convergence mutation as its discrimination proof. The claim stays `strict-tdd`
with both handoffs: the test-only stage logs that declared failure in place of meaningful red, and the coordinator
confirms it is exactly the declared failure before any implementation.

## Discrimination proof

At convergence, the orchestrator validates the selected proof. For ordinary behaviour, an independently grounded
counterexample executed and logged before implementation discharges an equivalent mutation only when it failed because
of the claimed defect and the identical test, oracle and materially equivalent environment pass after the fix. Record
the ordinary behaviour, the plausible mutation, and why that prior failure rejects the same wrong behaviour. Red must
meet the local strategy's behavioural qualifications; an oracle failure, edited assertions or unavailable execution do
not qualify. If the oracle proves wrong, stop for coordinator revalidation and an explicit revised test contract under
`resume`; quietly changing assertions invalidates the evidence.

Without qualifying pre-fix red, ordinary new or changed behaviour requires an executed wrong-behaviour check:
deliberately introduce one plausible mutation per distinct material behaviour, bound or value the claim states, observe
the claim's focused test fail, restore the implementation, and observe that test green. Every changed protected
invariant, including trust, security, privacy and honesty, and any invariant a local subject floor protects, retains one
explicit adversarial convergence mutation; qualifying ordinary red never replaces it. The local strategy's text-only
route and `preservation` keep their own evidence. Builders never perform mutation/revert cycles. Before it dispatches
the fresh review, the orchestrator executes and logs every required mutation, its red run and its restored green run
each selecting that claim's focused test; a claim without those logged runs is not ready for review. Where the local
strategy lets a tester run discharge an ordinary behaviour's mutation, as `resume`'s `references/tester.md` says, that
run stands in for the orchestrator's; a protected invariant's mutation is never discharged that way.

For every claim, the plan or pull request body records the observer, independent oracle, plausible mutation, selected
discrimination route and focused evidence; for `preservation`, the plausible mutation is `not-applicable` and the
unchanged protected contract is named. A required but unexecuted mutation is a review finding.

## Receipts

Every executed check, including qualifying pre-fix red and green or a required mutation's red and restored green, runs
through `node scripts/run-log.mjs` so a script writes its exit code, and the pull request body quotes those lines. The
checks the local strategy leaves to the pre-push hook on the direct route are the exception: the landed push is their
evidence, and the hook's output is never quoted as a receipt.

A receipt of a plain `node --test` run also carries a `tests=` field: `unread`, or an encoded, paste-safe summary of the
totals and every test that did not pass, opaque to the handoff scans. The failure code and first message line of each
such test go only to an indented `reasons:` line under the receipt in the run log, which is never pasted into a
handoff, a pull request or other published text.

Every receipt ends `head=<H> tree=<T> diff=<D>`. `D` fingerprints the uncommitted changes, staged or not, and untracked
files by content, with ignored files excluded: `none` for a clean tree, `unknown` when the state or the repository
could not be read, otherwise 16 hex characters, written `<before>-><after>` when the command itself changed the files.
The same code gives the same `D`; any edit changes it. A receipt's starting fingerprint is its single `diff=` value, or
the part before `->`. A mutation proof is three receipts of the same focused test: the passing run, the mutation's red
run and the restored green run, all at the same known `head=`. The red run counts as run over changed code only when its
starting fingerprint is 16 hex characters and differs from the passing run's starting fingerprint, and the restored
green run's starting fingerprint equals the passing run's. A red receipt whose starting fingerprint equals the passing
run's, or is `none`, is no mutation evidence, whatever its value after `->`. A receipt with `diff=unknown` proves no
mutation. The comparison only
corroborates that the tree changed before the run; the reviewed mutation names which code changed. The reviewer refuses
a mutation receipt that fails this check as an unexecuted mutation. A pre-fix red and its unchanged-test green are not
mutations and need no comparison beyond the rules above.

A package binary is receipted through `npx <binary>`, for example `node scripts/run-log.mjs lint -- npx eslint .`: on
Windows `run-log` starts bare `npm` and `npx` and no other `.cmd` shim, so a bare package binary is logged there as
`spawn failed` with exit 127.

## Acceptance

Report the handed-off stage honestly: expected red is the completed test-only stage, not completed implementation.
Completed implementation clears the focused checks and lint the handoff requires; the orchestrator owns broader
convergence and the discrimination proof above. Then hand to review and Simplify.
