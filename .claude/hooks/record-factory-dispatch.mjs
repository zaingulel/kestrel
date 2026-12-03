#!/usr/bin/env node
// Claude Code shows a hook's systemMessage to the user and discards the error output of a hook that exits 0.
const report = (notice) => console.log(JSON.stringify({ systemMessage: notice }));

async function main() {
  // Keep a missing or unusable archive module inside the recorder's fail-open boundary.
  const archive = await import('../../scripts/lib/child-dispatch-archive.mjs');
  const input = await archive.readDispatchEvent();
  const event = input?.hook_event_name;
  const tool = input?.tool_name;
  if (!((event === 'PreToolUse' && (tool === 'Agent' || tool === 'SendMessage'))
    || (event === 'PostToolUse' && tool === 'Agent'))) return;

  const { cwd, session, sendId } = archive.dispatchSender(input);
  let result;
  if (event === 'PostToolUse') {
    result = archive.rememberChild(cwd, 'claude', session, input.tool_response?.agentId);
  } else if (tool === 'Agent') {
    result = archive.captureChildDispatch(cwd, {
      runtime: 'claude', session, sendId, operation: 'start', target: null, body: input.tool_input?.prompt,
    });
  } else {
    result = archive.captureLinkedFollow(cwd, {
      runtime: 'claude', session, sendId, operation: 'follow', target: input.tool_input?.to, body: input.tool_input?.message,
    });
  }
  const notice = archive.captureNotice(result);
  if (notice) report(notice);
}

try {
  await main();
} catch {
  report('Child dispatch archive gap (unavailable).');
}
