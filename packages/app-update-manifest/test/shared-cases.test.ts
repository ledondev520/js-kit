import { Ajv2020, type ValidateFunction } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import {
  compareSystems,
  compareVersions,
  type Decision,
  decideUpdate,
  isCheckDue,
  isVersion,
  judgeUpdate,
  type Judgement,
  MAX_MANIFEST_BYTES,
  type ReadOptions,
  readUpdate,
} from "../src/index.js";
import {
  answerOf,
  type DecisionCase,
  type Json,
  type ManifestCase,
  readCases,
  readJson,
  snakeFile,
  textOf,
  updateOf,
  type VersionCases,
} from "./cases.js";

describe("reading a manifest", (): void => {
  const validate: ValidateFunction = new Ajv2020({ strictTypes: false, strictRequired: false }).compile(
    readJson("schema/app-update-1.schema.json"),
  );
  for (const one of readCases("manifests") as readonly ManifestCase[]) {
    it(one.name, (): void => {
      const options: ReadOptions = {
        app: one.app,
        manifestUrl: one.manifest_url,
        ...(one.allow === undefined ? {} : { allow: one.allow }),
        ...(one.max_file_bytes === undefined ? {} : { maxFileBytes: one.max_file_bytes }),
      };
      expect(answerOf(readUpdate(textOf(one), options))).toEqual(one.expect);
      if (one.fits_json_schema !== undefined) expect(validate(one.manifest)).toBe(one.fits_json_schema);
      // What the schema and the reader both take, the check before a release takes too.
      const judged: Judgement = judgeUpdate(textOf(one), options);
      if (one.fits_json_schema === true && one.expect["kind"] === "update") expect(judged.problems).toEqual([]);
      if (one.fits_json_schema === false) expect(judged.problems).not.toEqual([]);
    });
  }

  it("refuses a manifest past the limit, counted in bytes", (): void => {
    const options: ReadOptions = { app: "a", manifestUrl: "https://example.com/u.json" };
    const accents: string = JSON.stringify({ version: "1.0.0", notes: "é".repeat(MAX_MANIFEST_BYTES / 2) });
    expect(accents.length).toBeLessThan(MAX_MANIFEST_BYTES);
    expect(readUpdate(accents, options)).toMatchObject({ kind: "refused", rule: "too-large" });
  });

  it("throws when the app's own options are wrong", (): void => {
    expect((): unknown => readUpdate("{}", { app: "a", manifestUrl: "http://example.com/u.json" })).toThrow("https");
    const allow: readonly string[] = ["https://example.com"];
    expect((): unknown => readUpdate("{}", { app: "a", manifestUrl: "https://example.com/u", allow })).toThrow("/");
  });
});

describe("comparing versions", (): void => {
  const cases: VersionCases = readJson("cases/versions.json") as Json & VersionCases;
  it("puts every pair in order", (): void => {
    expect(cases.oldest_first.length).toBeGreaterThan(10);
    for (const [index, left] of cases.oldest_first.entries()) {
      for (const [other, right] of cases.oldest_first.entries()) {
        expect([left, right, compareVersions(left, right)]).toEqual([left, right, Math.sign(index - other)]);
      }
    }
    for (const [left, right] of cases.equal) expect([left, right, compareVersions(left, right)]).toEqual([left, right, 0]);
  });
  it("refuses what is not a version", (): void => {
    for (const text of cases.not_versions) expect([text, isVersion(text)]).toEqual([text, false]);
    expect((): unknown => compareVersions("1.0.0", "1.0")).toThrow("not a version: 1.0");
  });
  it("puts systems in order", (): void => {
    for (const [index, left] of cases.systems_oldest_first.entries()) {
      for (const [other, right] of cases.systems_oldest_first.entries()) {
        expect([left, right, compareSystems(left, right)]).toEqual([left, right, Math.sign(index - other)]);
      }
    }
    for (const [left, right] of cases.systems_equal) expect(compareSystems(left, right)).toBe(0);
  });
});

describe("deciding", (): void => {
  for (const one of readCases("decisions") as readonly DecisionCase[]) {
    it(one.name, (): void => {
      const { version_code: versionCode, ...installed }: Json = one.installed;
      const decision: Decision = decideUpdate(updateOf(one.update), {
        ...(installed as DecisionCase["installed"]),
        ...(typeof versionCode === "number" ? { versionCode } : {}),
      });
      const answer: Json =
        decision.kind === "system-too-old"
          ? { kind: decision.kind, min_system: decision.minSystem }
          : decision.kind === "offer" && decision.file !== undefined
            ? { ...decision, file: snakeFile(decision.file) }
            : decision;
      expect(answer).toEqual(one.expect);
    });
  }

  it("asks again after the interval, the first time, and when the clock went back", (): void => {
    const day: number = 86_400_000;
    expect(isCheckDue(undefined, 5, day)).toBe(true);
    expect(isCheckDue(1000, 1000 + day - 1, day)).toBe(false);
    expect(isCheckDue(1000, 1000 + day, day)).toBe(true);
    expect(isCheckDue(1000, 999, day)).toBe(true);
  });
});
