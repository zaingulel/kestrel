#!/usr/bin/env node
// Codex child dispatch recorder, registered for PostToolUse on the three native tools that hand a child an
// assignment. It observes a send Codex already accepted: it never answers on stdout and always exits 0.
const OPERATIONS = new Map([
  ['collaborationspawn_agent', 'start'], ['collaborationfollowup_task', 'follow'], ['collaborationsend_message', 'follow'],
]);
// Codex itself mints this identifier for a call nested in Code Mode, the one route whose message is plain text.
// A direct call carries the model's own identifier and an encrypted message.
const CODE_MODE_CALL = /^exec-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
// That encrypted message is one Fernet token of at least this length, a gap whatever identifier carries it.
const ENCRYPTED = /^gAAAAA[A-Za-z0-9_-]{92,}={0,2}$/u;

// A successful launch answers with JSON text naming the canonical path of the child it created.
function launchedChild(name, response) {
  if (typeof name !== 'string' || typeof response !== 'string') throw new Error();
  const child = JSON.parse(response)?.task_name;
  if (typeof child !== 'string' || !child.endsWith('/' + name)) throw new Error();
  return child;
}

async function main() {
  // Keep a missing or unusable archive module inside the recorder's fail-open boundary.
  const archive = await import('../../scripts/lib/child-dispatch-archive.mjs');
  const input = await archive.readDispatchEvent();
  const operation = input?.hook_event_name === 'PostToolUse' ? OPERATIONS.get(input.tool_name) : undefined;
  if (!operation) return;

  const { cwd, session, sendId } = archive.dispatchSender(input);
  const message = input.tool_input?.message;
  const occurrence = {
    runtime: 'codex', session, sendId, operation,
    body: CODE_MODE_CALL.test(sendId) && !ENCRYPTED.test(message) ? message : undefined,
  };
  let result;
  if (operation === 'start') {
    const child = launchedChild(input.tool_input?.task_name, input.tool_response);
    result = archive.captureLinkedStart(cwd, { ...occurrence, target: null }, child);
  } else {
    // An accepted send answers with empty text.
    if (input.tool_response !== '') throw new Error();
    result = archive.captureLinkedFollow(cwd, { ...occurrence, target: input.tool_input?.target });
  }
  const notice = archive.captureNotice(result);
  if (notice) console.error(notice);
}

try {
  await main();
} catch {
  console.error('Child dispatch archive gap (unavailable).');
}
