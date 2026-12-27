#!/usr/bin/env node
// app-update: makes, checks and converts the manifest an app reads to learn about a new version. The README has the
// options.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { type OpenedEnvelope, openEnvelope, type RefusedEnvelope } from "./envelope.js";
import { type Judgement, judgeUpdate, type Problem } from "./judge.js";
import { type ApkFacts, type MeasuredFile, measureFile, publicKeyOf, readApk, signUpdate } from "./node.js";
import {
  type NoUpdate,
  type ReadOptions,
  readUpdate,
  type ReadUpdate,
  type RefusedManifest,
  type Update,
  type UpdateFile,
} from "./read.js";
import { type NewFile, type NewUpdate, writeUpdate } from "./write.js";

const HELP: string = `app-update make --app APP --url URL --file TARGET=PATH... [options]
    Measures the files and writes a manifest, after the same check as below.
app-update check --app APP --url URL [options] MANIFEST
    Says whether a manifest may go out.
app-update convert --app APP --url URL [options] MANIFEST
    Writes one of the older shapes as the rule's own.

  --app APP              The app's id or Android package name
  --url URL              Where apps read the manifest from
  --allow PREFIX         Where files may be downloaded from, in place of the manifest's own host. Repeat it for more
  --previous MANIFEST    The manifest this one replaces: the new one must be newer and signed by the same key
  --key FILE             A public Ed25519 key in PEM that a signed manifest may be signed with. Repeat it for more
  --output FILE          make, convert: where to write. Without it, stdout

make:
  --file TARGET=PATH     A file, such as windows-x64=out/Notes-1.4.0.exe. Repeat it for more
  --base PLACE           What stands before each file's name in its address, such as /download/1.4.0/. Without it the
                         files are beside the manifest
  --no-address           Leave the files' addresses out: apps open --page instead
  --version VERSION      Read from an APK when there is one
  --version-code NUMBER  Read from an APK when there is one
  --min-system TARGET=SYSTEM  The oldest system a file runs on. Read from an APK
  --signer TARGET=SHA256 The certificate a file must be signed with. An APK is held to it
  --channel NAME, --released TIME, --notes TEXT, --notes-file FILE, --notes-url URL, --page URL
  --sign-key FILE        A private Ed25519 key in PEM: writes the manifest in a signed envelope

check:
  --files DIRECTORY      Measure the files too: every file in the manifest must be there and fit
  --older                Take one of the older shapes as it is
  --json                 The answer as one JSON object

Exit codes: 0 it may go out, 1 it may not, 2 wrong usage or something could not be opened.
`;

type Flags = {
  readonly app?: string | undefined;
  readonly url?: string | undefined;
  readonly allow?: string[] | undefined;
  readonly previous?: string | undefined;
  readonly key?: string[] | undefined;
  readonly output?: string | undefined;
  readonly file?: string[] | undefined;
  readonly base?: string | undefined;
  readonly "no-address"?: boolean | undefined;
  readonly version?: string | undefined;
  readonly "version-code"?: string | undefined;
  readonly "min-system"?: string[] | undefined;
  readonly signer?: string[] | undefined;
  readonly channel?: string | undefined;
  readonly released?: string | undefined;
  readonly notes?: string | undefined;
  readonly "notes-file"?: string | undefined;
  readonly "notes-url"?: string | undefined;
  readonly page?: string | undefined;
  readonly "sign-key"?: string | undefined;
  readonly files?: string | undefined;
  readonly older?: boolean | undefined;
  readonly json?: boolean | undefined;
  readonly help?: boolean | undefined;
};

type CommandLine = {
  readonly values: Flags;
  readonly positionals: readonly string[];
};

type MadeFile = {
  readonly file: NewFile;
  readonly apk?: ApkFacts;
};

class UsageError extends Error {}

