#!/usr/bin/env node
// tool-events: runs any program and says whether what it prints keeps the rule. The README has the options.
import { isUtf8 } from "node:buffer";
import { type ChildProcess, spawn as spawnChild } from "node:child_process";
import { readFileSync } from "node:fs";
import { constants } from "node:os";
import { buffer as readAll } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { type Outcome, type RunningProcess, startProcess } from "@uppercut-labs/electron-child-process-runner";
import { type CapabilitiesAnswer, type CapabilitiesFault, readCapabilities } from "./capabilities.js";
import { type Judgement, judgeStream, type Problem } from "./judge.js";
import type { ReaderOptions, StreamEnd, StreamFormat } from "./reader.js";

const HELP: string = `tool-events check [options] -- PROGRAM [ARGUMENT...]
    Runs PROGRAM and judges every line on its stdout, how it ended and its exit code.
tool-events check-file [options] FILE
    Judges a recording. FILE may be - for stdin.
tool-events capabilities [options] -- PROGRAM [ARGUMENT...]
    Judges a one-document answer; pass the --capabilities argument yourself.

  --schema NAME           The schema the tool must name. Without it any name will do
  --contract NAME         The contract the tool must name too
  --format FORMAT         hello (the rule, and the default) or api-version (the older lines)
  --timeout SECONDS       check, capabilities: how long the program may run. Default 60
  --cancel-after SECONDS  check: cancel the job then; it must end as cancelled
  --cancel-by HOW         eof closes stdin (the default), line sends the line "cancel"
  --within SECONDS        check: how long a cancel may take. Default 2
  --exit-code NUMBER      check-file: how the recorded tool exited
  --json                  The answer as one JSON object
  --help                  This text

Exit codes: 0 it keeps the rule, 1 it does not, 2 wrong usage or the program or file could not be opened.
`;

/** What each action has a use for. An option it would drop is a mistake that must not end in "ok". */
const OPTIONS_OF: Readonly<Record<string, readonly string[]>> = {
  check: ["schema", "contract", "format", "timeout", "cancel-after", "cancel-by", "within", "json"],
  "check-file": ["schema", "contract", "format", "exit-code", "json"],
  capabilities: ["schema", "contract", "timeout", "json"],
};
const STOP_SIGNALS: readonly NodeJS.Signals[] = ["SIGHUP", "SIGINT", "SIGTERM"];
const MAX_OUTPUT_BYTES: number = 64 * 1024 * 1024;

type Report = {
  readonly end: string;
  readonly events: number;
  readonly exitCode: number | null;
  readonly problems: readonly ReportedProblem[];
};

/** A judge's problem, or one only a live run can have, such as `cancel-ignored`. */
type ReportedProblem = Omit<Problem, "rule"> & {
  readonly rule: string;
};

type CancelPlan = {
  readonly afterMs: number;
  readonly by: "eof" | "line";
  readonly withinMs: number;
};

type LiveRun = {
  readonly output: Buffer;
  readonly outcome: Outcome;
  readonly problems: readonly ReportedProblem[];
};

type Flags = {
  readonly schema?: string | undefined;
  readonly contract?: string | undefined;
  readonly format?: string | undefined;
  readonly timeout?: string | undefined;
  readonly "cancel-after"?: string | undefined;
  readonly "cancel-by"?: string | undefined;
  readonly within?: string | undefined;
  readonly "exit-code"?: string | undefined;
  readonly json?: boolean | undefined;
  readonly help?: boolean | undefined;
};

type CommandLine = {
  readonly values: Flags;
  readonly positionals: readonly string[];
};

class UsageError extends Error {}

