// The shared cases, checked for shape before a test relies on them.
import { readFileSync } from "node:fs";

export type Json = Readonly<Record<string, unknown>>;

export type StreamCase = {
  readonly name: string;
  readonly schema: string | null;
  readonly contract?: string;
  readonly format?: "hello" | "api-version";
  readonly lines: readonly string[];
  readonly exit_code?: number;
  readonly end: Json;
  readonly events: number;
  readonly problems: readonly Json[];
  readonly fits_json_schema: boolean;
};

export type CapabilitiesCase = {
  readonly name: string;
  readonly schema: string;
  readonly contract?: string;
  readonly text: string;
  readonly features?: readonly string[];
  readonly refused?: boolean;
  readonly fits_json_schema: boolean;
};

export type WriterCall = Json & {
  readonly call: "emit" | "stage" | "progress" | "warning" | "result" | "error" | "cancelled";
};

export type WriterCase = {
  readonly name: string;
  readonly clock_ms: readonly number[];
  readonly calls: readonly WriterCall[];
  readonly lines: readonly Json[];
};

/** The cases of one file. They are our own, so a test names their type and compares every field it relies on. */
export function readCases(name: string): readonly Json[] {
  const file: unknown = JSON.parse(readFileSync(new URL(`../cases/${name}.json`, import.meta.url), "utf8"));
  const cases: unknown = isJson(file) ? file["cases"] : undefined;
  if (!Array.isArray(cases) || cases.length === 0 || !cases.every(isJson)) throw new Error(`no cases in ${name}.json`);
  return cases;
}

export function readSchema(name: string): Json {
  const url: URL = new URL(`../schema/${name}.schema.json`, import.meta.url);
  const schema: unknown = JSON.parse(readFileSync(url, "utf8"));
  if (!isJson(schema)) throw new Error(`${name}.schema.json is not an object`);
  return schema;
}

export function isJson(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
