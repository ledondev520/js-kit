// Judging a tool by everything it printed and how it exited. Stricter than a reader: a reader forgives what older
// tools do, and this says so.
import {
  type BrokenRule,
  createEventReader,
  type EventReader,
  exitCodeFits,
  isBlank,
  type LineRead,
  nullField,
  type ReaderOptions,
  type StreamEnd,
  type ToolEvent,
} from "./reader.js";

export type ProblemRule =
  | BrokenRule
  | "blank-line"
  | "carriage-return"
  | "not-utf-8"
  | "no-final-newline"
  | "t_ms-went-back"
  | "fraction-went-back"
  | "code-form"
  | "more"
  | "exit-code";

export type Problem = {
  readonly rule: ProblemRule;
  /** Counted from 1, or 0 for the run as a whole. */
  readonly line: number;
  readonly message: string;
};

export type JudgeOptions = ReaderOptions & {
  /** Left out when there is only a recording and nobody knows how the tool exited. */
  readonly exitCode?: number | null;
};

export type Judgement = {
  readonly end: StreamEnd;
  readonly events: readonly ToolEvent[];
  /** Empty when the tool keeps the rule. */
  readonly problems: readonly Problem[];
};

/** A program that prints blank lines for ever would fill the memory with problems. */
const MAX_LINE_PROBLEMS: number = 1000;

export function judgeStream(output: Uint8Array, options: JudgeOptions): Judgement {
  let reader: EventReader = createEventReader(options);
  let events: ToolEvent[] = [];
  let problems: Problem[] = [];
  let unlisted: number = 0;
  function add(...found: readonly Problem[]): void {
    if (problems.length < MAX_LINE_PROBLEMS) problems.push(...found);
    else unlisted += found.length;
  }
  const text: string = new TextDecoder("utf-8", { ignoreBOM: true }).decode(output);
  if (!isUtf8(output)) problems.push({ rule: "not-utf-8", line: 0, message: "the output is not UTF-8" });
  let number: number = 0;
  let from: number = 0;
  // Not `split`: 64 MiB can be 64 million lines.
  while (from < text.length) {
    number += 1;
    const newline: number = text.indexOf("\n", from);
    const line: string = text.slice(from, newline === -1 ? text.length : newline);
    from += line.length + 1;
    if (newline === -1) add({ rule: "no-final-newline", line: number, message: "the last line has no newline" });
    if (line.endsWith("\r")) add({ rule: "carriage-return", line: number, message: "a line that ends in \\r\\n" });
    if (isBlank(line)) add({ rule: "blank-line", line: number, message: "a blank line" });
    const read: LineRead = reader.feed(line);
    if (read.kind === "fault") add({ rule: read.rule, line: number, message: read.message });
    if (read.kind !== "event") continue;
    add(...eventProblems(read.event, events, number));
    // The older lines have small-letter codes, and always will.
    if (options.format !== "api-version") add(...codeProblems(read.event, number));
    events.push(read.event);
  }
  if (unlisted > 0) problems.push({ rule: "more", line: 0, message: `${unlisted} more problems in the lines` });
  const end: StreamEnd = reader.end();
  if (end.kind === "fault" && end.rule === "no-end") {
    problems.push({ rule: end.rule, line: 0, message: number === 0 ? "the tool printed nothing" : end.message });
  }
  if (options.exitCode !== undefined && end.kind !== "fault" && !exitCodeFits(end, options.exitCode)) {
    const code: string = options.exitCode === null ? "no exit code" : `exit code ${options.exitCode}`;
    problems.push({ rule: "exit-code", line: 0, message: `${code} after ${end.kind}` });
  }
  return { end, events, problems };
}

function eventProblems(event: ToolEvent, earlier: readonly ToolEvent[], line: number): readonly Problem[] {
  let problems: Problem[] = [];
  const empty: string | undefined = nullField(event);
  if (empty !== undefined) {
    problems.push({ rule: "fields", line, message: `${event.type} whose ${empty} is null: leave it out` });
  }
  const previous: ToolEvent | undefined = earlier.at(-1);
  if (previous !== undefined && event.t_ms < previous.t_ms) {
    problems.push({ rule: "t_ms-went-back", line, message: `t_ms ${event.t_ms} after ${previous.t_ms}` });
  }
  const fraction: unknown = event["fraction"];
  if (event.type === "progress" && typeof fraction === "number") {
    const before: ToolEvent | undefined = earlier.findLast(
      (candidate: ToolEvent): boolean => candidate.type === "progress" && typeof candidate["fraction"] === "number",
    );
    if (before !== undefined && fraction < Number(before["fraction"])) {
      problems.push({
        rule: "fraction-went-back",
        line,
        message: `fraction ${fraction} after ${String(before["fraction"])}`,
      });
    }
  }
  return problems;
}

function codeProblems(event: ToolEvent, line: number): readonly Problem[] {
  const code: unknown = event["code"];
  const hasCode: boolean = event.type === "error" || event.type === "warning";
  if (!hasCode || typeof code !== "string" || /^[A-Z][A-Z0-9_]*$/.test(code)) return [];
  return [{ rule: "code-form", line, message: `code ${code} is not capitals and underscores` }];
}

function isUtf8(output: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(output);
    return true;
  } catch {
    return false;
  }
}
