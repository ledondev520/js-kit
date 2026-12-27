// runTool, askCapabilities and the check command, each with a real process behind it.
import { type ChildProcess, execFile, type ExecFileException, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CapabilitiesAnswer, CapabilitiesFault, ToolEvent } from "../src/index.js";
import { askCapabilities, type RunEnd, type RunFault, type RunOptions, runTool } from "../src/node.js";
import { type Json, readCases, type StreamCase } from "./cases.js";

const SAMPLE: string = fileURLToPath(new URL("sample-tool.ts", import.meta.url));
const CLI: string = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

function sample(mode: string, ...rest: readonly string[]): Pick<RunOptions, "command" | "args" | "schema"> {
  return { command: process.execPath, args: [SAMPLE, mode, ...rest], schema: "sample-events" };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("runTool", (): void => {
  it("hands over every event and ends with the result", async (): Promise<void> => {
    let events: ToolEvent[] = [];
    const end: RunEnd = await runTool({
      ...sample("ok", "two words", "$HOME"),
      onEvent: (event: ToolEvent): void => void events.push(event),
    });
    expect(end).toMatchObject({ kind: "result", event: { bytes: 21 } });
    expect(events.map(({ type }: ToolEvent): string => type)).toEqual(["hello", "stage", "progress", "result"]);
    expect(events[2]?.["args"]).toEqual(["two words", "$HOME"]);
  });

  it("goes on when a callback throws", async (): Promise<void> => {
    const end: RunEnd = await runTool({
      ...sample("ok"),
      onEvent: (): void => {
        throw new Error("the page is gone");
      },
    });
    expect(end.kind).toBe("result");
  });

  it("refuses an event when the app's own check of it throws, and says whose fault that is", async (): Promise<void> => {
    const end: RunEnd = await runTool({
      ...sample("ok"),
      refuse: ({ type }: ToolEvent): undefined => {
        if (type === "result") throw new Error("no such folder");
      },
    });
    expect(end).toMatchObject({
      kind: "fault",
      code: "TOOL_PROTOCOL",
      message: 'the app\'s own check of "result" failed: Error: no such folder',
    });
  });

  it("does not wait for ever for a tool that stays after its last event", async (): Promise<void> => {
    expect(await runTool({ ...sample("lingers"), graceMs: 200 })).toMatchObject({
      kind: "result",
      event: { bytes: 21 },
    });
  });

  it("keeps a result whatever the exit code says after it", async (): Promise<void> => {
    expect(await runTool(sample("ok-exit-3"))).toMatchObject({ kind: "result" });
  });

  it("gives the tool's own error", async (): Promise<void> => {
    expect(await runTool(sample("error"))).toEqual({
      kind: "error",
      code: "DISK_FULL",
      message: "no space left",
      details: { free_bytes: 0 },
    });
  });

  it("reads three megabytes that arrive at once", async (): Promise<void> => {
    let count: number = 0;
    const end: RunEnd = await runTool({
      ...sample("burst"),
      onEvent: (): void => {
        count += 1;
      },
    });
    expect(end.kind).toBe("result");
    expect(count).toBe(3002);
  });

  it("cancels by closing stdin", async (): Promise<void> => {
    const controller: AbortController = new AbortController();
    const end: RunEnd = await runTool({
      ...sample("job"),
      signal: controller.signal,
      onEvent: ({ type }: ToolEvent): void => {
        if (type === "stage") controller.abort();
      },
    });
    expect(end).toEqual({ kind: "cancelled", reason: "stdin_closed" });
  });

  it("can send the tool a line, until its input is closed", async (): Promise<void> => {
    let send: ((line: string) => boolean) | undefined;
    const end: RunEnd = await runTool({
      ...sample("job"),
      onStart: (sender: (line: string) => boolean): void => {
        send = sender;
      },
      onEvent: ({ type }: ToolEvent): void => {
        if (type === "stage") expect(send?.("finish")).toBe(true);
      },
    });
    expect(end).toMatchObject({ kind: "result", event: { heard: "finish\n" } });
    expect(send?.("late")).toBe(false);
  });

  it("kills a tool that ignores the cancel, and the child it started", async (): Promise<void> => {
    const controller: AbortController = new AbortController();
    let childPid: number = 0;
    const end: RunEnd = await runTool({
      ...sample("deaf"),
      signal: controller.signal,
      graceMs: 200,
      onEvent: ({ type, ...fields }: ToolEvent): void => {
        if (type !== "child") return;
        childPid = Number(fields["pid"]);
        controller.abort();
      },
    });
    expect(end).toEqual({ kind: "cancelled" });
    expect(childPid).toBeGreaterThan(0);
    await expect.poll((): boolean => isAlive(childPid), { timeout: 2000 }).toBe(false);
  });

  it("reports silence and never kills for it", async (): Promise<void> => {
    let stalls: boolean[] = [];
    let send: ((line: string) => boolean) | undefined;
    const end: RunEnd = await runTool({
      ...sample("job"),
      stallMs: 100,
      onStart: (sender: (line: string) => boolean): void => {
        send = sender;
      },
      onStall: (isStalled: boolean): void => {
        stalls.push(isStalled);
        if (isStalled) send?.("finish");
      },
    });
    expect(end.kind).toBe("result");
    expect(stalls).toEqual([true, false]);
  });

  it.each([
    ["silent", "TOOL_STALLED", "no first event within 300 ms"],
    ["nothing", "TOOL_CRASHED", "the tool ended without"],
    ["cut-off", "TOOL_CRASHED", "in the middle of a line"],
    ["garbage", "TOOL_PROTOCOL", "not JSON: Segmentation fault"],
    ["long-line", "TOOL_PROTOCOL", "a line over 1 MiB"],
  ])("%s is %s", async (mode: string, code: string, message: string): Promise<void> => {
    const end: RunEnd = await runTool({ ...sample(mode), helloMs: mode === "silent" ? 300 : 5000, graceMs: 200 });
    expect(end).toMatchObject({ kind: "fault", code, message: expect.stringContaining(message) });
  });

  it("says when the program is not there", async (): Promise<void> => {
    expect(await runTool({ command: "/no/such/tool", args: [], schema: "sample-events" })).toMatchObject({
      kind: "fault",
      code: "TOOL_NOT_FOUND",
    });
  });

  it("cancels a run whose signal was aborted before it began", async (): Promise<void> => {
    expect(await runTool({ ...sample("job"), signal: AbortSignal.abort() })).toMatchObject({ kind: "cancelled" });
  });
});

describe("askCapabilities", (): void => {
  const schema: string = "sample-capabilities";

  it("gives the answer", async (): Promise<void> => {
    const answer: CapabilitiesAnswer | CapabilitiesFault | RunFault = await askCapabilities({
      ...sample("--capabilities"),
      schema,
    });
    expect(answer).toMatchObject({ kind: "capabilities", capabilities: { features: ["stdin-control"] } });
  });

  it("gives up on a tool that says nothing", async (): Promise<void> => {
    expect(await askCapabilities({ ...sample("silent"), schema, limitMs: 200 })).toMatchObject({
      kind: "fault",
      code: "TOOL_STALLED",
    });
  });

  it("refuses the answer of another program", async (): Promise<void> => {
    expect(await askCapabilities({ ...sample("ok"), schema })).toMatchObject({
      kind: "fault",
      code: "TOOL_INCOMPATIBLE",
    });
  });
});

type CommandResult = {
  readonly code: number;
  readonly output: string;
  readonly errors: string;
};

function toolEvents(args: readonly string[], input: string = ""): Promise<CommandResult> {
  return new Promise((resolve: (result: CommandResult) => void): void => {
    execFile(
      process.execPath,
      [CLI, ...args],
      (error: ExecFileException | null, output: string, errors: string): void =>
        resolve({ code: typeof error?.code === "number" ? error.code : error === null ? 0 : -1, output, errors }),
    ).stdin?.end(input);
  });
}

describe("tool-events check", (): void => {
  const program: (...mode: readonly string[]) => readonly string[] = (...mode: readonly string[]): readonly string[] => [
    "--",
    process.execPath,
    SAMPLE,
    ...mode,
  ];

  it("passes a tool that keeps the rule", async (): Promise<void> => {
    expect(await toolEvents(["check", "--schema", "sample-events", ...program("ok")])).toEqual({
      code: 0,
      output: "tool-events: ok, 4 events, ended as result, exit code 0\n",
      errors: "",
    });
  });

  it("passes an error the tool reports as it should", async (): Promise<void> => {
    expect(await toolEvents(["check", ...program("error")])).toEqual({
      code: 0,
      output: "tool-events: ok, 2 events, ended as error, exit code 1\n",
      errors: "the disk is full\n",
    });
  });

  it.each([
    ["ok-exit-3", "30", "run: exit-code: exit code 3 after result"],
    ["nothing", "30", "run: no-end: the tool printed nothing"],
    ["cut-off", "30", "line 2: no-final-newline: the last line has no newline"],
    ["garbage", "4", "line 2: not-json: a line that is not JSON: Segmentation fault"],
    ["silent", "0.5", "run: timeout: still running after 0.5 s"],
  ])("fails %s", async (mode: string, seconds: string, problem: string): Promise<void> => {
    const { code, output }: CommandResult = await toolEvents(["check", "--timeout", seconds, ...program(mode)]);
    expect(output.split("\n")).toContain(problem);
    expect(code).toBe(1);
  });

  it("fails a tool that names another schema", async (): Promise<void> => {
    const { code, output }: CommandResult = await toolEvents(["check", "--schema", "other-events", ...program("ok")]);
    expect(output).toContain("line 1: schema: the tool speaks sample-events 1.0");
    expect(code).toBe(1);
  });

  it.each(["eof", "line"])("cancels a job by %s", async (how: string): Promise<void> => {
    const options: readonly string[] = ["--cancel-after", "0.5", "--cancel-by", how];
    expect(await toolEvents(["check", ...options, ...program("job")])).toMatchObject({
      code: 0,
      output: "tool-events: ok, 3 events, ended as cancelled, exit code 130\n",
    });
  });

  it.each(["eof", "line"])("fails a tool that ignores a cancel by %s", async (how: string): Promise<void> => {
    const options: readonly string[] = ["--cancel-after", "1", "--within", "0.3", "--cancel-by", how];
    const { code, output }: CommandResult = await toolEvents(["check", ...options, ...program("deaf")]);
    expect(output).toContain("run: cancel-ignored: the cancel was not answered in time\ntool-events: 1 problem,");
    expect(code).toBe(1);
  });

  it("fails when the job was over before the cancel, because then nothing was tried", async (): Promise<void> => {
    const { code, output }: CommandResult = await toolEvents(["check", "--cancel-after", "20", ...program("ok")]);
    expect(output).toContain("run: cancel-missed: the job ended as result, not cancelled");
    expect(code).toBe(1);
  });

  // Windows has no signals: `kill` there ends the command at once, and it hears nothing of it.
  it.skipIf(process.platform === "win32").each(["check", "capabilities"])("ends the program too when %s is interrupted", async (action: string): Promise<void> => {
    const running: ChildProcess = spawn(process.execPath, [CLI, action, ...program("deaf")], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    const [said]: readonly unknown[] = await once(running.stderr ?? running, "data");
    const pid: number = Number(String(said));
    expect(isAlive(pid)).toBe(true);
    running.kill("SIGINT");
    expect(await once(running, "exit")).toEqual([130, null]);
    await expect.poll((): boolean => isAlive(pid), { timeout: 2000 }).toBe(false);
  });

  it("answers in JSON", async (): Promise<void> => {
    const { output }: CommandResult = await toolEvents(["check", "--json", ...program("ok-exit-3")]);
    expect(JSON.parse(output)).toEqual({
      end: "result",
      events: 2,
      exitCode: 3,
      problems: [{ rule: "exit-code", line: 0, message: "exit code 3 after result" }],
    });
  });

  it.each([
    [[]],
    [["judge"]],
    [["check"]],
    [["check", "--format", "xml", "--", "true"]],
    [["check", "--timeout", "soon", "--", "true"]],
    [["check", "--no-such-option"]],
    [["check", "--cancel-by", "line", "--", "true"]],
    [["check", "--within", "1", "--", "true"]],
    [["check", "--exit-code", "0", "--", "true"]],
    [["check-file", "--cancel-after", "1", "-"]],
    [["capabilities", "--format", "api-version", "--", "true"]],
    [["check", "--", "/no/such/program"]],
    [["check-file", "/no/such/file"]],
  ])("ends with 2 for %j", async (args: readonly string[]): Promise<void> => {
    const { code, errors }: CommandResult = await toolEvents(args);
    expect(code).toBe(2);
    expect(errors).toMatch(/^tool-events: .+See tool-events --help\n$/);
  });
});

describe("tool-events check-file and capabilities", (): void => {
  let folder: string = "";
  beforeAll((): void => {
    folder = mkdtempSync(join(tmpdir(), "tool-events-"));
  });
  afterAll((): void => rmSync(folder, { recursive: true, force: true }));

  it.each(readCases("streams") as readonly StreamCase[])("judges the recording: $name", async (shared: StreamCase): Promise<void> => {
    const file: string = join(folder, "recording.ndjson");
    writeFileSync(file, shared.lines.map((line: string): string => `${line}\n`).join(""));
    const { code, output }: CommandResult = await toolEvents([
      "check-file",
      "--json",
      ...(shared.schema === null ? [] : ["--schema", shared.schema]),
      ...(shared.contract === undefined ? [] : ["--contract", shared.contract]),
      ...(shared.format === undefined ? [] : ["--format", shared.format]),
      ...(shared.exit_code === undefined ? [] : ["--exit-code", String(shared.exit_code)]),
      file,
    ]);
    const report: Json = JSON.parse(output);
    expect(report["end"]).toBe(shared.end["kind"]);
    expect(report["problems"]).toMatchObject(shared.problems);
    expect(code).toBe(shared.problems.length === 0 ? 0 : 1);
  });

  it("reads a recording from stdin, and sees bytes that are not UTF-8", async (): Promise<void> => {
    const { code, output }: CommandResult = await toolEvents(["check-file", "-"], "");
    expect(output).toContain("run: no-end: the tool printed nothing");
    expect(code).toBe(1);
    const file: string = join(folder, "latin-1.ndjson");
    writeFileSync(file, Buffer.from('{"type":"hello","name":"pr\xe9par\xe9"}\n', "latin1"));
    expect((await toolEvents(["check-file", file])).output).toContain("run: not-utf-8: the output is not UTF-8");
  });

  it("judges a capabilities answer", async (): Promise<void> => {
    const tool: readonly string[] = ["--", process.execPath, SAMPLE];
    expect(await toolEvents(["capabilities", ...tool, "--capabilities"])).toMatchObject({ code: 0 });
    expect(await toolEvents(["capabilities", "--schema", "other-capabilities", ...tool, "--capabilities"])).toEqual({
      code: 1,
      output:
        "run: capabilities: the tool answers with sample-capabilities 1.0\ntool-events: 1 problem, 0 events, ended as fault, exit code 0\n",
      errors: "",
    });
    const silent: CommandResult = await toolEvents(["capabilities", "--timeout", "0.5", ...tool, "silent"]);
    expect(silent.output).toContain("run: timeout: still running after 0.5 s");
    expect(silent.code).toBe(1);
  });

  it("does not pass a capabilities answer that is not UTF-8, or that comes with an exit code of its own", async (): Promise<void> => {
    const script: string = `process.stdout.write(Buffer.from('{"schema":"s","schema_version":"1.0","tool":"pr\\xe9","tool_version":"1","events":[1]}', "latin1")); process.exitCode = 3`;
    const { code, output }: CommandResult = await toolEvents(["capabilities", "--", process.execPath, "-e", script]);
    expect(output).toContain("run: not-utf-8: the output is not UTF-8\nrun: exit-code: exit code 3 after the answer\n");
    expect(code).toBe(1);
  });
});
