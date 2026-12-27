// Reading a tool's lines: one line in, one event or one fault out. No process, no clock and no Node, so a recording
// replays to the same answer everywhere.

/** A line may hold this many bytes, its newline not counted. */
export const MAX_LINE_BYTES: number = 1024 * 1024;
/** The major version of the event rule, the 1 in `--events 1`. */
export const EVENTS_MAJOR: number = 1;
/** How deep lists and objects may go, the event itself counted. Some JSON parsers stop at 128. */
const DEEPEST: number = 64;
/** One whole escape: a surrogate pair, half of one, or any other, so that `\\ud800` is no half. */
const ESCAPES: RegExp =
  /\\(?:u[dD][89abAB][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|u[dD][89a-fA-F][0-9a-fA-F]{2}|[^])/g;

/** The fields a tool may leave out, by the event that has them. */
const OPTIONAL_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["hello", ["contract"]],
  ["warning", ["message", "details"]],
  ["error", ["message", "details"]],
  ["cancelled", ["reason"]],
]);

/** How the lines are shaped: the rule, or the older lines that carry `api_version` and no `hello`. */
export type StreamFormat = "hello" | "api-version";

/** One event. `type`, `seq` and `t_ms` are always there; everything else is the tool's own. */
export type ToolEvent = {
  readonly type: string;
  readonly seq: number;
  readonly t_ms: number;
  readonly [field: string]: unknown;
};

export type FaultCode = "TOOL_PROTOCOL" | "TOOL_INCOMPATIBLE" | "TOOL_CRASHED";

/** Which rule a stream broke. The names are shared by every reader and by the cases. */
export type BrokenRule =
  | "line-too-long"
  | "not-json"
  | "not-an-object"
  | "no-type"
  | "after-the-end"
  | "seq"
  | "t_ms"
  | "no-hello"
  | "second-hello"
  | "fields"
  | "schema"
  | "contract"
  | "api-version"
  | "refused-by-the-app"
  | "no-end";

export type StreamFault = {
  readonly kind: "fault";
  readonly code: FaultCode;
  readonly rule: BrokenRule;
  /** Counted from 1, or 0 when the stream as a whole is at fault. */
  readonly line: number;
  readonly message: string;
};

export type ReadEvent = {
  readonly kind: "event";
  readonly event: ToolEvent;
};

/** A blank line, or anything after a fault: nothing to act on. */
export type SkippedLine = {
  readonly kind: "skipped";
};

export type LineRead = ReadEvent | SkippedLine | StreamFault;

export type ResultEnd = {
  readonly kind: "result";
  readonly event: ToolEvent;
};

export type ErrorEnd = {
  readonly kind: "error";
  readonly code: string;
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
};

export type CancelledEnd = {
  readonly kind: "cancelled";
  /** `stdin_closed`, `command` or `signal`, when the tool said. */
  readonly reason?: string;
};

/** How a stream ended. Exactly one of these for every stream, whatever it held. */
export type StreamEnd = ResultEnd | ErrorEnd | CancelledEnd | StreamFault;

export type ReaderOptions = {
  /** The name `hello` must give, such as `example-events`. `null` takes any, for a tool that checks other tools. */
  readonly schema: string | null;
  /** When given, `hello` must name this contract too. */
  readonly contract?: string;
  /** Default `hello`. */
  readonly format?: StreamFormat;
  /**
   * The app's own check of an event the rule allows. Return what is wrong with it, or `undefined`. A check that throws
   * has not allowed the event, so that refuses it too.
   */
  readonly refuse?: (event: ToolEvent) => string | undefined;
};

export interface EventReader {
  /** Takes one line without its newline. After a fault every further line is skipped. */
  feed(line: string): LineRead;
  /** How the stream ended. Call it once the tool has exited and its last line was fed. */
  end(): StreamEnd;
}

type Fields = Readonly<Record<string, unknown>>;

const SKIPPED: SkippedLine = { kind: "skipped" };