async function main(args: readonly string[]): Promise<number> {
  const { values, positionals }: CommandLine = parse(args);
  if (values.help === true) {
    process.stdout.write(HELP);
    return 0;
  }
  const [action, manifest, ...extra]: readonly string[] = positionals;
  if (action === undefined) throw new UsageError("say what to do");
  const options: ReadOptions = {
    app: required(values.app, "--app"),
    manifestUrl: required(values.url, "--url"),
    ...(values.allow === undefined ? {} : { allow: values.allow }),
  };
  const previous: Update | undefined =
    values.previous === undefined ? undefined : await readPrevious(values.previous, options, values);
  const judging: { readonly previous?: Update } = previous === undefined ? {} : { previous };
  if (action === "make") {
    if (manifest !== undefined) throw new UsageError(`make takes no ${manifest}: name files with --file`);
    const text: string = writeUpdate(await collect(values, options, previous));
    return publish(text, judgeUpdate(text, { ...options, ...judging }).problems, values);
  }
  if (!["check", "convert"].includes(action)) throw new UsageError(`no action called ${action}`);
  if (manifest === undefined || extra.length > 0) throw new UsageError(`${action} takes one manifest`);
  const opened: OpenedEnvelope | RefusedEnvelope = await open(manifest, values);
  if (opened.kind === "refused") {
    return report([{ rule: opened.rule, where: "", message: opened.message }], undefined, values);
  }
  if (action === "convert") {
    const text: string = writeUpdate(convert(readOrThrow(opened.text, options, manifest), options.app));
    return publish(text, judgeUpdate(text, { ...options, ...judging }).problems, values);
  }
  const isOlderShapeAllowed: boolean = values.older === true;
  const judged: Judgement = judgeUpdate(opened.text, { ...options, ...judging, isOlderShapeAllowed });
  const update: Update | undefined = judged.read.kind === "update" ? judged.read.update : undefined;
  const measured: readonly Problem[] =
    values.files === undefined || update === undefined ? [] : await fileProblems(update, values.files, options.app);
  return report([...judged.problems, ...measured], update, values);
}

function parse(args: readonly string[]): CommandLine {
  return parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      app: { type: "string" },
      url: { type: "string" },
      allow: { type: "string", multiple: true },
      previous: { type: "string" },
      key: { type: "string", multiple: true },
      output: { type: "string" },
      file: { type: "string", multiple: true },
      base: { type: "string" },
      "no-address": { type: "boolean" },
      version: { type: "string" },
      "version-code": { type: "string" },
      "min-system": { type: "string", multiple: true },
      signer: { type: "string", multiple: true },
      channel: { type: "string" },
      released: { type: "string" },
      notes: { type: "string" },
      "notes-file": { type: "string" },
      "notes-url": { type: "string" },
      page: { type: "string" },
      "sign-key": { type: "string" },
      files: { type: "string" },
      older: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
}

/** Measures every file, and takes what an APK says about itself over what was typed. */
async function collect(values: Flags, options: ReadOptions, previous: Update | undefined): Promise<NewUpdate> {
  const paths: ReadonlyMap<string, string> = byTarget(values.file, "--file");
  if (paths.size === 0 && values.page === undefined) throw new UsageError("name a --file, or a --page to open");
  const systems: ReadonlyMap<string, string> = byTarget(values["min-system"], "--min-system");
  const signers: ReadonlyMap<string, string> = byTarget(values.signer, "--signer");
  for (const target of [...systems.keys(), ...signers.keys()]) {
    if (!paths.has(target)) throw new UsageError(`there is no --file for ${target}`);
  }
  let made: MadeFile[] = [];
  for (const [target, path] of paths) {
    const name: string = basename(path);
    const apk: ApkFacts | undefined = isApk(target, name) ? await readApk(path) : undefined;
    const typed: string | undefined = signers.get(target)?.replaceAll(":", "").toLowerCase();
    const expected: string | undefined =
      typed ?? previous?.files.find((file: UpdateFile): boolean => file.target === target)?.signerSha256;
    if (apk !== undefined) holdApk(apk, path, options.app, expected);
    const minSystem: string | undefined = systems.get(target) ?? apk?.minSystem;
    const signerSha256: string | undefined = apk?.signerSha256 ?? typed;
    const measured: MeasuredFile = await measureFile(path);
    const file: NewFile = {
      target,
      name,
      ...(values["no-address"] === true ? {} : { url: `${values.base ?? ""}${name}` }),
      ...measured,
      ...(minSystem === undefined ? {} : { minSystem }),
      ...(signerSha256 === undefined ? {} : { signerSha256 }),
    };
    made.push(apk === undefined ? { file } : { file, apk });
  }
  const [apk, ...others]: readonly ApkFacts[] = made.flatMap((one: MadeFile): readonly ApkFacts[] =>
    one.apk === undefined ? [] : [one.apk],
  );
  const second: ApkFacts | undefined = others.find((one: ApkFacts): boolean => one.versionCode !== apk?.versionCode);
  if (second !== undefined) {
    throw new Error(`the APKs have version codes ${apk?.versionCode} and ${second.versionCode}, and a manifest has one`);
  }
  const typedCode: number | undefined =
    values["version-code"] === undefined ? undefined : wholeNumber(values["version-code"], "--version-code");
  if (apk !== undefined && typedCode !== undefined && typedCode !== apk.versionCode) {
    throw new Error(`the APK has version code ${apk.versionCode}, not ${typedCode}`);
  }
  const versionCode: number | undefined = apk?.versionCode ?? typedCode;
  const notesFile: string | undefined = values["notes-file"];
  const notes: string | undefined = notesFile === undefined ? values.notes : readFileSync(notesFile, "utf8").trim();
  return {
    app: options.app,
    ...(values.channel === undefined ? {} : { channel: values.channel }),
    version: required(values.version ?? apk?.versionName, "--version"),
    ...(versionCode === undefined ? {} : { versionCode }),
    released: values.released ?? new Date().toISOString(),
    ...(notes === undefined ? {} : { notes }),
    ...(values["notes-url"] === undefined ? {} : { notesUrl: values["notes-url"] }),
    ...(values.page === undefined ? {} : { page: values.page }),
    files: made.map(({ file }: MadeFile): NewFile => file),
  };
}

