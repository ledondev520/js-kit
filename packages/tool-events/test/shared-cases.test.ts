import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import {
  type CapabilitiesAnswer,
  type CapabilitiesFault,
  createEventReader,
  createEventWriter,
  type EventReader,
  type EventWriter,
  type Judgement,
  judgeStream,
  type LineRead,
  MAX_LINE_BYTES,
  type Problem,
  type ReaderOptions,
  readCapabilities,
  type StreamEnd,
  type WriterOptions,
} from "../src/index.js";
import {
  type CapabilitiesCase,
  type Json,
  readCases,
  readSchema,
  type StreamCase,
  type WriterCall,
  type WriterCase,
} from "./cases.js";

const HELLO: string =
  '{"type":"hello","seq":0,"t_ms":0,"schema":"example-events","schema_version":"1.0","tool":"t","tool_version":"1"}';

function optionsOf(shared: StreamCase): ReaderOptions {
  return {
    schema: shared.schema,
    ...(shared.contract === undefined ? {} : { contract: shared.contract }),
    ...(shared.format === undefined ? {} : { format: shared.format }),
  };
}

function plain(end: StreamEnd): Json {
  if (end.kind === "result") return { kind: end.kind };
  if (end.kind !== "fault") return { ...end };
  return { kind: end.kind, code: end.code, rule: end.rule, line: end.line };
}

describe("cases/streams.json", (): void => {
  const fits: ValidateFunction = new Ajv2020({ strictTypes: false }).compile(readSchema("tool-events-1"));

  it.each(readCases("streams") as readonly StreamCase[])("$name", (shared: StreamCase): void => {
    let reader: EventReader = createEventReader(optionsOf(shared));
    const reads: readonly LineRead[] = shared.lines.map((line: string): LineRead => reader.feed(line));
    expect(plain(reader.end())).toEqual(shared.end);
    expect(reads.filter((read: LineRead): boolean => read.kind === "event")).toHaveLength(shared.events);
    expect(reads.filter((read: LineRead): boolean => read.kind === "fault").length).toBeLessThanOrEqual(1);

    const output: string = shared.lines.map((line: string): string => `${line}\n`).join("");
    const judged: Judgement = judgeStream(new TextEncoder().encode(output), {
      ...optionsOf(shared),
      ...(shared.exit_code === undefined ? {} : { exitCode: shared.exit_code }),
    });
    expect(plain(judged.end)).toEqual(shared.end);
    expect(judged.problems.map(({ rule, line }: Problem): Json => ({ rule, line }))).toEqual(shared.problems);

    const fitting: readonly boolean[] = shared.lines
      .filter((line: string): boolean => line !== "")
      .map((line: string): boolean => {
        try {
          return fits(JSON.parse(line));
        } catch {
          return false;
        }
      });
    expect(fitting.every(Boolean)).toBe(shared.fits_json_schema);
  });
});

describe("cases/capabilities.json", (): void => {
  const fits: ValidateFunction = new Ajv2020({ strictTypes: false }).compile(readSchema("tool-capabilities-1"));

  it.each(readCases("capabilities") as readonly CapabilitiesCase[])("$name", (shared: CapabilitiesCase): void => {
    const answer: CapabilitiesAnswer | CapabilitiesFault = readCapabilities(shared.text, {
      schema: shared.schema,
      ...(shared.contract === undefined ? {} : { contract: shared.contract }),
    });
    if (shared.refused === true) expect(answer.kind).toBe("fault");
    else expect(answer).toMatchObject({ kind: "capabilities", capabilities: { features: shared.features } });
    let isFitting: boolean = false;
    try {
      isFitting = fits(JSON.parse(shared.text));
    } catch {
      // Not JSON, so it fits nothing.
    }
    expect(isFitting).toBe(shared.fits_json_schema);
  });
});

function perform(writer: EventWriter, call: WriterCall): boolean {
  const fields: Json = (call["fields"] ?? {}) as Json;
  const details: Json = (call["details"] ?? {}) as Json;
  switch (call.call) {
    case "emit":
      return writer.emit(String(call["type"]), fields);
    case "stage":
      return writer.stage(String(call["stage"]), fields);
    case "progress":
      return writer.progress(call["fraction"] as number | null, fields);
    case "warning":
      return writer.warning(String(call["code"]), String(call["message"]), details);
    case "result":
      return writer.result(fields);
    case "error":
      return writer.error(String(call["code"]), String(call["message"]), details);
    case "cancelled":
      return writer.cancelled("stdin_closed", fields);
  }
}

describe("cases/writer.json", (): void => {
  it.each(readCases("writer") as readonly WriterCase[])("$name", (shared: WriterCase): void => {
    let clock: number[] = [...shared.clock_ms];
    let written: string[] = [];
    const writer: EventWriter = createEventWriter({
      schema: "example-events",
      tool: "example-tool",
      toolVersion: "1.2.3",
      pid: 4242,
      write: (line: string): void => void written.push(line),
      now: (): number => clock.shift() ?? Number.NaN,
    });
    for (const call of shared.calls) {
      if (call["throws"] === true) expect((): boolean => perform(writer, call)).toThrow();
      else expect(perform(writer, call)).toBe(true);
    }
    expect(written.map((line: string): unknown => JSON.parse(line))).toEqual(shared.lines);
    expect(written.every((line: string): boolean => line.indexOf("\n") === line.length - 1)).toBe(true);
    const judged: Judgement = judgeStream(new TextEncoder().encode(written.join("")), { schema: "example-events" });
    expect(judged.problems).toEqual([]);
  });
});

