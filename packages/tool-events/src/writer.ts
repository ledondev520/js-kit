// Writing a tool's lines from Node.
import { EVENTS_MAJOR, fieldProblem, majorOf, MAX_LINE_BYTES, nullField, type ToolEvent } from "./reader.js";

export type WriterOptions = {
  /** The name of the tool's own event schema, such as `example-events`. No name here may be empty. */
  readonly schema: string;
  /** Default `1.0`. Raise the minor when fields or event types are added. */
  readonly schemaVersion?: string;
  readonly tool: string;
  readonly toolVersion: string;
  readonly contract?: string;
  readonly pid?: number;
  /** Writes one line, its newline included, and throws when the reader has gone. `writeStdout` does for a Node tool. */
  readonly write: (line: string) => void;
  /** Milliseconds from any start, never going back. Default `performance.now`. Not `Date.now`: clocks get set. */
  readonly now?: () => number;
};

export type CancelReason = "stdin_closed" | "command" | "signal";

type Fields = Readonly<Record<string, unknown>>;

/** Every call returns `false` once the reader has gone. Treat that as stdin closing: stop and clean up. */
export interface EventWriter {
  /** An event type of the tool's own. The types the rule names have a call each, and `hello` is already written. */
  emit(type: string, fields?: Fields): boolean;
  stage(name: string, fields?: Fields): boolean;
  /** `fraction` is 0 to 1, or `null` while the total is not known. It never goes back. */
  progress(fraction: number | null, fields?: Fields): boolean;
  /** Something to know that does not end the job. */
  warning(code: string, message: string, details?: Fields): boolean;
  /** The last line. Exit 0 after it. */
  result(fields?: Fields): boolean;
  /** The last line. `code` is capitals and underscores, such as `DISK_FULL`. Exit 1 after it. */
  error(code: string, message: string, details?: Fields): boolean;
  /** The last line. Exit 130 after it, or 128 plus the signal's number. */
  cancelled(reason: CancelReason, fields?: Fields): boolean;
}

const LAST_TYPES: ReadonlySet<string> = new Set(["result", "error", "cancelled"]);
const RESERVED: readonly string[] = ["type", "seq", "t_ms"];
const NAMED_TYPES: ReadonlySet<string> = new Set([...LAST_TYPES, "hello", "stage", "progress", "warning"]);

/** Writes `hello` at once, before the arguments are checked, so a wrong argument is reported as an event too. */
export function createEventWriter(options: WriterOptions): EventWriter {
  const now: () => number = options.now ?? ((): number => performance.now());
  const startedAt: number = now();
  let seq: number = 0;
  let lastMs: number = 0;
  let hasEnded: boolean = false;
  let hasReader: boolean = true;

  /** `own` is what the call itself sets, and `fields` is the caller's. */
  function put(type: string, own: Fields, fields: Fields = {}): boolean {
    if (hasEnded) throw new Error(`"${type}" after the last event`);
    const reserved: readonly string[] = [...RESERVED, ...Object.keys(own)];
    const taken: string | undefined = reserved.find((name: string): boolean => Object.hasOwn(fields, name));
    if (taken !== undefined) throw new Error(`"${type}" may not carry a ${taken} of its own`);
    const event: ToolEvent = { ...fields, ...own, type, seq, t_ms: lastMs };
    const broken: string | undefined = fieldProblem(event);
    if (broken !== undefined) throw new Error(broken);
    const empty: string | undefined = nullField(event);
    if (empty !== undefined) throw new Error(`"${type}" whose ${empty} is null: leave it out`);
    const elapsed: number = Math.max(lastMs, Math.floor(now() - startedAt));
    const line: string = `${JSON.stringify({ type, seq, t_ms: elapsed, ...own, ...fields }, plainValue)}\n`;
    if (new TextEncoder().encode(line).length - 1 > MAX_LINE_BYTES) {
      throw new Error(`"${type}" is over ${MAX_LINE_BYTES} bytes`);
    }
    seq += 1;
    lastMs = elapsed;
    hasEnded = LAST_TYPES.has(type);
    if (hasReader) hasReader = send(line);
    return hasReader;
  }

  function send(line: string): boolean {
    try {
      options.write(line);
      return true;
    } catch {
      // The pipe is closed. The caller hears it from the return value, once for every later event.
      return false;
    }
  }

  function emit(type: string, fields: Fields = {}): boolean {
    if (type === "" || NAMED_TYPES.has(type)) throw new Error(`"${type}" is not an event type of the tool's own`);
    return put(type, {}, fields);
  }

  function putCoded(type: "warning" | "error", code: string, message: string, details: Fields): boolean {
    if (!/^[A-Z][A-Z0-9_]*$/.test(code)) throw new Error(`a code is like DISK_FULL, not "${code}"`);
    return put(type, { code, message, details });
  }

  const schemaVersion: string = options.schemaVersion ?? "1.0";
  if (majorOf(schemaVersion) !== EVENTS_MAJOR) throw new Error(`schemaVersion is 1.x, not "${schemaVersion}"`);
  put("hello", {
    schema: options.schema,
    schema_version: schemaVersion,
    tool: options.tool,
    tool_version: options.toolVersion,
    ...(options.contract === undefined ? {} : { contract: options.contract }),
    pid: options.pid ?? process.pid,
  });

  return {
    emit,
    stage: (name: string, fields: Fields = {}): boolean => put("stage", { stage: name }, fields),
    progress: (fraction: number | null, fields: Fields = {}): boolean => {
      if (fraction !== null && !(fraction >= 0 && fraction <= 1)) throw new Error("fraction goes from 0 to 1");
      return put("progress", { fraction }, fields);
    },
    result: (fields: Fields = {}): boolean => put("result", {}, fields),
    warning: (code: string, message: string, details: Fields = {}): boolean =>
      putCoded("warning", code, message, details),
    error: (code: string, message: string, details: Fields = {}): boolean => putCoded("error", code, message, details),
    cancelled: (reason: CancelReason, fields: Fields = {}): boolean => put("cancelled", { reason }, fields),
  };
}

/** `JSON.stringify` writes NaN and infinity as null by itself. Half a surrogate pair would break other readers. */
function plainValue(_name: string, value: unknown): unknown {
  return typeof value === "string" ? value.replace(/\p{Surrogate}/gu, "\uFFFD") : value;
}
