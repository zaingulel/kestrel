// handoff-check.test.mjs — the prompt-side builder handoff contract and the helper-seat rules.
// A builder handoff is refused only when it lacks what a builder cannot start without: a Working directory, a real
// Focused verification command and one of the three construction modes. No other helper request is refused for its
// format. The required-field list is spelled out here, not imported, so dropping a field from the guard turns the test
// for that field red instead of deleting it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkHandoff, BUILDER_REQUIREMENTS } from "./handoff-check.mjs";
import { presentRuntimes } from "./runtimes.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const PRESENT = presentRuntimes(ROOT);
const withoutClaude = !PRESENT.includes("claude") && "the settings file names no claude runtime";
const EXPECTED_BUILDER_FIELDS = ["Working directory", "Focused verification command", "Construction mode"];
const UNREADABLE_PAYLOAD = "agent handoff payload is unreadable";

const GOOD_BUILDER = [
  "Slice: Cycle-time card shows the unavailable state",
  "Claim: with under 30 percent commitment coverage the card renders the unavailable copy",
  "Construction mode: evidence-required",
  "Plan:",
  "- edit the card renderer and its Playwright spec",
  "Files to edit:",
  "- src/widgets/status-card.js",
  "Evidence that lands with this slice:",
  "- tests/cycle-time-card.spec.ts: 'cycle time card explains unavailable data'",
  "Focused verification command: npm test -- --grep \"cycle time card explains unavailable data$\"",
  "Stop condition: the spec passes and lint is clean",
  "Working directory: /tmp/jobs/123",
  "",
  "Standing contract: report what you verified; end with the literal line final on-disk state = fixed",
].join("\n");

function withLine(prompt, field, replacement) {
  return prompt.split("\n").map((line) => (line.startsWith(`${field}:`) ? replacement : line)).join("\n");
}

function withoutLine(prompt, field) {
  return prompt.split("\n").filter((line) => !line.startsWith(`${field}:`)).join("\n");
}

// Fill every {{SLOT}} below the ---8<--- line of a template with a sample value.
function filledTemplate(relativePath, values) {
  const source = readFileSync(resolve(ROOT, relativePath), "utf8");
  const body = source.slice(source.lastIndexOf("---8<---") + "---8<---".length);
  return body.replace(/{{([A-Z][A-Z0-9_]*)}}/g, (_match, slot) => {
    if (!(slot in values)) throw new Error(`no sample value for template slot ${slot}`);
    return values[slot];
  });
}

test("the guard's required-field list is the documented one", () => {
  assert.deepEqual(BUILDER_REQUIREMENTS, EXPECTED_BUILDER_FIELDS);
});

test("a filled builder handoff passes for all three builder seats", () => {
  assert.deepEqual(checkHandoff({ subagent_type: "builder", prompt: GOOD_BUILDER }), { ok: true });
  assert.deepEqual(checkHandoff({ subagent_type: "builder-max", prompt: GOOD_BUILDER }), { ok: true });
  assert.deepEqual(checkHandoff({ subagent_type: "builder-lite", prompt: GOOD_BUILDER }), { ok: true });
});

// Mutation: drop `builder-lite` from the guarded set and this handoff passes through as an unknown type.
test("builder-lite is guarded exactly like builder: a missing required line blocks", () => {
  const missing = withoutLine(GOOD_BUILDER, "Working directory");
  assert.equal(checkHandoff({ subagent_type: "builder", prompt: missing }).ok, false);
  assert.equal(checkHandoff({ subagent_type: "builder-lite", prompt: missing }).ok, false);
});

test("the real builder template, filled, passes the guard and carries every required line", () => {
  const prompt = filledTemplate(".agents/templates/builder-handoff.md", {
    SLICE_TITLE: "Cycle-time card unavailable state",
    CLAIM: "the card renders the unavailable copy under 30 percent coverage",
    CONSTRUCTION_MODE: "evidence-required",
    WORKTREE_ROOT: "/tmp/jobs/123",
    PLAN: "Edit the renderer; add the spec.",
    FILES: "- src/widgets/status-card.js",
    TEST: "- tests/cycle-time-card.spec.ts",
    OBSERVER: "the rendered card text",
    INDEPENDENT_ORACLE: "the acceptance criterion's exact copy",
    FOCUSED_TEST_COMMAND: "npm test -- --grep \"cycle time card explains unavailable data$\"",
    STOP_CONDITION: "spec green, lint clean",
  });
  assert.deepEqual(checkHandoff({ subagent_type: "builder", prompt }), { ok: true });
  for (const field of EXPECTED_BUILDER_FIELDS) {
    assert.equal(prompt.split("\n").filter((line) => line.startsWith(`${field}:`)).length, 1, `template must carry one '${field}:' line`);
  }
});

