#!/usr/bin/env node

async function main(args) {
  const [command] = args;
  if (args.length !== 1 || !['select', 'status', 'delete'].includes(command)) {
    console.error('Expected exactly one of select, status, or delete.');
    return 2;
  }
  let report = 'failed';
  try {
    const { selectProject, statusProject, deleteProject } = await import('./lib/child-dispatch-archive.mjs');
    const cwd = process.cwd();
    const result = command === 'select' ? selectProject(cwd)
      : command === 'status' ? statusProject(cwd) : deleteProject(cwd);
    switch (result.state) {
      case 'selected':
        if ('retained' in result) {
          console.log('selected retained=%d pending=%d', result.retained, result.pending);
          return result.pending > 0 ? 3 : 0;
        }
        console.log('selected');
        return 0;
      case 'deleted':
        console.log('deleted');
        return 0;
      case 'incomplete':
        console.log('incomplete');
        return 3;
      case 'unselected':
        console.log('unselected');
        return 4;
      default:
        if (result.reason === 'storage-full') report = 'failed (storage full)';
        break;
    }
  } catch {
    // Reports at this boundary must stay free of local paths and recorder input.
  }
  console.error(report);
  return 1;
}

process.exitCode = await main(process.argv.slice(2));