export function createEventReader(options: ReaderOptions): EventReader {
  const format: StreamFormat = options.format ?? "hello";
  let lineNumber: number = 0;
  let nextSeq: number = 0;
  let lastMs: number = 0;
  let hasFault: boolean = false;
  let ending: StreamEnd | undefined;

  function fault(code: FaultCode, rule: BrokenRule, message: string): StreamFault {
    const found: StreamFault = { kind: "fault", code, rule, line: lineNumber, message };
    hasFault = true;
    // The first ending stands: whatever a tool prints after `result`, the result was made.
    ending ??= found;
    return found;
  }

  function protocol(rule: BrokenRule, message: string): StreamFault {
    return fault("TOOL_PROTOCOL", rule, message);
  }

  function accept(event: ToolEvent): LineRead {
    const broken: string | undefined = fieldProblem(event);
    if (broken !== undefined) return protocol("fields", broken);
    const refused: string | undefined = refusalOf(event);
    if (refused !== undefined) return protocol("refused-by-the-app", refused);
    ending = endOf(event);
    return { kind: "event", event };
  }

  function refusalOf(event: ToolEvent): string | undefined {
    try {
      return options.refuse?.(event);
    } catch (error: unknown) {
      return `the app's own check of "${event.type}" failed: ${String(error)}`;
    }
  }

  function readHello(event: ToolEvent): LineRead {
    if (event.type !== "hello") return protocol("no-hello", `the first event is "${event.type}", not hello`);
    const broken: string | undefined = fieldProblem(event);
    if (broken !== undefined) return protocol("fields", broken);
    const spoken: string = `${String(event["schema"])} ${String(event["schema_version"])}`;
    const isKnown: boolean = options.schema === null || event["schema"] === options.schema;
    if (!isKnown || majorOf(event["schema_version"]) !== EVENTS_MAJOR) {
      return fault("TOOL_INCOMPATIBLE", "schema", `the tool speaks ${spoken}`);
    }
    if (options.contract !== undefined && event["contract"] !== options.contract) {
      const named: string = isAbsent(event["contract"]) ? "no contract" : `contract ${String(event["contract"])}`;
      return fault("TOOL_INCOMPATIBLE", "contract", `the tool names ${named}, not ${options.contract}`);
    }
    return accept(event);
  }

  function readNumbered(fields: Fields, type: string): LineRead {
    if (fields["seq"] !== nextSeq) {
      return protocol("seq", `seq ${preview(JSON.stringify(fields["seq"]))} where ${nextSeq} was due`);
    }
    if (!isCount(fields["t_ms"])) return protocol("t_ms", `"${type}" has no usable t_ms`);
    nextSeq += 1;
    const event: ToolEvent = { ...fields, type, seq: nextSeq - 1, t_ms: fields["t_ms"] };
    if (event.seq === 0) return readHello(event);
    if (type === "hello") return protocol("second-hello", "a second hello");
    return accept(event);
  }

  function readOlder(fields: Fields, type: string): LineRead {
    const { api_version: version, ...rest }: Fields = fields;
    if (version === undefined) return protocol("api-version", "a line without api_version");
    if (version !== "1") {
      return fault("TOOL_INCOMPATIBLE", "api-version", `api_version ${preview(JSON.stringify(version))}`);
    }
    const elapsed: unknown = rest["elapsed_seconds"];
    const elapsedMs: number = isAmount(elapsed) ? Math.floor(elapsed * 1000 + 0.5) : lastMs;
    if (isCount(elapsedMs)) lastMs = elapsedMs;
    nextSeq += 1;
    const event: ToolEvent | undefined = fromOlder({ ...rest, type, seq: nextSeq - 1, t_ms: lastMs });
    return event === undefined ? protocol("fields", `"${type}" without the fields it needs`) : accept(event);
  }

  function feed(line: string): LineRead {
    lineNumber += 1;
    if (hasFault) return SKIPPED;
    if (isTooLong(line)) return protocol("line-too-long", `a line over ${MAX_LINE_BYTES} bytes`);
    if (isBlank(line)) return SKIPPED;
    let value: unknown;
    try {
      value = JSON.parse(withWholeCharacters(line));
    } catch {
      return protocol("not-json", `a line that is not JSON: ${preview(line)}`);
    }
    if (!isPlainJson(value, 1)) return protocol("not-json", `JSON not every reader takes: ${preview(line)}`);
    if (!isRecord(value)) return protocol("not-an-object", `a line that is not a JSON object: ${preview(line)}`);
    const type: unknown = value["type"];
    if (typeof type !== "string" || type === "") return protocol("no-type", "an event without a type");
    if (ending !== undefined) return protocol("after-the-end", `"${type}" after the last event`);
    return format === "hello" ? readNumbered(value, type) : readOlder(value, type);
  }

  function end(): StreamEnd {
    return (
      ending ?? {
        kind: "fault",
        code: "TOOL_CRASHED",
        rule: "no-end",
        line: 0,
        message: "the tool ended without a result, an error or cancelled",
      }
    );
  }

  return { feed, end };
}

/** Whether the exit code is the one the rule pairs with this ending. A fault has none, so nothing matches it. */
export function exitCodeFits(end: StreamEnd, exitCode: number | null): boolean {
  if (exitCode === null) return false;
  switch (end.kind) {
    case "result":
      return exitCode === 0;
    case "error":
      return exitCode >= 1 && exitCode <= 125;
    case "cancelled":
      return exitCode === 129 || exitCode === 130 || exitCode === 143;
    case "fault":
      return false;
    default:
      return assertNever(end);
  }
}

