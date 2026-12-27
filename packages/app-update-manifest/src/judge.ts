// The check before a manifest goes out: stricter than a reader, and it can hold the new one against the one it replaces.
import {
  type NoUpdate,
  type ReadOptions,
  readUpdate,
  type ReadUpdate,
  type RefusedManifest,
  type Update,
  type UpdateFile,
} from "./read.js";
import { compareVersions, isVersion } from "./versions.js";

export type Problem = {
  /** A short name for the rule that was broken, the same in every release. */
  readonly rule: string;
  readonly where: string;
  readonly message: string;
};

export type JudgeOptions = ReadOptions & {
  /** The manifest that this one replaces, already read. */
  readonly previous?: Update;
  /** Judge one of the older shapes without calling its age a problem. */
  readonly isOlderShapeAllowed?: boolean;
};

export type Judgement = {
  readonly read: ReadUpdate | NoUpdate | RefusedManifest;
  /** Empty when it may go out. */
  readonly problems: readonly Problem[];
};

const ROOT_FIELDS: readonly string[] = [
  ...["format", "app", "channel", "version", "version_code", "released", "notes", "notes_url", "page", "files"],
];
const FILE_FIELDS: readonly string[] = ["target", "name", "url", "size", "sha256", "min_system", "signer_sha256"];

export function judgeUpdate(text: string, options: JudgeOptions): Judgement {
  const read: ReadUpdate | NoUpdate | RefusedManifest = readUpdate(text, options);
  switch (read.kind) {
    case "none":
      return { read, problems: [{ rule: "none", where: "", message: `nothing in it for ${options.app}` }] };
    case "refused":
      return { read, problems: [{ rule: read.rule, where: read.where, message: read.message }] };
    case "update": {
      const { update }: ReadUpdate = read;
      const form: readonly Problem[] =
        update.shape === "app-update"
          ? formProblems(JSON.parse(text))
          : options.isOlderShapeAllowed === true
            ? []
            : [{ rule: "older-shape", where: "", message: `the ${update.shape} shape, not the rule's own` }];
      const previous: readonly Problem[] =
        options.previous === undefined ? [] : previousProblems(update, options.previous);
      return { read, problems: [...form, ...androidProblems(update), ...previous] };
    }
    default:
      return assertNever(read);
  }
}

/** What a reader forgives and a writer should not do. */
function formProblems(root: unknown): readonly Problem[] {
  const files: unknown = isFields(root) ? root["files"] : undefined;
  const places: readonly (readonly [string, unknown, readonly string[]])[] = [
    ["", root, ROOT_FIELDS],
    ...(Array.isArray(files) ? files : []).map(
      (file: unknown, index: number): readonly [string, unknown, readonly string[]] => [
        `files[${index}].`,
        file,
        FILE_FIELDS,
      ],
    ),
  ];
  let problems: Problem[] = [];
  for (const [path, fields, known] of places) {
    if (!isFields(fields)) continue;
    for (const [name, value] of Object.entries(fields)) {
      const where: string = `${path}${name}`;
      if (!known.includes(name)) problems.push({ rule: "unknown-field", where, message: "not a field of the rule" });
      if (name.endsWith("sha256") && !/^[0-9a-f]{64}$/.test(String(value))) {
        problems.push({ rule: "digest-form", where, message: "write a SHA-256 in small letters with no colons" });
      }
    }
    if (path === "" && fields["released"] === undefined) {
      problems.push({ rule: "released", where: "released", message: "say when it was released" });
    }
  }
  return problems;
}

/** Android compares version codes and refuses a file signed with another key, so both belong in the manifest. */
function androidProblems(update: Update): readonly Problem[] {
  const file: UpdateFile | undefined = update.files.find(({ target }: UpdateFile): boolean => target === "android");
  if (file === undefined || update.shape === "files-map") return [];
  let problems: Problem[] = [];
  if (update.versionCode === undefined) {
    problems.push({ rule: "version-code", where: "version_code", message: "an Android file needs a version code" });
  }
  if (file.signerSha256 === undefined && update.shape === "app-update") {
    problems.push({ rule: "signer", where: "files", message: "an Android file needs the signer's certificate" });
  }
  return problems;
}

function previousProblems(update: Update, previous: Update): readonly Problem[] {
  let problems: Problem[] = [];
  if (update.versionCode !== undefined && previous.versionCode !== undefined) {
    if (update.versionCode <= previous.versionCode) {
      const message: string = `version code ${update.versionCode} is not above ${previous.versionCode}`;
      problems.push({ rule: "not-newer", where: "version_code", message });
    }
  }
  if (isVersion(update.version) && isVersion(previous.version)) {
    if (compareVersions(update.version, previous.version) <= 0) {
      const message: string = `${update.version} is not newer than ${previous.version}`;
      problems.push({ rule: "not-newer", where: "version", message });
    }
  }
  for (const file of update.files) {
    const before: UpdateFile | undefined = previous.files.find((old: UpdateFile): boolean => old.target === file.target);
    if (before === undefined) continue;
    if (before.signerSha256 !== undefined && before.signerSha256 !== file.signerSha256) {
      const message: string = `${file.target} was signed by ${before.signerSha256}, and installed copies expect that`;
      problems.push({ rule: "signer-changed", where: "files", message });
    }
  }
  for (const { target } of previous.files) {
    if (update.files.some((file: UpdateFile): boolean => file.target === target)) continue;
    problems.push({ rule: "target-gone", where: "files", message: `the last release had a file for ${target}` });
  }
  return problems;
}

/** Reached only when a new kind of value has no case of its own, which the compiler reports. */
export function assertNever(value: never): never {
  throw new Error(`not handled: ${JSON.stringify(value)}`);
}

function isFields(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
