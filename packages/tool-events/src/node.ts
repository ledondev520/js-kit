// Running a tool from Node or Electron's main process and reading what it prints, with one outcome per run.
import { type ChildProcess, spawn as spawnChild } from "node:child_process";
import { writeSync } from "node:fs";
import {
  createLineReader,
  type LineReader,
  type Outcome,
  type RunningProcess,
  startProcess,
} from "@uppercut-labs/electron-child-process-runner";
import {
  type CapabilitiesAnswer,
  type CapabilitiesFault,
  type CapabilitiesOptions,
  readCapabilities,
} from "./capabilities.js";
import {
  type CancelledEnd,
  createEventReader,
  type ErrorEnd,
  type EventReader,
  type LineRead,
  MAX_LINE_BYTES,
  type ReaderOptions,
  type ResultEnd,
  type StreamEnd,
  type ToolEvent,
} from "./reader.js";

export type ToolCommand = {
  /** The program's absolute path. No shell is used, and nothing is looked up when it is absolute. */
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
};

/** How the program itself ended, for a report nobody but a developer reads. */
export type ToolExit = {
  readonly exitCode: number | null;
  readonly exitSignal: string | null;
  readonly stderrTail: string;
};

export type RunFault = {
  readonly kind: "fault";
  readonly code: "TOOL_NOT_FOUND" | "TOOL_STALLED" | "TOOL_PROTOCOL" | "TOOL_INCOMPATIBLE" | "TOOL_CRASHED";
  readonly message: string;
  readonly exit: ToolExit;
};

export type RunEnd = ResultEnd | ErrorEnd | CancelledEnd | RunFault;

export type RunOptions = ToolCommand &
  ReaderOptions & {
    /** Every event in order. What an `on` callback throws is dropped. */
    readonly onEvent?: (event: ToolEvent) => void;
    /** `true` when nothing came for `stallMs`, `false` when it moves again. The tool is never killed for it. */
    readonly onStall?: (isStalled: boolean) => void;
    /** Called when the tool has started, with a way to send it one line. `send` is `false` once its input is closed. */
    readonly onStart?: (send: (line: string) => boolean) => void;
    /** Aborting closes the tool's stdin, and kills it and its children if it is still there after `graceMs`. */
    readonly signal?: AbortSignal;
    /**
     * Default 3000. A tool that has much to finish needs more. One that is still there this long after its last event
     * is stopped in the same way: the job is over, and the app is waiting.
     */
    readonly graceMs?: number;
    /** No `hello` within this time is TOOL_STALLED. Default 5000. */
    readonly helloMs?: number;
    /** Default 30000. */
    readonly stallMs?: number;
    /** All of stdout together. Default 64 MiB. */
    readonly maxTotalBytes?: number;
  };

export type AskOptions = ToolCommand &
  CapabilitiesOptions & {
    /** Default 10000. */
    readonly limitMs?: number;
  };

const GRACE_MS: number = 3000;
const HELLO_MS: number = 5000;
const STALL_MS: number = 30_000;
const CAPABILITIES_MS: number = 10_000;
const MAX_TOTAL_BYTES: number = 64 * 1024 * 1024;

type EarlyFault = Pick<RunFault, "code" | "message">;

/**
 * Runs one job to its end. Never rejects. The last event decides: a tool that said `result` and then exited badly
 * still made its result. Exactly one end comes back, and a cancel the tool could not report is a cancel.
 */