/** The major of a version such as `1.0`, or `undefined` when it is not one. */
export function majorOf(version: unknown): number | undefined {
  const match: RegExpExecArray | null = typeof version === "string" ? /^(\d{1,6})\.\d+$/.exec(version) : null;
  return match === null ? undefined : Number(match[1]);
}

export function assertNever(value: never): never {
  throw new Error("Unexpected union variant");
}

/** What is wrong with the fields the rule itself names, or `undefined`. Other fields and types are the tool's own. */
export function fieldProblem(event: ToolEvent): string | undefined {
  switch (event.type) {
    case "hello":
      if (!["schema", "schema_version", "tool", "tool_version"].every((name: string): boolean => isText(event[name]))) {
        return "hello without schema, schema_version, tool or tool_version";
      }
      return isAbsent(event["contract"]) || isText(event["contract"]) ? undefined : "hello with an odd contract";
    case "stage":
      return isText(event["stage"]) ? undefined : "stage without a name";
    case "progress": {
      const fraction: unknown = event["fraction"];
      const isRight: boolean = isAbsent(fraction) || (isAmount(fraction) && fraction <= 1);
      return isRight ? undefined : "progress with a fraction outside 0 to 1";
    }
    case "warning":
    case "error": {
      if (!isText(event["code"])) return `${event.type} without a code`;
      if (!isAbsent(event["message"]) && typeof event["message"] !== "string") {
        return `${event.type} with a message that is not text`;
      }
      const details: unknown = event["details"];
      return isAbsent(details) || isRecord(details) ? undefined : `${event.type} with details that are no object`;
    }
    case "cancelled":
      return isAbsent(event["reason"]) || isText(event["reason"]) ? undefined : "cancelled with an odd reason";
    default:
      return undefined;
  }
}

/** The first field that is null where the rule has it left out. A reader takes that, and a writer does not write it. */
export function nullField(event: ToolEvent): string | undefined {
  return OPTIONAL_FIELDS.get(event.type)?.find((name: string): boolean => event[name] === null);
}

function endOf(event: ToolEvent): StreamEnd | undefined {
  switch (event.type) {
    case "result":
      return { kind: "result", event };
    case "error": {
      const details: unknown = event["details"];
      return {
        kind: "error",
        code: String(event["code"]),
        message: typeof event["message"] === "string" ? event["message"] : "",
        details: isRecord(details) ? details : {},
      };
    }
    case "cancelled":
      return typeof event["reason"] === "string"
        ? { kind: "cancelled", reason: event["reason"] }
        : { kind: "cancelled" };
    default:
      return undefined;
  }
}

/** An older line's event in the shape of the rule: percent becomes fraction, and a cancel is no longer an error. */
function fromOlder(event: ToolEvent): ToolEvent | undefined {
  if (event.type === "progress") {
    const percent: unknown = event["percent"] ?? null;
    if (percent === null) return { ...event, fraction: null };
    return isAmount(percent) ? { ...event, fraction: percent / 100 } : undefined;
  }
  if (event.type !== "error") return event;
  const { error, ...rest }: ToolEvent = event;
  if (!isRecord(error) || !isText(error["code"])) return undefined;
  const base: ToolEvent = { ...rest, type: event.type, seq: event.seq, t_ms: event.t_ms };
  if (error["code"] === "cancelled") return { ...base, type: "cancelled" };
  return { ...base, code: error["code"], message: error["message"] ?? "", details: {} };
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isAbsent(value: unknown): value is null | undefined {
  return value === undefined || value === null;
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Half a character written as `\ud800`, as an odd file name can be, becomes U+FFFD. The writers do the same. */
function withWholeCharacters(line: string): string {
  return line.replace(ESCAPES, (escape: string): string => (escape.length === 6 ? "\\ufffd" : escape));
}

/** Whether every language reads it the same: no number past what a double holds, and nothing nested too deep. */
function isPlainJson(value: unknown, depth: number): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || value === null) return true;
  return depth <= DEEPEST && Object.values(value).every((item: unknown): boolean => isPlainJson(item, depth + 1));
}

/** Spaces, tabs and a carriage return. Not `trim`, which strips more than the other readers' does. */
export function isBlank(line: string): boolean {
  return /^[ \t\r]*$/.test(line);
}

/** Counts bytes only when the line could be too long: a UTF-16 unit is at most three bytes. */
function isTooLong(line: string): boolean {
  if (line.length > MAX_LINE_BYTES) return true;
  return line.length * 3 > MAX_LINE_BYTES && new TextEncoder().encode(line).length > MAX_LINE_BYTES;
}

function preview(text: string | undefined): string {
  if (text === undefined) return "nothing";
  return text.length > 80 ? `${text.slice(0, 80)} (${text.length} characters)` : text;
}
