#!/usr/bin/env node
// PreToolUse(Agent) guard: refuses an unreadable envelope and forwards the runtime's caller type separately from the
// child request. Shared handoff logic and tests live in scripts/lib/handoff-check.mjs; exit 2 blocks the request.
import { checkHandoff } from "../../scripts/lib/handoff-check.mjs";

// Why the request in the raw envelope is refused, or null.
/** @type {(raw: string) => string | null} */
function refusal(raw) {
  let envelope;
  try { envelope = JSON.parse(raw); } catch { envelope = null; }
  if (envelope === null || typeof envelope !== "object" || Array.isArray(envelope)) {
    return "agent handoff payload is unreadable";
  }
  const res = checkHandoff(envelope.tool_input, { callerType: envelope.agent_type });
  return res.ok ? null : /** @type {string} */ (res.reason);
}

let raw = "";
process.stdin.on("data", (d) => (raw += d));
process.stdin.on("end", () => {
  const reason = refusal(raw);
  if (reason === null) return;
  // The exit code is set, never forced with process.exit, which drops whatever of a long reason a full pipe has not
  // yet taken.
  console.error(`Blocked: ${reason}.`);
  process.exitCode = 2;
});
