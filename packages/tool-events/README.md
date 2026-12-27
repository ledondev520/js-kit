# @uppercut-labs/tool-events

One rule for the progress lines a command-line tool prints for the app that runs it. The package has a reader, a writer, a runner for Node and Electron, and a command that runs any program, in any language, and says whether it keeps the rule.

An app that drives a renderer, a recorder or a background agent needs to know that it started, how far it is, and how it ended. Written by hand per app, the two sides drift: one reader stops at a blank line that another skips, and most never notice a tool that says `result` and exits with 1. Here the rule is written down once, with a JSON schema and shared cases that every reader and writer has to pass.

The Python package `uppercut-tool-events` has a reader and a writer that pass the same cases.

## Install

```sh
npm install @uppercut-labs/tool-events
```

Node 22 or later. Its only dependency is [`@uppercut-labs/electron-child-process-runner`](https://www.npmjs.com/package/@uppercut-labs/electron-child-process-runner), which starts and stops the process.

## Check a tool

```sh
npx tool-events check --schema sample-events -- ./sample_tool ok
```

```text
tool-events: ok, 4 events, ended as result, exit code 0
```

And one that does not keep the rule:

```text
line 2: not-json: a line that is not JSON: Segmentation fault
run: timeout: still running after 4 s
tool-events: 2 problems, 1 event, ended as fault
```

| Command | What it does |
| --- | --- |
| `check -- PROGRAM [ARGUMENT...]` | Runs the program with its stdin open, and judges every line, the ending and the exit code |
| `check --cancel-after 1 -- PROGRAM ...` | The same, and cancels after a second. The job must end as `cancelled` within `--within` seconds, 2 by default. `--cancel-by line` sends `cancel` instead of closing stdin |
| `check-file FILE` | Judges a recording, `-` for stdin. `--exit-code N` says how the tool exited |
| `capabilities -- PROGRAM --capabilities` | Judges the one-document answer, its UTF-8 and its exit code |

`--schema NAME` and `--contract NAME` say what the tool must name, `--timeout SECONDS` how long it may run (60), `--format api-version` that it prints the older lines, and `--json` gives the answer as JSON. An option the command has no use for is wrong usage, and so is `--cancel-by` or `--within` without `--cancel-after`: it would look as if the cancel had been tried. After 1,000 problems in single lines the rest are only counted.

Exit codes: 0 it keeps the rule, 1 it does not, 2 wrong usage or a program or file that cannot be opened. A program that prints nothing fails, and so does a cancel that came after the job was over. Ctrl+C ends the program too.

## Read a tool from an app

```ts
import { runTool } from "@uppercut-labs/tool-events/node";

const end = await runTool({
  command: "/opt/app/bin/wave-tool",
  args: ["--events", "1", "--stdin-control", "-o", output, "--", input],
  schema: "wave-events",
  signal: controller.signal, // aborting closes the tool's stdin, then kills it and its children after 3 s
  onEvent: (event) => show(event),
  onStall: (isStalled) => showStalled(isStalled),
});
switch (end.kind) {
  case "result":    // end.event holds the tool's own fields
  case "cancelled": // end.reason, when the tool said
  case "error":     // end.code, end.message, end.details, from the tool
  case "fault":     // end.code is TOOL_NOT_FOUND, TOOL_STALLED, TOOL_PROTOCOL, TOOL_INCOMPATIBLE or TOOL_CRASHED
}
```

| Option of `runTool` | Default | |
| --- | --- | --- |
| `schema`, `contract` | `schema` is required | What `hello` must say. `schema: null` takes any |
| `refuse(event)` | none | Your own check of an event. Return what is wrong with it. A check that throws refuses the event too |
| `onStart(send)` | none | `send("go")` writes a line to the tool's stdin, and is `false` once that is closed |
| `graceMs`, `helloMs`, `stallMs` | 3000, 5000, 30000 | How long a cancel, the first event and silence may take. Silence is reported and never kills the tool. A tool that is still there `graceMs` after its last event is stopped like a cancelled one, and keeps its ending |
| `maxTotalBytes` | 64 MiB | All of stdout together |

`runTool` never rejects and always gives one ending. `askCapabilities` asks the short question first. Without Node, `createEventReader(options)` has `feed(line)` and `end()`.

## Write from a tool

```ts
import { createEventWriter } from "@uppercut-labs/tool-events";
import { writeStdout } from "@uppercut-labs/tool-events/node";

const events = createEventWriter({ schema: "sample-events", tool: "sample", toolVersion: "1.0.0", write: writeStdout });
events.stage("working");
events.progress(0.5);
events.result({ bytes: 21 });
process.exit(0);
```

The writer prints `hello` when it is made, numbers the events, keeps `t_ms` from going back, writes a number that is not finite as `null`, and refuses a call that would break the rule. Two things it leaves to `check`: a fraction that goes back, and values nested more than 64 deep. When the app has gone, every call returns `false`: stop then, as if stdin had closed.

## The rule

1. **Two calls.** `--capabilities` prints one JSON object and exits 0, even when a helper program is missing. `--events 1 --stdin-control ...` runs one job and prints its events. The 1 is the major of this rule.
2. **Lines.** stdout holds events and nothing else: UTF-8, one JSON object per line, `\n` after each, no blank lines, no line over 1 MiB, no number past what a double holds, and nothing nested more than 64 deep.
3. **Every event** has `type`, `seq` (from 0, by one) and `t_ms` (whole milliseconds since the start, from a clock that never goes back).
4. **`hello` is first**, before the arguments are checked: `schema`, `schema_version` (`1.x`), `tool`, `tool_version`, and `contract` and `pid` if the tool wants.
5. **One ending is last**: `result`, `error` or `cancelled`. Nothing follows it.
6. **The named types.** `stage` has a `stage`. `progress` may have a `fraction` from 0 to 1 that never goes back, `null` while the total is not known. `warning` and `error` have a `code` in capitals, a `message` for a developer, and a `details` object. `cancelled` has a `reason`: `stdin_closed`, `command` or `signal`.
7. **Exit codes.** 0 after `result`, 1 to 125 after `error` (1 unless there is a reason), 130 after `cancelled`, or 129 or 143 for SIGHUP or SIGTERM.
8. **Cancelling.** The end of stdin, or a line that is `cancel`, stops the job within 2 seconds and leaves nothing half made.
9. **Growing.** Fields and event types of the tool's own are welcome, and so are new ones within a major. A reader ignores what it does not know. The list of codes only grows.
10. **Paths** the caller gave are never repeated; inputs go by their position.

A reader forgives more than a tool may do. It skips blank lines, reads `\r\n`, takes an error without a message, reads `null` for a message, details, a reason or a contract as if it was left out, and does not mind a `t_ms` or a `fraction` that goes back. The first ending stands, whatever is printed after it and whatever the exit code. `check` reports all of these.

## The older lines

Some tools print lines with `"api_version":"1"`, no `hello` and no `seq`, `percent` from 0 to 100, the error in an `error` object with a small-letter code, and a cancel as the error `cancelled`. They keep working: read them with `format: "api-version"` and they come out as the events above, with `fraction` added, `code` and `message` on the event itself, and `cancelled` as an ending of its own.

## The cases

`cases/streams.json` has what a tool printed and what a reader must make of it, `cases/writer.json` what a writer is told and the lines it must give, `cases/capabilities.json` the short answers. `schema/` has the JSON schemas for one line and for the capabilities answer. The package exports them all, for a reader or writer in another language. A schema sees one line at a time, so order, numbering and exit codes are in the cases and not in the schema.

## Limits

- On Windows, a `check` that another program kills leaves the program it was running behind.
- Half a surrogate pair written as `\ud800`, as an odd file name can be, is read as U+FFFD, and `check` does not mention it.
- A field that is there twice counts by its last value. When the first one breaks rule 2, this reader does not see it, and one in another language may refuse the line.

## Tests

```sh
npm install && npm test
```

The tests run the reader and the writer against the cases, and `runTool` and `check` against real processes. They run on Linux, macOS and Windows.

## License

MIT
