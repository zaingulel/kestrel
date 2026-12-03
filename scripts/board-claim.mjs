#!/usr/bin/env node
// board-claim.mjs — claim a picked card on the GitHub Projects tracker, or only check that it is still free.
//
//   node scripts/board-claim.mjs <issue#> --intake <file> --runtime "<Claude Code|Codex|Claude Code cloud>"
//   node scripts/board-claim.mjs <issue#> --intake <file> --check
//   node scripts/board-claim.mjs <issue#> --project <name> --intake <file> <--runtime "<name>"|--check>
//   node scripts/board-claim.mjs --help
//
// --project <name>, run from a home, reads and claims the card on the board and repository of the project the
// home's `.agents/home-projects.json` lists under <name>.
//
// The logic and its exit codes live in lib/board-claim.mjs.

import { main } from './lib/board-claim.mjs';

process.exitCode = main();