test("every required builder line blocks when missing, duplicated, or empty", () => {
  for (const field of EXPECTED_BUILDER_FIELDS) {
    const missing = withoutLine(GOOD_BUILDER, field);
    assert.match(/** @type {string} */ (checkHandoff({ subagent_type: "builder", prompt: missing }).reason), new RegExp(`'${field}:'`));
    const empty = withLine(GOOD_BUILDER, field, `${field}:   `);
    assert.equal(checkHandoff({ subagent_type: "builder", prompt: empty }).ok, false, `${field} empty`);
    const duplicated = `${GOOD_BUILDER}\n${field}: again`;
    assert.equal(checkHandoff({ subagent_type: "builder", prompt: duplicated }).ok, false, `${field} duplicated`);
  }
});

test("the construction mode must be one of the three testing-strategy modes", () => {
  const prompt = withLine(GOOD_BUILDER, "Construction mode", "Construction mode: vibes");
  const result = checkHandoff({ subagent_type: "builder", prompt });
  assert.equal(result.ok, false);
  assert.match(/** @type {string} */ (result.reason), /strict-tdd, evidence-required, preservation/);
  for (const mode of ["strict-tdd", "evidence-required", "preservation"]) {
    const accepted = withLine(GOOD_BUILDER, "Construction mode", `Construction mode: ${mode}`);
    assert.equal(checkHandoff({ subagent_type: "builder", prompt: accepted }).ok, true, mode);
  }
});

test("a placeholder focused verification command blocks", () => {
  for (const placeholder of ["...", "<command>"]) {
    const prompt = withLine(GOOD_BUILDER, "Focused verification command", `Focused verification command: ${placeholder}`);
    const result = checkHandoff({ subagent_type: "builder", prompt });
    assert.equal(result.ok, false, placeholder);
    assert.match(/** @type {string} */ (result.reason), /placeholder/);
  }
});

test("an architect handoff passes with no format check", () => {
  assert.deepEqual(checkHandoff({ subagent_type: "architect", prompt: "decide where the copy lives" }), { ok: true });
  assert.deepEqual(checkHandoff({ subagent_type: "architect" }), { ok: true });
  assert.deepEqual(checkHandoff({ subagent_type: "architect", prompt: "Decision: {{DECISION}}" }), { ok: true });
});

test("a builder handoff is not refused for an unfilled slot or a revert instruction", () => {
  const slot = withLine(GOOD_BUILDER, "Slice", "Slice: {{SLICE_TITLE}}");
  assert.deepEqual(checkHandoff({ subagent_type: "builder", prompt: slot }), { ok: true });
  for (const phrase of ["Then verify mutation-sensitivity yourself by reverting.", "Re-prove your own test before reporting."]) {
    assert.deepEqual(checkHandoff({ subagent_type: "builder", prompt: `${GOOD_BUILDER}\n${phrase}` }), { ok: true }, phrase);
  }
});

test("a handoff with several defects is rejected once, naming every one", () => {
  const twoDefects = withLine(withoutLine(GOOD_BUILDER, "Working directory"), "Construction mode", "Construction mode: vibes");
  const result = checkHandoff({ subagent_type: "builder", prompt: twoDefects });
  assert.equal(result.ok, false);
  assert.match(/** @type {string} */ (result.reason), /'Working directory:'/);
  assert.match(/** @type {string} */ (result.reason), /'vibes'/);
  assert.equal(/** @type {string} */ (result.reason).split(".agents/templates/builder-handoff.md").length - 1, 1);
});

test("the construction-mode and missing-line rejections say how the line is written", () => {
  const vibes = checkHandoff({ subagent_type: "builder", prompt: withLine(GOOD_BUILDER, "Construction mode", "Construction mode: vibes") });
  assert.match(/** @type {string} */ (vibes.reason), /alone on its line/);
  assert.match(/** @type {string} */ (vibes.reason), /two handoffs/);
  const missingDirectory = withoutLine(GOOD_BUILDER, "Working directory");
  assert.match(/** @type {string} */ (checkHandoff({ subagent_type: "builder", prompt: missingDirectory }).reason), /on the same line/);
  const missingModeResult = checkHandoff({ subagent_type: "builder", prompt: withoutLine(GOOD_BUILDER, "Construction mode") });
  assert.match(/** @type {string} */ (missingModeResult.reason), /alone on its line/);
  assert.match(/** @type {string} */ (missingModeResult.reason), /two handoffs/);
});