export async function runTool(options: RunOptions): Promise<RunEnd> {
  const graceMs: number = options.graceMs ?? GRACE_MS;
  let events: EventReader = createEventReader(options);
  let early: EarlyFault | undefined;
  let hasHello: boolean = false;
  let isStalled: boolean = false;
  let stallTimer: NodeJS.Timeout | undefined;

  function fail(fault: EarlyFault): void {
    early ??= fault;
    lines.stop();
    started.stop("protocol");
  }

  function setStalled(next: boolean): void {
    if (isStalled === next) return;
    isStalled = next;
    tell((): void => options.onStall?.(next));
  }

  function onLine(line: string): void {
    const read: LineRead = events.feed(line);
    if (read.kind === "skipped") return;
    const isOver: boolean = events.end().kind !== "fault";
    if (read.kind === "fault") {
      // A line after the last event does not take the ending back.
      if (!isOver) fail(read);
      return;
    }
    if (!hasHello) clearTimeout(helloTimer);
    hasHello = true;
    clearTimeout(stallTimer);
    setStalled(false);
    stallTimer = isOver
      ? setTimeout((): void => started.stop("over"), graceMs)
      : setTimeout((): void => setStalled(true), options.stallMs ?? STALL_MS);
    tell((): void => options.onEvent?.(read.event));
  }

  let lines: LineReader = createLineReader({
    maxLineBytes: MAX_LINE_BYTES,
    maxTotalBytes: options.maxTotalBytes ?? MAX_TOTAL_BYTES,
    onLine,
    onOverflow: (kind: "line" | "total"): void =>
      fail({ code: "TOOL_PROTOCOL", message: kind === "line" ? "a line over 1 MiB" : "too much output" }),
  });
  let hasStarted: boolean = false;
  const started: RunningProcess = startProcess({
    ...commandOf(options),
    graceMs,
    onStdout: (chunk: Buffer): void => lines.push(chunk),
    spawn: (command: string, args: readonly string[], spawnOptions: Parameters<typeof spawnChild>[2]): ChildProcess => {
      let child: ChildProcess = spawnChild(command, args, spawnOptions);
      // On Windows the runner starts taskkill through here too, and that is not the tool.
      if (!hasStarted) child.once("spawn", (): void => tell((): void => options.onStart?.(lineSender(child))));
      hasStarted = true;
      return child;
    },
  });
  const helloMs: number = options.helloMs ?? HELLO_MS;
  const helloTimer: NodeJS.Timeout = setTimeout(
    (): void => fail({ code: "TOOL_STALLED", message: `no first event within ${helloMs} ms` }),
    helloMs,
  );
  const cancel = (): void => started.stop("cancelled");
  if (options.signal?.aborted === true) cancel();
  options.signal?.addEventListener("abort", cancel, { once: true });

  const outcome: Outcome = await started.done;
  clearTimeout(helloTimer);
  clearTimeout(stallTimer);
  options.signal?.removeEventListener("abort", cancel);
  const { leftover }: ReturnType<LineReader["end"]> = lines.end();
  if (outcome.stopReason !== null || outcome.exitCode !== 0) started.sweep();

  const exit: ToolExit = exitOf(outcome);
  if (outcome.spawnError !== null) {
    return { kind: "fault", code: "TOOL_NOT_FOUND", message: outcome.spawnError, exit };
  }
  const end: StreamEnd = events.end();
  if (end.kind !== "fault") return end;
  if (outcome.stopReason === "cancelled") return { kind: "cancelled" };
  if (early !== undefined) return { kind: "fault", code: early.code, message: early.message, exit };
  const message: string = leftover > 0 ? "the tool ended in the middle of a line" : end.message;
  return { kind: "fault", code: end.code, message, exit };
}

/** Asks the tool what it can do. `args` is the whole argument list, usually just `--capabilities`. Never rejects. */
export async function askCapabilities(options: AskOptions): Promise<CapabilitiesAnswer | CapabilitiesFault | RunFault> {
  const limitMs: number = options.limitMs ?? CAPABILITIES_MS;
  let chunks: Buffer[] = [];
  let bytes: number = 0;
  const running: RunningProcess = startProcess({
    ...commandOf(options),
    onStdout: (chunk: Buffer): void => {
      if (bytes <= MAX_LINE_BYTES) chunks.push(chunk);
      bytes += chunk.length;
    },
  });
  const timer: NodeJS.Timeout = setTimeout((): void => running.kill(), limitMs);
  const outcome: Outcome = await running.done;
  clearTimeout(timer);
  const fault = (code: RunFault["code"], message: string): RunFault => ({
    kind: "fault",
    code,
    message,
    exit: exitOf(outcome),
  });
  if (outcome.spawnError !== null) return fault("TOOL_NOT_FOUND", outcome.spawnError);
  if (outcome.escalated) return fault("TOOL_STALLED", `no capabilities within ${limitMs} ms`);
  if (bytes > MAX_LINE_BYTES) return fault("TOOL_PROTOCOL", "a capabilities answer over 1 MiB");
  const answer: CapabilitiesAnswer | CapabilitiesFault = readCapabilities(
    Buffer.concat(chunks).toString("utf8"),
    options,
  );
  if (answer.kind === "fault") return answer;
  return outcome.exitCode === 0 ? answer : fault("TOOL_CRASHED", `capabilities exited ${String(outcome.exitCode)}`);
}

/**
 * Writes to stdout before it returns, so the last line is not lost when the tool exits, and throws when the pipe is
 * closed. `process.stdout.write` does neither.
 */
export function writeStdout(line: string): void {
  let rest: Uint8Array = new TextEncoder().encode(line);
  while (rest.length > 0) {
    try {
      rest = rest.subarray(writeSync(1, rest));
    } catch (error: unknown) {
      if (!(error instanceof Error && "code" in error && error.code === "EAGAIN")) throw error;
      // The pipe is full: the app is busy. Wait a moment for it to read.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

function commandOf(options: ToolCommand): ToolCommand {
  return {
    command: options.command,
    args: options.args,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined ? {} : { env: options.env }),
  };
}

function exitOf(outcome: Outcome): ToolExit {
  return {
    exitCode: outcome.exitCode,
    exitSignal: outcome.exitSignal,
    stderrTail: outcome.stderrTail.slice(-2000),
  };
}

function lineSender(child: ChildProcess): (line: string) => boolean {
  return (line: string): boolean => {
    const input: ChildProcess["stdin"] = child.stdin;
    if (input === null || input.destroyed || input.writableEnded) return false;
    input.write(`${line}\n`);
    return true;
  };
}

/** The app's own callbacks run while the pipe is being read, so what they throw is dropped: the job goes on. */
function tell(callback: () => void): void {
  try {
    callback();
  } catch {
    // The app reports its own faults; a run ends only by what the tool does.
  }
}
