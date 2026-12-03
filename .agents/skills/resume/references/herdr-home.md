# A project the home coordinates

This file is part of the `resume` skill. The [Herdr coordinator](herdr-lead.md#coordinator) of a home reads it whole when
its `home-projects.json` marks a project `"coordinated": true`; its bold section names are sections of
[herdr-lead.md](herdr-lead.md).

One coordinator per machine, run from the home, starts, lists, forwards for and follows every project that the
home's `home-projects.json` marks `"coordinated": true`; a project runs no coordinator of its own, and no
coordinator relays to another. The home reads a project's board as data, from its entry, and never runs a board
script of the project's. Every command below runs from the home root and names the entry's `name` after `--project`,
which stands straight after the subcommand on `coordinator.mjs`. A name that no entry carries, an entry not marked
coordinated and a clone whose origin is not the entry's `repository` are each refused, naming the cause, before any
Herdr call.

Mark one project at a time, and only after these hold: the entry has the list format that
[shared-files](../../shared-files/SKILL.md) gives; the clone's origin is the entry's `repository`; Claude Code is
installed; the project's settings hold `"herdr": true`, so its jobs deliver as coordinated jobs; the board's Status
columns and routing field and options are the home's, since the home reads it with its own configuration and a
board that differs makes every read fail; and the clone's folder name gives a key no other coordinated entry has,
the key being that name lowercased, with each character other than a letter, digit, `_` or `-` as `-`, cut to 16
characters. A project with no Herdr space gets one with
`herdr-app do space.new --name <folder name> --folder <clone path>`, and its job tabs open there; the Coordinator tab
stays in the home's space.

| Route | Runs from | Code | Identity |
|---|---|---|---|
| `cards`, `unfinished`, `start`, `forward` | home root | `node scripts/coordinator.mjs <subcommand> --project <name> ...` | the entry's board and repository |
| Overlap read before each start | home root | `node scripts/board.mjs --all --project <name>` | the entry's board |
| Ready ordering and the stale-claim move | home root | `node scripts/board-move.mjs --project <name> [--top] <N> <column>` | the entry's board |
| Stale-claim reads and assignee removal | home root | `gh issue view <N> --repo <repository>` and `gh issue edit <N> --repo <repository>`, with the board read of [claim-reads.md](claim-reads.md) taking the entry's board owner and repository | the entry's repository |
| Root update | home root | `node scripts/coordinator.mjs follow-main --project <name> <local> <origin>` | the entry's clone |
| Cleanup of a merged job | the project's root, after its root update | the project's own `scripts/closeout-cleanup.mjs` | the project's clone |
| Marker release | home root | `gh issue edit <N> --repo <repository> --remove-label show-me-first`, read back with `gh issue view <N> --repo <repository> --json labels,state`, then `answer-menu` | the project the owner named |

`board.mjs --project` serves the listing modes, `--closeout`, `--intake` and `--waits`;
`board-move.mjs --project` moves one card with `<N> <Status>` or `--top` and refuses `--lane`. Both refuse a home whose
own tracker is not GitHub. Only the coordinator refuses an entry not marked coordinated: the board scripts serve any
listed project, as [home-job.md](home-job.md) item 4a says.

- **Which project.** A command, card number or answer belongs to the project its words name. Where the owner's words
  fit more than one waiting job, the home's own and any enrolled project's alike, such as `release #5` with a card 5
  waiting in the home and in a project, the coordinator changes no label, sends no answer, asks the owner one question
  naming each candidate and leaves the command pending; it resolves the exact live job before any write.
- **Reads of every project.** At its startup, on each wake and before it ends its turn to sleep, the home runs
  `unfinished --project <name>` and `cards --project <name>` for each coordinated entry of `home-projects.json`, beside
  its own `unfinished` and `cards`, and starts a startable card of any project, so a home with no Ready card of its own
  still starts a project's.
- **Releasing a marked job** takes the owner's own message as **Releasing a marked job** says, with the project it
  names: on "release `<project>` #5" it removes `show-me-first` from that project's card #5 only and answers that
  project's job only, once the read-back shows the card open without the label. Where the edit or the read fails or
  the label remains, it answers nothing and tells him which step failed, what printed and that it has not answered.
- **A merge notice.** `Card <N> merged.` belongs to the project of the sender's `fabraik.space`. The root update and
  the cleanup of [A merged job](herdr-lead.md#a-merged-job) run for that project alone, and the home's own root check
  runs at the same wake, as **Root update** says.
- **A stale claim** on an enrolled project's card reads and writes only `<repository>`, through the routes above and
  with every verified-target and read-back check of [herdr-stale-claim.md](herdr-stale-claim.md); the home's own issue
  of the same number is never read or edited.
- **Root update.** When a project's `main` has advanced, the home runs `follow-main --project <name>`; the home's
  verified root is the verifier, and a project's own copy of the scripts never runs it. The home's own root check,
  `follow-main` with no `--project`, also reads the jobs of every coordinated project: a live job of any of them holds
  it with exit 7, naming the project and its terminal, a retained one holds it as the drain in
  [Update local main](../../closeout/references/update-local-main.md) says, and a list it cannot read leaves the root
  untouched with exit 1. The home's root catches up at the first root check that finds none of them.
- **Wake gap.** A Ready move made from a project's own copy sends no wake to the home, which sees the card at its next
  wake.
- **A project's own Coordinator.** `start` refuses while the project's own space runs a Coordinator tab, and prints
  that space. Report it to the owner, who closes it; the home never closes it.
- **A Codex job.** `start` refuses a Codex job for an enrolled project, whether a fresh choice or a retained stopped
  job, before any label, send or run, since the job could not bind to the home's coordinator. Start it as a Claude
  Code job.
- **Tabs and the forwarder.** The job tabs, their reuse and the forwarder's `job notes` tab are the project's own
  space's. The forwarder is named `<parent>-notes-<key>` and runs the home's `forward-watch`.
- **A loss watch for each project.** Beside its own, the coordinator keeps one loss watch for each enrolled project
  that has jobs, named `<address>-lost-<key>` and bound to that project's `fabraik.space` label, read, started and
  removed as **A loss watch** says of its own:
  `hc run --bg --name <address>-lost-<key> -- sh -c 'hc events --label fabraik.role=job --label "fabraik.space=$1" --json | { read -r _ && echo watch-ready && grep -q -F -e "\"type\":\"lost\"" -e "\"missed\""; }' sh <project space>`
