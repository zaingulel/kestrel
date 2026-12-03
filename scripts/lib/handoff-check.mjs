// Shared prompt-side agent-spawn contracts behind the thin Claude and Codex hooks.
//
// Builder handoffs (`builder-lite`, `builder`, and `builder-max` share one charter) are refused only when they lack
// what a builder cannot start without, each on exactly one non-empty line of the prompt:
//   1. a Working directory;
//   2. a real focused verification command, never a placeholder;
//   3. a construction mode from docs/TESTING-STRATEGY.md.
// Every failed check is reported together in one rejection, so a session fixes the handoff in one re-send. No other
// helper request is refused for its format. Protected callers (architect, oracle, security-reviewer, reviewer,
// reviewer-supplemental) may start only explorers, whichever runtime they run on.

const CONSTRUCTION_MODES = new Set(["strict-tdd", "evidence-required", "preservation"]);
const MODE_RULE = `exactly one of ${[...CONSTRUCTION_MODES].join(", ")}, alone on its line (the reasoning belongs in the plan; a slice that needs two modes is two handoffs)`;

export const BUILDER_REQUIREMENTS = ["Working directory", "Focused verification command", "Construction mode"];
export const BUILDER_SEATS = Object.freeze(["builder", "builder-max", "builder-lite"]);

function requirementValue(prompt, requirement) {
  const prefix = `${requirement}:`;
  const values = prompt.split(/\r?\n/).filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length).trim());
  return values.length === 1 && values[0] ? values[0] : null;
}

// A placeholder command is an ellipsis or an angle-bracketed description.
function isPlaceholder(value) {
  const trimmed = value.trim();
  return trimmed === "..." || /^<[^>]+>$/.test(trimmed);
}

function missingLineProblems(prompt, requirements, suffixByRequirement = {}) {
  return requirements
    .filter((requirement) => requirementValue(prompt, requirement) === null)
    .map((requirement) => {
      const base = `requires exactly one non-empty '${requirement}:' line, with its value on the same line`;
      return requirement in suffixByRequirement ? `${base}, holding ${suffixByRequirement[requirement]}` : base;
    });
}

function rejection(kind, problems, template) {
  return problems.length === 0
    ? { ok: true }
    : { ok: false, reason: `${kind} handoff ${problems.join("; ")}: fill ${template} instead of hand-writing the handoff` };
}

// Keep decisions on the assigned seat while allowing read-only discovery.
/** @type {ReadonlySet<unknown>} */
const EXPLORER_ONLY_CALLERS = new Set(["architect", "oracle", "security-reviewer", "reviewer", "reviewer-supplemental"]);

/** @type {(callerType: unknown, childType: unknown) => string | null} */
export function helperSeatProblem(callerType, childType) {
  if (EXPLORER_ONLY_CALLERS.has(callerType) && childType !== "explorer") {
    return `${callerType} may start only explorer helpers`;
  }
  return null;
}

export function checkHandoff(toolInput, callerContext = {}) {
  const type = toolInput?.subagent_type;
  const helperProblem = helperSeatProblem(callerContext.callerType, type);
  if (helperProblem) return { ok: false, reason: helperProblem };
  if (!BUILDER_SEATS.includes(type)) return { ok: true };
  const prompt = typeof toolInput?.prompt === "string" ? toolInput.prompt : "";
  const problems = missingLineProblems(prompt, BUILDER_REQUIREMENTS, { "Construction mode": MODE_RULE });
  const mode = requirementValue(prompt, "Construction mode");
  if (mode !== null && !CONSTRUCTION_MODES.has(mode)) {
    problems.push(`construction mode must be ${MODE_RULE}, received '${mode}'`);
  }
  const command = requirementValue(prompt, "Focused verification command");
  if (command !== null && isPlaceholder(command)) {
    problems.push("focused verification command is a placeholder: name the exact command the builder runs");
  }
  return rejection("builder", problems, ".agents/templates/builder-handoff.md");
}
