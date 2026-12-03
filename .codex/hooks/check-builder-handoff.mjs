import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { containedEntry, readContainedEntry } from "../../scripts/lib/checkout-context.mjs";
import { HANDOFF_DIRS, codexHandoffHook } from "../../scripts/lib/codex-hook-adapters.mjs";

const RECORD = "record-bound-handoff";
const HOOK = fileURLToPath(import.meta.url);
// The archive keeps an assignment of at most this many bytes. The guard holds the number itself, so that it loads no
// archive module, and the hook test fails where the two numbers differ.
const KEPT_BYTES = 65_536;
const digest = (text) => createHash("sha256").update(text).digest("hex");

// The handoff bound to a starting builder is its assignment in plain text, so the child dispatch archive keeps it
// under the root session and a send identifier naming the builder. A separate process stores it. The guard starts it
// in the worktree that holds the handoff and tells it only the session, the builder and a digest of the text handed
// over; the process reads the bound file from that worktree with the reader the guard used, which refuses a link it
// finds on the path, and stores it only while it still carries that text. The guard gives the process no input, output
// or Node option of its own and does not wait for it, so nothing the archive does delays or changes its answer. The
// process has nowhere to report: a handoff the archive cannot keep leaves no record.
function startRecorder({ worktree, session, builder, text }) {
  try {
    const recorder = spawn(process.execPath, [HOOK, RECORD, session, builder, digest(text)], {
      cwd: worktree, detached: true, stdio: "ignore", windowsHide: true,
    });
    recorder.on("error", () => {});
    recorder.unref();
  } catch {
    // A recorder that cannot start leaves the guard's answer as it stands.
  }
}

if (process.argv[2] === RECORD) {
  const [session, builder, handedOver] = process.argv.slice(3);
  const text = readContainedEntry(containedEntry(".", [...HANDOFF_DIRS, session, builder + ".md"]));
  if (digest(text) === handedOver) {
    const archive = await import("../../scripts/lib/child-dispatch-archive.mjs");
    archive.captureChildDispatch(".", {
      runtime: "codex", session, sendId: "handoff-" + builder, operation: "start", target: null, body: text,
    });
  }
} else {
  let raw = "";
  process.stdin.on("data", (d) => (raw += d));
  process.stdin.on("end", async () => {
    const { status, stdout, stderr, bound } = await codexHandoffHook(raw);
    process.stdout.write(stdout);
    process.stderr.write(stderr);
    process.exitCode = status;
    // A text has at least as many bytes as its length, so one longer than the archive keeps is never stored.
    if (bound && bound.text.length <= KEPT_BYTES) startRecorder(bound);
  });
}