test("other agent types and malformed input pass through", () => {
  assert.deepEqual(checkHandoff({ subagent_type: "reviewer", prompt: "review the diff" }), { ok: true });
  assert.deepEqual(checkHandoff({ subagent_type: "explorer" }), { ok: true });
  assert.deepEqual(checkHandoff(null), { ok: true });
  assert.deepEqual(checkHandoff({ subagent_type: "builder", prompt: 42 }).ok, false);
});


test("ANTI-REGRESSION: protected Claude seats may delegate only to explorer", () => {
  const children = [
    ["explorer", { subagent_type: "explorer" }, true],
    ["builder", { subagent_type: "builder", prompt: GOOD_BUILDER }, false],
    ["builder-lite", { subagent_type: "builder-lite", prompt: GOOD_BUILDER }, false],
    ["builder-max", { subagent_type: "builder-max", prompt: GOOD_BUILDER }, false],
    ["architect", { subagent_type: "architect", prompt: "decide where the copy lives" }, false],
    ["oracle", { subagent_type: "oracle" }, false],
    ["security-reviewer", { subagent_type: "security-reviewer" }, false],
    ["reviewer", { subagent_type: "reviewer" }, false],
    ["missing", {}, false],
    ["null input", null, false],
    ["empty", { subagent_type: "" }, false],
    ["null", { subagent_type: null }, false],
    ["number", { subagent_type: 42 }, false],
    ["boolean", { subagent_type: false }, false],
    ["object", { subagent_type: {} }, false],
    ["array", { subagent_type: ["explorer"] }, false],
    ["capitalized", { subagent_type: "Explore" }, false],
    ["leading whitespace", { subagent_type: " explorer" }, false],
    ["trailing whitespace", { subagent_type: "explorer " }, false],
    ["whitespace only", { subagent_type: " " }, false],
    ["invalid builder prompt", { subagent_type: "builder", prompt: "not a handoff" }, false],
  ];
  for (const [callerType, reason] of [
    ["architect", "architect may start only explorer helpers"],
    ["oracle", "oracle may start only explorer helpers"],
    ["security-reviewer", "security-reviewer may start only explorer helpers"],
    ["reviewer", "reviewer may start only explorer helpers"],
    ["reviewer-supplemental", "reviewer-supplemental may start only explorer helpers"],
  ]) {
    for (const hasCallerId of [true, false]) {
      for (const [label, toolInput, allowed] of children) {
        assert.deepEqual(checkHandoff(toolInput, { callerType, hasCallerId }), allowed ? { ok: true } : { ok: false, reason }, `${callerType}, ID ${hasCallerId}, ${label}`);
      }
    }
  }

  // A caller id with no readable type is admitted: the identity is no longer judged, only a readable protected seat.
  const unreadable = /** @type {{ callerType?: unknown, hasCallerId: boolean }[]} */ ([
    { hasCallerId: true },
    { callerType: undefined, hasCallerId: true },
    { callerType: "", hasCallerId: true },
  ]);
  for (const callerType of [null, 42, false, {}, [], ["architect"]]) {
    for (const hasCallerId of [true, false]) unreadable.push({ callerType, hasCallerId });
  }
  for (const callerContext of unreadable) {
    for (const toolInput of [{ subagent_type: "builder", prompt: GOOD_BUILDER }, { subagent_type: "explorer" }]) {
      assert.deepEqual(checkHandoff(toolInput, callerContext), { ok: true }, JSON.stringify(callerContext));
    }
  }

  const ordinary = [undefined, {}, { callerType: undefined, hasCallerId: false }, { callerType: "", hasCallerId: false }];
  for (const callerType of ["builder", "Explore", "plugin:reviewer", "Architect"]) {
    for (const hasCallerId of [true, false]) ordinary.push({ callerType, hasCallerId });
  }
  for (const callerContext of ordinary) {
    assert.deepEqual(checkHandoff({ subagent_type: "builder", prompt: GOOD_BUILDER }, callerContext), { ok: true });
    assert.deepEqual(checkHandoff({ subagent_type: "architect", prompt: "decide where the copy lives" }, callerContext), { ok: true });
    assert.deepEqual(checkHandoff({ subagent_type: "reviewer" }, callerContext), { ok: true });
    assert.deepEqual(checkHandoff({ subagent_type: "builder", prompt: withoutLine(GOOD_BUILDER, "Working directory") }, callerContext), {
      ok: false,
      reason: "builder handoff requires exactly one non-empty 'Working directory:' line, with its value on the same line: fill .agents/templates/builder-handoff.md instead of hand-writing the handoff",
    });
  }
});