describe("a line at the limit", (): void => {
  const frame: string = '{"type":"text","seq":1,"t_ms":1,"text":""}';

  it.each([
    ["one byte each", "a", MAX_LINE_BYTES - frame.length],
    ["two bytes each", "é", (MAX_LINE_BYTES - frame.length) / 2],
  ])("is read, and one more is not: %s", (_name: string, letter: string, count: number): void => {
    const longest: string = frame.replace('""', `"${letter.repeat(count)}"`);
    let reader: EventReader = createEventReader({ schema: "example-events" });
    reader.feed(HELLO);
    expect(reader.feed(longest).kind).toBe("event");
    let stricter: EventReader = createEventReader({ schema: "example-events" });
    stricter.feed(HELLO);
    expect(stricter.feed(`${longest} `)).toMatchObject({ code: "TOOL_PROTOCOL", rule: "line-too-long", line: 2 });
  });
});

describe("the reader's own options", (): void => {
  it("ends the stream when the app refuses an event", (): void => {
    let reader: EventReader = createEventReader({
      schema: "example-events",
      refuse: ({ type }: { readonly type: string }): string | undefined => (type === "result" ? "no file" : undefined),
    });
    expect(reader.feed(HELLO).kind).toBe("event");
    expect(reader.feed('{"type":"result","seq":1,"t_ms":1}')).toMatchObject({
      rule: "refused-by-the-app",
      message: "no file",
    });
    expect(reader.end()).toMatchObject({ kind: "fault", code: "TOOL_PROTOCOL", line: 2 });
  });
});

describe("the judge", (): void => {
  it("lists a thousand problems of single lines and counts the rest", (): void => {
    const { problems }: Judgement = judgeStream(new TextEncoder().encode("\n".repeat(5000)), { schema: null });
    expect(problems).toHaveLength(1002);
    expect(problems.slice(-3)).toEqual([
      { rule: "blank-line", line: 1000, message: "a blank line" },
      { rule: "more", line: 0, message: "4000 more problems in the lines" },
      { rule: "no-end", line: 0, message: "the tool ended without a result, an error or cancelled" },
    ]);
  });
});

describe("the writer", (): void => {
  function writerTo(write: (line: string) => void): EventWriter {
    return createEventWriter({ schema: "example-events", tool: "t", toolVersion: "1", write });
  }

  it.each([
    ["schema", { schema: "" }],
    ["tool", { tool: "" }],
    ["tool_version", { toolVersion: "" }],
    ["contract", { contract: "" }],
    ["schemaVersion", { schemaVersion: "2.0" }],
  ])("refuses a hello that no reader takes: %s", (name: string, wrong: Partial<WriterOptions>): void => {
    let written: number = 0;
    const write = (): void => {
      written += 1;
    };
    const start = (): EventWriter =>
      createEventWriter({ schema: "example-events", tool: "t", toolVersion: "1", write, ...wrong });
    expect(start).toThrow(name);
    expect(written).toBe(0);
  });

  it("does not write null for details, which are left out instead", (): void => {
    const writer: EventWriter = writerTo((): void => undefined);
    expect((): boolean => writer.error("DISK_FULL", "no space left", JSON.parse("null"))).toThrow("leave it out");
  });

  it("says so when the reader has gone, and stops writing", (): void => {
    let calls: number = 0;
    const writer: EventWriter = writerTo((): void => {
      calls += 1;
      if (calls === 2) throw new Error("EPIPE");
    });
    expect(writer.stage("a")).toBe(false);
    expect(writer.stage("b")).toBe(false);
    expect(writer.cancelled("stdin_closed")).toBe(false);
    expect(calls).toBe(2);
  });

  it("writes a number that is not finite as null, and half a surrogate pair as U+FFFD", (): void => {
    let last: string = "";
    const writer: EventWriter = writerTo((line: string): void => {
      last = line;
    });
    writer.emit("speed", { speed: Number.POSITIVE_INFINITY, name: "a\uD800b" });
    expect(JSON.parse(last)).toMatchObject({ speed: null, name: "a\uFFFDb" });
  });

  it("refuses a line over the limit, and can still report the error", (): void => {
    let written: string[] = [];
    const writer: EventWriter = writerTo((line: string): void => void written.push(line));
    expect((): boolean => writer.result({ text: "a".repeat(MAX_LINE_BYTES) })).toThrow("over 1048576 bytes");
    expect(writer.error("RESULT_TOO_LONG", "the text is too long")).toBe(true);
    expect(JSON.parse(written.at(-1) ?? "")).toMatchObject({ type: "error", seq: 1 });
  });
});
