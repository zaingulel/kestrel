<!--
Planner handoff template. Everything below the ---8<--- line is the shared prompt for
architect dispatches. Fill every {{SLOT}} before dispatch; on Claude Code the prompt-side
handoff checker rejects an incomplete contract, and on Codex no hook reads an architect
dispatch. Discovery supplies completed findings or a bounded unresolved lookup the architect owns.

The `Deliverable:` line names the plan file on Claude Code or the full plan in the final reply on Codex.
For mockup-led cards, [mockup planning](../skills/resume/references/visual.md#plan-from-a-mockup) specifies
what the existing fields carry for each dispatch. The `resume` skill under "4. Plan" owns result handling.
-->
---8<---
Decision: {{DECISION}}
Scope: {{SCOPE}}
Discovery: {{DISCOVERY}}
Judgment: {{JUDGMENT}}
Deliverable: {{DELIVERABLE}}
Stop condition: {{STOP_CONDITION}}

Standing instructions:
- Answer only this decision. Do not broaden the scope or propose adjacent work.
- Discovery carries completed findings with `file:line` references and explicit unresolved gaps, or a
  bounded unresolved lookup. Dispatch only `explorer` for that lookup and wait for completed findings before
  planning. On Claude Code, give it a distinct named findings file. On Codex, ask for a final reply and give
  it no OUTPUT FILE.
- An unbounded lookup or insufficient evidence to plan stops with `Unplanned: <reason>` as the charter says.
- Plan every slice to `docs/CODING-STANDARDS.md`, what a test or tool may cost included; a builder cannot change
  the plan once it arrives.