/** An Android file is held to its package, version code and signer whatever it is called, and so is every APK. */
function isApk(target: string, name: string): boolean {
  return target === "android" || name.toLowerCase().endsWith(".apk");
}

/** A valid signature by the wrong key is the mistake to catch: every installed copy would refuse the update. */
function holdApk(apk: ApkFacts, path: string, app: string, expected: string | undefined): void {
  if (apk.packageName !== app) throw new Error(`${path} is ${apk.packageName}, not ${app}`);
  if (apk.isDebuggable) throw new Error(`${path} is a debug build`);
  if (expected === undefined) {
    const found: string = `${path} is signed by ${apk.signerSha256}`;
    throw new Error(`${found}: if that is the release key, name it with --signer or give the --previous manifest`);
  }
  if (apk.signerSha256 !== expected) throw new Error(`${path} is signed by ${apk.signerSha256}, not ${expected}`);
}

function convert(update: Update, app: string): NewUpdate {
  return { ...update, app, released: update.released ?? new Date().toISOString() };
}

async function publish(text: string, problems: readonly Problem[], values: Flags): Promise<number> {
  if (problems.length > 0) return report(problems, undefined, values);
  const keyFile: string | undefined = values["sign-key"];
  const output: string = keyFile === undefined ? text : await signUpdate(text, readFileSync(keyFile, "utf8"));
  if (values.output === undefined) process.stdout.write(output);
  else replaceFile(values.output, output);
  return 0;
}

/** A server may be reading the old file, so the new one takes its place in one step. */
function replaceFile(path: string, text: string): void {
  const beside: string = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(beside, text, { flag: "wx" });
    renameSync(beside, path);
  } finally {
    rmSync(beside, { force: true });
  }
}

async function fileProblems(update: Update, directory: string, app: string): Promise<readonly Problem[]> {
  if (update.files.length === 0) return [{ rule: "no-files", where: "files", message: "there is no file to measure" }];
  let problems: Problem[] = [];
  for (const file of update.files) {
    const path: string = join(directory, file.name);
    const where: string = file.name;
    if (!existsSync(path)) {
      problems.push({ rule: "file-missing", where, message: `not in ${directory}` });
      continue;
    }
    const measured: MeasuredFile = await measureFile(path);
    if (measured.size !== file.size) {
      problems.push({ rule: "file-size", where, message: `is ${measured.size} bytes, not ${file.size}` });
    } else if (measured.sha256 !== file.sha256) {
      problems.push({ rule: "file-hash", where, message: `has SHA-256 ${measured.sha256}, not ${file.sha256}` });
    } else if (isApk(file.target, file.name)) {
      problems.push(...apkProblems(await readApk(path), update, file, app));
    }
  }
  return problems;
}