async function main(args: readonly string[]): Promise<number> {
  const { values, positionals }: CommandLine = parse(args);
  if (values.help === true) {
    process.stdout.write(HELP);
    return 0;
  }
  const [action, ...rest]: readonly string[] = positionals;
  refuseUnused(action, values);
  const reading: ReaderOptions = {
    schema: values.schema ?? null,
    format: formatOf(values.format),
    ...(values.contract === undefined ? {} : { contract: values.contract }),
  };
  switch (action) {
    case "check": {
      const plan: CancelPlan | undefined =
        values["cancel-after"] === undefined
          ? undefined
          : {
              afterMs: milliseconds(values["cancel-after"], "--cancel-after"),
              by: cancelBy(values["cancel-by"]),
              withinMs: milliseconds(values.within ?? "2", "--within"),
            };
      const timeoutMs: number = milliseconds(values.timeout ?? "60", "--timeout");
      const run: LiveRun = await runLive(rest, timeoutMs, plan);
      const judged: Judgement = judgeStream(run.output, { ...reading, exitCode: run.outcome.exitCode });
      const cancel: readonly ReportedProblem[] = plan === undefined ? [] : cancelProblems(judged.end, run.outcome);
      // A program that was killed has no exit code of its own, so one report of it is enough.
      const judgedProblems: readonly Problem[] = run.outcome.escalated
        ? judged.problems.filter((problem: Problem): boolean => !["exit-code", "no-end"].includes(problem.rule))
        : judged.problems;
      const problems: readonly ReportedProblem[] = [...judgedProblems, ...run.problems, ...cancel];
      return answer({ ...summary(judged), exitCode: run.outcome.exitCode, problems }, values.json === true);
    }
    case "check-file": {
      const [file, ...extra]: readonly string[] = rest;
      if (file === undefined || extra.length > 0) throw new UsageError("check-file takes one file");
      const recording: Buffer = file === "-" ? await readAll(process.stdin) : readFileSync(file);
      const exitCode: number | undefined =
        values["exit-code"] === undefined ? undefined : wholeNumber(values["exit-code"], "--exit-code");
      const judged: Judgement = judgeStream(recording, {
        ...reading,
        ...(exitCode === undefined ? {} : { exitCode }),
      });
      return answer(
        { ...summary(judged), exitCode: exitCode ?? null, problems: judged.problems },
        values.json === true,
      );
    }
    case "capabilities": {
      const run: LiveRun = await runLive(rest, milliseconds(values.timeout ?? "60", "--timeout"), undefined);
      const { exitCode }: Outcome = run.outcome;
      const problems: readonly ReportedProblem[] =
        run.problems.length > 0 ? run.problems : capabilitiesProblems(run.output, exitCode, reading);
      const end: string = problems.length === 0 ? "capabilities" : "fault";
      return answer({ end, events: 0, exitCode, problems }, values.json === true);
    }
    default:
      throw new UsageError(action === undefined ? "say what to do" : `no action called ${action}`);
  }
}

function parse(args: readonly string[]): CommandLine {
  return parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      schema: { type: "string" },
      contract: { type: "string" },
      format: { type: "string" },
      timeout: { type: "string" },
      "cancel-after": { type: "string" },
      "cancel-by": { type: "string" },
      within: { type: "string" },
      "exit-code": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
}

function refuseUnused(action: string | undefined, values: Flags): void {
  const used: readonly string[] | undefined = OPTIONS_OF[action ?? ""];
  const given: readonly string[] = Object.keys(values);
  const unused: string | undefined = given.find((name: string): boolean => used?.includes(name) === false);
  if (unused !== undefined) throw new UsageError(`--${unused} means nothing to ${action}`);
  const cancelling: string | undefined = given.find((name: string): boolean => ["cancel-by", "within"].includes(name));
  if (cancelling !== undefined && values["cancel-after"] === undefined) {
    throw new UsageError(`--${cancelling} cancels nothing without --cancel-after`);
  }
}

async function runLive(
  commandLine: readonly string[],
  timeoutMs: number,
  plan: CancelPlan | undefined,
): Promise<LiveRun> {
  const [command, ...args]: readonly string[] = commandLine;
  if (command === undefined) throw new UsageError("name the program to run after --");
  let chunks: Buffer[] = [];
  let bytes: number = 0;
  let problems: ReportedProblem[] = [];
  let tool: ChildProcess | undefined;
  const running: RunningProcess = startProcess({
    command,
    args,
    onStdout: (chunk: Buffer): void => {
      bytes += chunk.length;
      if (bytes <= MAX_OUTPUT_BYTES) chunks.push(chunk);
      else if (problems.length === 0) stopFor("too-much-output", "over 64 MiB of output");
    },
    onStderr: (chunk: Buffer): void => void process.stderr.write(chunk),
    spawn: (name: string, list: readonly string[], options: Parameters<typeof spawnChild>[2]): ChildProcess => {
      let child: ChildProcess = spawnChild(name, list, options);
      tool ??= child;
      return child;
    },
  });
  function stopFor(rule: string, message: string): void {
    problems.push({ rule, line: 0, message });
    running.kill();
  }
  for (const signal of STOP_SIGNALS) {
    process.once(signal, (): void => {
      // The program leads a process group of its own, so Ctrl+C does not reach it.
      running.kill();
      process.exit(128 + constants.signals[signal]);
    });
  }
  const limit: NodeJS.Timeout = setTimeout(
    (): void => stopFor("timeout", `still running after ${timeoutMs / 1000} s`),
    timeoutMs,
  );
  const cancelling: NodeJS.Timeout | undefined =
    plan === undefined
      ? undefined
      : setTimeout((): void => {
          if (plan.by === "line") tool?.stdin?.write("cancel\n");
          if (plan.by === "eof") running.stop("cancel", plan.withinMs);
          else setTimeout((): void => running.kill(), plan.withinMs).unref();
        }, plan.afterMs);
  const outcome: Outcome = await running.done;
  clearTimeout(limit);
  clearTimeout(cancelling);
  running.sweep();
  if (outcome.spawnError !== null) throw new UsageError(outcome.spawnError);
  return { output: Buffer.concat(chunks), outcome, problems };
}