function runHook(input) {
  return spawnSync(process.execPath, [resolve(ROOT, ".claude/hooks/check-builder-handoff.mjs")], {
    cwd: ROOT,
    encoding: "utf8",
    input,
  });
}

// A run-log receipt line exactly as scripts/run-log.mjs writes it for a failing command.
const receiptLine = (argv) => `- 2026-11-22T10:00:00.000Z | red | \`${JSON.stringify(argv)}\` | exit 1 | completed=2026-11-22T10:00:01.000Z | elapsedMs=12 | rerunReason=\`null\` | scope=root | head=abc1234 tree=clean diff=none`;

// A temporary repository on branch job/1 whose run log holds one receipt line.
function runLogRepo(t, receipt) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "handoff-check-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const args of [["init", "-q"], ["symbolic-ref", "HEAD", "refs/heads/job/1"]]) {
    const run = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
  }
  mkdirSync(join(root, ".claude", "worklog"), { recursive: true });
  writeFileSync(join(root, ".claude", "worklog", "job_1.md"), `${receipt}\n`);
  return root;
}

test("Claude handoff wire allows a protected explorer", { skip: withoutClaude }, () => {
  const run = runHook(JSON.stringify({ agent_type: "architect", agent_id: "synthetic-caller", tool_input: { subagent_type: "explorer" } }));
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "");
});

test("Claude handoff wire refuses a reviewer starting a non-Explorer despite a spoofed inner caller", { skip: withoutClaude }, () => {
  const run = runHook(JSON.stringify({
    agent_type: "reviewer-supplemental",
    agent_id: "synthetic-caller",
    tool_input: { agent_type: "coordinator", subagent_type: "oracle" },
  }));
  assert.equal(run.status, 2, run.stderr);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "Blocked: reviewer-supplemental may start only explorer helpers.\n");
});

test("Claude handoff wire allows an ordinary valid builder", { skip: withoutClaude }, () => {
  const run = runHook(JSON.stringify({ tool_input: { subagent_type: "builder", prompt: GOOD_BUILDER } }));
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "");
});

test("Claude handoff wire retains ordinary builder validation", { skip: withoutClaude }, () => {
  const run = runHook(JSON.stringify({ tool_input: { subagent_type: "builder", prompt: withoutLine(GOOD_BUILDER, "Working directory") } }));
  assert.equal(run.status, 2, run.stderr);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "Blocked: builder handoff requires exactly one non-empty 'Working directory:' line, with its value on the same line: fill .agents/templates/builder-handoff.md instead of hand-writing the handoff.\n");
});

test("Claude handoff wire admits a strict-tdd implementation with no recorded red", { skip: withoutClaude }, (t) => {
  const frozenFile = "scripts/lib/handoff-check.test.mjs";
  const frozenTitle = "Claude handoff wire admits a strict-tdd implementation with no recorded red";
  const red = receiptLine(["node", "--test", `--test-name-pattern=${frozenTitle}`, frozenFile]);
  const root = runLogRepo(t, receiptLine(["npm", "run", "lint"]));
  const prompt = [
    withLine(withLine(GOOD_BUILDER, "Construction mode", "Construction mode: strict-tdd"), "Working directory", `Working directory: ${root}`),
    "Stage: implementation",
    `Frozen test: ${frozenFile} :: ${frozenTitle}`,
    `Red receipt: ${red}`,
  ].join("\n");
  const run = runHook(JSON.stringify({ cwd: root, tool_input: { subagent_type: "builder", prompt } }));
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "");
});

test("Claude handoff wire refuses unreadable JSON", { skip: withoutClaude }, () => {
  const run = runHook("{not JSON");
  assert.equal(run.status, 2, run.stderr);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, `Blocked: ${UNREADABLE_PAYLOAD}.\n`);
});

test("Claude handoff wire admits an identified caller with unreadable type", { skip: withoutClaude }, () => {
  const run = runHook(JSON.stringify({ agent_id: "synthetic-caller", tool_input: { subagent_type: "explorer" } }));
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, "");
});
