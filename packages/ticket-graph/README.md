# @uppercut-labs/ticket-graph

Reads a folder of Markdown tickets as people write them, checks their dependencies, statuses and links, and says which ticket can start next. It changes nothing.

## Install

```sh
npm install --save-dev @uppercut-labs/ticket-graph
```

Node 22 or later. No dependencies. Without installing it: `npx @uppercut-labs/ticket-graph check`.

## Use

Three tickets: the first is done, the second waits for it, and the third says it is complete.

```console
$ ticket-graph check
tickets/PRJ-003-receipts.md: done-too-early: PRJ-003 is done, but it waits for PRJ-002, which is todo ("Not started")
tickets/PRJ-003-receipts.md: missing-dependency: PRJ-003 waits for PRJ-007, which has no ticket file
tickets/PRJ-003-receipts.md: broken-link: it links to ../evidence/PRJ-003.md, which does not exist
3 tickets (2 done, 1 todo): 3 found

$ ticket-graph ready
PRJ-002  Payment page
    needs a person: HA-1 - Create the payment account (at this ticket)

$ ticket-graph deps PRJ-003
PRJ-001  done  "done (2026-11-02)"
PRJ-002  todo  "Not started"
PRJ-007  no ticket file
PRJ-003 waits for 3; still open: PRJ-002, PRJ-007
```

| Command | What it does |
| --- | --- |
| `check [path...]` | Lists what is wrong |
| `ready [path...]` | Lists the tickets that can start now, with what a person has to do first |
| `list [path...]` | Lists every ticket with its state and what it still waits for |
| `deps <id> [path...]` | What one ticket waits for. `--all` follows it all the way down |

A path is a ticket folder, or a repository: then every folder named `tickets` in it is read, with its subfolders. The default is the folder you are in. A ticket may wait for one in another of those folders.

| Option | Meaning |
| --- | --- |
| `--evidence <file>` | The file that proves a ticket is done, such as `verification/{id}.md`, from the folder that holds the ticket folder. It has to hold `{id}`. A ticket with no status is done when it exists, and one that says it is done must have it |
| `--status <words=state>` | A status wording of your own, such as `"proof pending=review"` |
| `--allow-missing <id>` | An id that may be named without a ticket file. `PRJ-0*` allows all that start so |
| `--strict` | Also requires `PRJ-001-slug.md`, a first heading `# PRJ-001 - Title`, and the sections Goal, Scope, Acceptance criteria and Dependencies |
| `--json` | Prints JSON |

| Exit status | Meaning |
| --- | --- |
| 0 | Fine. For `ready`, `list` and `deps`: the answer was printed |
| 1 | `check` found something |
| 2 | Wrong use, a path that cannot be read, or a path with no ticket to read |

## The ticket format

There is no format to adopt. This is what it reads:

| Part | Forms |
| --- | --- |
| Id | From the file name: `PRJ-001-slug.md`, `SHOP-API-004.md`, `LAB-062-A.md`, `T01-slug.md`, `07.md`. The heading or an `id:` in front matter settles where it ends. `# APP-019–023` makes one file answer to five ids |
| Status | `Status: open` or `**Status:** open` under the heading, a `## Status` section, or `status:` in front matter. A ticket without one in a folder named `done` is done |
| Dependencies | `Depends on:`, `Blocked by:` or `Dependencies:`, a section with one of those names or `Prerequisites`, `depends_on:` in front matter, or a line that starts with `Depends on PRJ-001` |
| Blocks | `Blocks: PRJ-010` or a `## Blocks` section. PRJ-010 then waits for this ticket, so ten new tickets can hold back one release without ten edits to its file |
| Ranges and short lists | `PRJ-001 to PRJ-004`, `PRJ-001 through 004`, `PRJ-001–004`, `PRJ-001/004`, `PRJ-001, 004` |
| Parent | `Parent: PRJ-010`, for a group ticket |
| Human actions | The list in `## Human actions`. An entry that starts with `[x]` or `Done`, or ends in `: done` or `(done 2026-11-02)`, is left out |

Other Markdown files in the folder are counted and skipped.

A status is read from its first words, in any case:

| State | Words |
| --- | --- |
| `done` | done, complete, closed, resolved, passed, accepted, released, verified, and the like |
| `review` | implemented, built, in review: built, but not accepted yet |
| `active` | in progress, started, partial |
| `blocked` | blocked, waiting, on hold, deferred |
| `todo` | open, planned, pending, not started, backlog, draft, ready |
| `dropped` | canceled, superseded, withdrawn, duplicate |
| `group` | epic, grouping, decomposed: done when every ticket that names it as parent is |

## What check finds

| Rule | Meaning |
| --- | --- |
| `missing-dependency` | A ticket waits for an id that has no file |
| `circle` | Tickets that wait for each other. Each group of them is listed with one way round |
| `done-too-early` | A done ticket waits for one that is `todo`, `active` or `blocked` |
| `dropped-dependency` | An open ticket waits for a dropped one |
| `unknown-status` | The status starts with words it does not know |
| `broken-link` | A link to a file that does not exist, such as the proof |
| `missing-evidence` | With `--evidence`: a done ticket without its file |
| `duplicate-id`, `wrong-id` | Two files with one id, or a heading with another id than the file name |
| `conflict-marker` | A merge conflict was left in the file |
| `format` | With `--strict` only |

## Rules it keeps

- It never guesses a state. A status it cannot place is reported, and that ticket is not offered as ready.
- Only a statement counts as a dependency: the first sentence, each list item, a bare list of ids, or a sentence that says one is needed. `None. It uses a stand-in until PRJ-003 exists.` is no dependency. Ids that are only talked about are shown by `ready` and `deps`, and so are ids that are like no ticket it read, such as `ADR-030` or a ticket of another repository. `check` cannot tell those two apart and says nothing about them.
- When two files have one id, a ticket that names it waits for both.
- A ticket that waits for a missing id is not ready, unless `--allow-missing` names it.
- An id that has no file but has parts, such as PRJ-001-A and PRJ-001-B, stands for all of its parts.
- No ticket found is an error, never a pass.

## In code

```ts
import { checkTickets, createGraph, readTicketFolders, readyTickets } from '@uppercut-labs/ticket-graph';

const graph = createGraph(await readTicketFolders(['tickets'], { evidence: 'verification/{id}.md' }));
readyTickets(graph).map((ticket) => ticket.id);
await checkTickets(graph, { allowMissing: ['PRJ-049'] }); // [{ rule, file, message }]
```

`dependenciesOf`, `allDependenciesOf`, `findCycles` and `stateOf` answer the same questions one at a time.

## Limits

- It reads `.md` files. A queue kept in JSON or in a README table is not read.
- Dependencies written as capability names, or as "the login work", are not ids and are not seen.
- It checks that a proof exists, not that it proves anything. Only Markdown links are followed, not paths in code marks.
- Hidden folders, `node_modules`, `templates`, `vendor`, `dist` and `build` are skipped, and so are links to files and folders. HTML comments are not read.

## Tests

```sh
npm install && npm test
```

The tests make folders of tickets and run the built command in them. They run on Linux, macOS and Windows.

## License

MIT
