#!/usr/bin/env node
// Antigravity PreToolUse(run_command) guard: applies the shared Git refusals and the cleanup trust check to the
// command Antigravity is about to run, and only ever refuses. A refusal prints {"decision":"deny","reason":...};
// every other call prints nothing and exits 0, so Antigravity's own review stays in charge and nothing is approved.
// Antigravity runs this in the plugin folder, so every session fact comes from the payload, never the process
// directory: the command's directory is its Cwd argument where given, else the payload cwd. A payload it cannot read whole is refused, so a changed payload shape cannot pass commands unguarded.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { blockReason, cleanupPermission } from "./lib/unsafe-git.mjs";
import { checkoutContext, cleanupTrust } from "./lib/checkout-context.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** @returns {never} */
function deny(reason) {
  console.log(JSON.stringify({ decision: "deny", reason }));
  process.exit(0);
}

// Names the first part of the payload this guard needs and cannot read, or "" when it reads whole.
function missingPart(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "the hook payload is not a JSON object";
  if (payload.toolCall?.name !== "run_command") return "the hook payload names no run_command tool call";
  if (typeof payload.toolCall.args?.CommandLine !== "string") return "the hook payload holds no string CommandLine";
  if (typeof payload.cwd !== "string" || payload.cwd.length === 0) return "the hook payload holds no string cwd";
  const args = payload.toolCall.args;
  if (Object.hasOwn(args, "Cwd") && (typeof args.Cwd !== "string" || args.Cwd.length === 0)) {
    return "the hook payload holds a Cwd that is not a non-empty string";
  }
  return "";
}

let raw = "";
process.stdin.on("data", (d) => (raw += d));
process.stdin.on("end", () => {
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    deny("Blocked: the hook payload is unparseable, so the Fabraik git guard cannot read this call.");
  }
  const missing = missingPart(payload);
  if (missing) deny(`Blocked: ${missing}, so the Fabraik git guard cannot read this call.`);
  const cmd = payload.toolCall.args.CommandLine;
  const cwd = resolve(payload.cwd, payload.toolCall.args.Cwd ?? ".");
  const { checkout, unresolved } = checkoutContext(cwd);
  if (unresolved) {
    console.error(`antigravity-guard: ${unresolved.slice(0, 400)}; the integration-checkout rule is NOT applied to this call.`);
  }
  const reason = blockReason(cmd, checkout);
  if (reason) deny(reason);
  if (cleanupPermission(cmd, false) === "deny") {
    const { trusted, cause } = cleanupTrust(ROOT, cwd, cwd);
    if (cleanupPermission(cmd, trusted) === "deny") {
      deny(`Blocked: cleanup requires the current trusted root ${ROOT}: ${cause}. Run a current verified helper from that root, or, if the root is not current, invoke the current verified helper by absolute path under ordinary runtime review.`);
    }
  }
  process.exit(0);
});
