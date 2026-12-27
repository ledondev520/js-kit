// The shared cases, checked for shape before a test relies on them.
import { readFileSync } from "node:fs";
import { assertNever } from "../src/judge.js";
import type { NoUpdate, ReadUpdate, RefusedManifest, Update, UpdateFile } from "../src/index.js";

export type Json = Readonly<Record<string, unknown>>;

export type ManifestCase = {
  readonly name: string;
  readonly app: string;
  readonly manifest_url: string;
  readonly allow?: readonly string[];
  readonly max_file_bytes?: number;
  readonly text?: string;
  readonly manifest?: unknown;
  readonly expect: Json;
  readonly fits_json_schema?: boolean;
};

export type VersionCases = {
  readonly oldest_first: readonly string[];
  readonly equal: readonly (readonly [string, string])[];
  readonly not_versions: readonly string[];
  readonly systems_oldest_first: readonly string[];
  readonly systems_equal: readonly (readonly [string, string])[];
};

export type DecisionCase = {
  readonly name: string;
  readonly update: Json;
  readonly installed: Json & { readonly version: string; readonly targets: readonly string[] };
  readonly expect: Json;
};

export function readJson(path: string): Json {
  const value: unknown = JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
  if (!isJson(value)) throw new Error(`${path} is not an object`);
  return value;
}

/** The cases of one file. They are our own, so a test names their type and compares every field it relies on. */
export function readCases(name: string): readonly Json[] {
  const cases: unknown = readJson(`cases/${name}.json`)["cases"];
  if (!Array.isArray(cases) || cases.length === 0 || !cases.every(isJson)) throw new Error(`no cases in ${name}.json`);
  return cases;
}

export function textOf(one: ManifestCase): string {
  return one.text ?? JSON.stringify(one.manifest);
}

/** A reader's answer in the field names of the cases. */
export function answerOf(read: ReadUpdate | NoUpdate | RefusedManifest): Json {
  switch (read.kind) {
    case "none":
      return { kind: "none" };
    case "refused":
      return { kind: "refused", rule: read.rule, where: read.where };
    case "update":
      return { kind: "update", update: withoutBlanks(snakeUpdate(read.update)) };
    default:
      return assertNever(read);
  }
}

export function snakeFile(file: UpdateFile): Json {
  const { minSystem, signerSha256, ...rest }: UpdateFile = file;
  return withoutBlanks({ ...rest, min_system: minSystem, signer_sha256: signerSha256 });
}

/** The other way: an update of the cases as the package has it. */
export function updateOf(json: Json): Update {
  const names: Readonly<Record<string, string>> = {
    version_code: "versionCode",
    notes_url: "notesUrl",
    min_system: "minSystem",
    signer_sha256: "signerSha256",
  };
  return JSON.parse(JSON.stringify(json), (_name: string, value: unknown): unknown =>
    isJson(value)
      ? Object.fromEntries(Object.entries(value).map(([name, item]: [string, unknown]): [string, unknown] => [names[name] ?? name, item]))
      : value,
  );
}

export function isJson(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function snakeUpdate(update: Update): Json {
  const { versionCode, notesUrl, files, ...rest }: Update = update;
  return { ...rest, version_code: versionCode, notes_url: notesUrl, files: files.map(snakeFile) };
}

function withoutBlanks(fields: Json): Json {
  return Object.fromEntries(Object.entries(fields).filter(([, value]: [string, unknown]): boolean => value !== undefined));
}