function capabilitiesProblems(
  output: Buffer,
  exitCode: number | null,
  reading: ReaderOptions,
): readonly ReportedProblem[] {
  const answered: CapabilitiesAnswer | CapabilitiesFault = readCapabilities(output.toString("utf8"), reading);
  let problems: ReportedProblem[] = [];
  if (!isUtf8(output)) problems.push({ rule: "not-utf-8", line: 0, message: "the output is not UTF-8" });
  if (answered.kind === "fault") problems.push({ rule: "capabilities", line: 0, message: answered.message });
  if (exitCode !== 0) {
    problems.push({ rule: "exit-code", line: 0, message: `exit code ${String(exitCode)} after the answer` });
  }
  return problems;
}

function cancelProblems(end: StreamEnd, outcome: Outcome): readonly ReportedProblem[] {
  if (end.kind === "cancelled") return [];
  if (outcome.escalated) return [{ rule: "cancel-ignored", line: 0, message: "the cancel was not answered in time" }];
  // A cancel that came too late tested nothing.
  return [{ rule: "cancel-missed", line: 0, message: `the job ended as ${end.kind}, not cancelled` }];
}

function summary(judged: Judgement): Pick<Report, "end" | "events"> {
  return { end: judged.end.kind, events: judged.events.length };
}

function answer(report: Report, asJson: boolean): number {
  if (asJson) {
    process.stdout.write(`${JSON.stringify(report)}\n`);
  } else {
    for (const { line, rule, message } of report.problems) {
      process.stdout.write(`${line === 0 ? "run" : `line ${line}`}: ${rule}: ${message}\n`);
    }
    const count: number = report.problems.length;
    const code: string = report.exitCode === null ? "" : `, exit code ${report.exitCode}`;
    const verdict: string = count === 0 ? "ok" : count === 1 ? "1 problem" : `${count} problems`;
    const events: string = report.events === 1 ? "1 event" : `${report.events} events`;
    process.stdout.write(`tool-events: ${verdict}, ${events}, ended as ${report.end}${code}\n`);
  }
  return report.problems.length === 0 ? 0 : 1;
}

function formatOf(value: string | undefined): StreamFormat {
  if (value === undefined || value === "hello") return "hello";
  if (value === "api-version") return value;
  throw new UsageError(`--format is hello or api-version, not ${value}`);
}

function cancelBy(value: string | undefined): CancelPlan["by"] {
  if (value === undefined || value === "eof") return "eof";
  if (value === "line") return value;
  throw new UsageError(`--cancel-by is eof or line, not ${value}`);
}

function milliseconds(value: string, option: string): number {
  const seconds: number = Number(value);
  if (!/^\d+(\.\d+)?$/.test(value) || seconds <= 0 || seconds > 86_400) {
    throw new UsageError(`${option} is a number of seconds, not ${value}`);
  }
  return seconds * 1000;
}

function wholeNumber(value: string, option: string): number {
  if (!/^-?\d{1,10}$/.test(value)) throw new UsageError(`${option} is a whole number, not ${value}`);
  return Number(value);
}

function isOpenError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && typeof error.code === "string";
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error: unknown) {
  if (!(error instanceof UsageError) && !isOpenError(error)) throw error;
  process.stderr.write(`tool-events: ${error.message}. See tool-events --help\n`);
  process.exitCode = 2;
}