function apkProblems(apk: ApkFacts, update: Update, file: UpdateFile, app: string): readonly Problem[] {
  const where: string = file.name;
  let problems: Problem[] = [];
  if (apk.packageName !== app) problems.push({ rule: "file-app", where, message: `is ${apk.packageName}` });
  if (apk.isDebuggable) problems.push({ rule: "file-debug", where, message: "is a debug build" });
  if (update.versionCode !== undefined && apk.versionCode !== update.versionCode) {
    const message: string = `has version code ${apk.versionCode}, not ${update.versionCode}`;
    problems.push({ rule: "file-version", where, message });
  }
  if (file.signerSha256 !== undefined && apk.signerSha256 !== file.signerSha256) {
    problems.push({ rule: "file-signer", where, message: `is signed by ${apk.signerSha256}` });
  }
  return problems;
}

/** A plain manifest as it is, or what is in a signed one. */
async function open(path: string, values: Flags): Promise<OpenedEnvelope | RefusedEnvelope> {
  const text: string = readFileSync(path, "utf8");
  const keys: readonly string[] = values.key ?? [];
  // With a key named, a manifest that is not signed is refused: leaving the signature off must not get past the check.
  if (keys.length === 0) return { kind: "opened", text, keyId: "" };
  return openEnvelope(
    text,
    keys.map((file: string): { publicKey: string } => ({ publicKey: publicKeyOf(readFileSync(file, "utf8")) })),
  );
}

async function readPrevious(path: string, options: ReadOptions, values: Flags): Promise<Update> {
  const opened: OpenedEnvelope | RefusedEnvelope = await open(path, values);
  if (opened.kind === "refused") throw new Error(`${path}: ${opened.message}`);
  return readOrThrow(opened.text, options, path);
}

function readOrThrow(text: string, options: ReadOptions, path: string): Update {
  const read: ReadUpdate | NoUpdate | RefusedManifest = readUpdate(text, options);
  if (read.kind === "update") return read.update;
  const reason: string = read.kind === "none" ? `nothing in it for ${options.app}` : `${read.where} ${read.message}`;
  throw new Error(`${path}: ${reason.trim()}`);
}

function report(problems: readonly Problem[], update: Update | undefined, values: Flags): number {
  if (values.json === true) {
    process.stdout.write(`${JSON.stringify({ ok: problems.length === 0, problems, update })}\n`);
  } else {
    for (const { rule, where, message } of problems) {
      process.stdout.write(`${where === "" ? "" : `${where}: `}${rule}: ${message}\n`);
    }
    const count: string = problems.length === 1 ? "1 problem" : `${problems.length} problems`;
    const what: string = update === undefined ? "" : `, ${values.app} ${update.version}`;
    process.stdout.write(`app-update: ${problems.length === 0 ? "ok" : count}${what}\n`);
  }
  return problems.length === 0 ? 0 : 1;
}

function byTarget(pairs: readonly string[] | undefined, option: string): ReadonlyMap<string, string> {
  let values: Map<string, string> = new Map();
  for (const pair of pairs ?? []) {
    const cut: number = pair.indexOf("=");
    const target: string = pair.slice(0, Math.max(cut, 0));
    if (target === "" || cut === pair.length - 1) throw new UsageError(`${option} is TARGET=VALUE, not ${pair}`);
    if (values.has(target)) throw new UsageError(`${option} names ${target} twice`);
    values.set(target, pair.slice(cut + 1));
  }
  return values;
}

function required(value: string | undefined, option: string): string {
  if (value === undefined || value === "") throw new UsageError(`${option} is needed`);
  return value;
}

function wholeNumber(value: string, option: string): number {
  if (!/^[1-9]\d{0,9}$/.test(value)) throw new UsageError(`${option} is a whole number, not ${value}`);
  return Number(value);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error: unknown) {
  if (!(error instanceof Error)) throw error;
  const isUsage: boolean = error instanceof UsageError || error.message.startsWith("Unknown option");
  process.stderr.write(`app-update: ${error.message}${isUsage ? ". See app-update --help" : ""}\n`);
  process.exitCode = 2;
}
