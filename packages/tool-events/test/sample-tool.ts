// A small tool for the tests, written with the package's own writer. The first argument says how it behaves.
import { type ChildProcess, spawn } from "node:child_process";
import { createEventWriter, type EventWriter } from "../dist/index.js";
import { writeStdout } from "../dist/node.js";

const HELLO: string =
  '{"type":"hello","seq":0,"t_ms":0,"schema":"sample-events","schema_version":"1.0","tool":"sample","tool_version":"1"}\n';
const CAPABILITIES: string =
  '{"schema":"sample-capabilities","schema_version":"1.0","tool":"sample","tool_version":"1","events":[1],"features":["stdin-control"]}\n';

function stayForever(): void {
  setInterval((): void => undefined, 1000);
}

function main(mode: string | undefined, rest: readonly string[]): void {
  switch (mode) {
    case "--capabilities":
      return writeStdout(CAPABILITIES);
    case "silent":
      return stayForever();
    case "nothing":
      return;
    case "garbage":
      writeStdout(`${HELLO}Segmentation fault\n`);
      return stayForever();
    case "cut-off":
      return writeStdout(`${HELLO}{"type":"result","seq":1`);
    case "long-line":
      writeStdout(`${HELLO}{"type":"text","seq":1,"t_ms":1,"text":"${"a".repeat(1024 * 1024)}"}\n`);
      return stayForever();
    case "deaf":
      return ignoreTheCancel();
    default:
      return doTheJob(mode, rest);
  }
}

/** Never looks at its stdin, and starts a child that would outlive it. Its own process id goes to stderr. */
function ignoreTheCancel(): void {
  process.stderr.write(`${process.pid}\n`);
  const child: ChildProcess = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeStdout(`${HELLO}{"type":"child","seq":1,"t_ms":1,"pid":${String(child.pid)}}\n`);
  stayForever();
}

function doTheJob(mode: string | undefined, rest: readonly string[]): void {
  const events: EventWriter = createEventWriter({
    schema: "sample-events",
    tool: "sample",
    toolVersion: "1.0.0",
    write: writeStdout,
  });
  switch (mode) {
    case "ok":
      events.stage("working");
      events.progress(0.5, { args: rest });
      events.result({ bytes: 21 });
      return process.exit(0);
    case "ok-exit-3":
      events.result();
      return process.exit(3);
    case "lingers":
      events.result({ bytes: 21 });
      return stayForever();
    case "error":
      process.stderr.write("the disk is full\n");
      events.error("DISK_FULL", "no space left", { free_bytes: 0 });
      return process.exit(1);
    case "burst":
      for (let step: number = 0; step < 3000; step += 1) events.emit("text", { text: "a".repeat(1000) });
      events.result();
      return process.exit(0);
    case "job":
      return workUntilTold(events);
    default:
      events.error("USAGE", `no mode called ${String(mode)}`);
      return process.exit(2);
  }
}

function workUntilTold(events: EventWriter): void {
  events.stage("working");
  let heard: string = "";
  process.stdin.on("data", (chunk: Buffer): void => {
    heard += chunk.toString();
    if (heard.includes("finish\n")) {
      events.result({ heard });
      process.exit(0);
    }
    if (heard.includes("cancel\n")) {
      events.cancelled("command");
      process.exit(130);
    }
  });
  process.stdin.on("end", (): void => {
    events.cancelled("stdin_closed");
    process.exit(130);
  });
}

main(process.argv[2], process.argv.slice(3));
