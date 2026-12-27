// Reading a manifest: the rule's own shape, and the five that were in use before it. Every shape is first turned into
// the same loose record, and one place then checks it.
import { fileAddress, isPage, originOf } from "./address.js";
import { isSystem, isVersion } from "./versions.js";

/** A manifest is a few kilobytes. Anything past this is not one. */
export const MAX_MANIFEST_BYTES: number = 256 * 1024;
export const FORMAT: string = "app-update/1";
/** The highest version code Android takes. */
export const MAX_VERSION_CODE: number = 2_100_000_000;

/** `app-update` is the rule. The README describes the others. */
export type Shape = "app-update" | "files-map" | "apps-map" | "hub-release" | "feed-release" | "product-release";

export type UpdateFile = {
  /** Which computer or phone it is for, such as `android` or `windows-x64`. */
  readonly target: string;
  readonly name: string;
  /** The full address, already held against what the app allows. Left out when only a page is offered. */
  readonly url?: string;
  readonly size: number;
  /** 64 small-letter hex digits. */
  readonly sha256: string;
  /** The oldest system it runs on, as that system counts: an Android API level, `13.0`, `10.0.19041`. */
  readonly minSystem?: string;
  /** SHA-256 of the certificate the file is signed with: 64 small-letter hex digits. */
  readonly signerSha256?: string;
};

export type Update = {
  readonly shape: Shape;
  readonly app?: string;
  readonly channel?: string;
  /** A semantic version in the rule's own shape. The older Android shapes may say anything. */
  readonly version: string;
  /** Android's own number for the build. */
  readonly versionCode?: number;
  readonly released?: string;
  readonly notes?: string;
  readonly notesUrl?: string;
  /** A page a person can open to get the new version. */
  readonly page?: string;
  readonly files: readonly UpdateFile[];
};

export type RefusedRule =
  | "too-large"
  | "not-json"
  | "format"
  | "signed"
  | "unknown-shape"
  | "app"
  | "field"
  | "address"
  | "twice";

export type ReadUpdate = {
  readonly kind: "update";
  readonly update: Update;
};

/** The manifest is fine and has nothing for this app. */
export type NoUpdate = {
  readonly kind: "none";
};

export type RefusedManifest = {
  readonly kind: "refused";
  readonly rule: RefusedRule;
  /** The field, by the name it has in the file, such as `files[0].sha256`. Empty for the file as a whole. */
  readonly where: string;
  readonly message: string;
};

export type ReadOptions = {
  /** The app that asks: its id or Android package name. A manifest that names another app is refused. */
  readonly app: string;
  /** Where the manifest was read from. Files are looked for on the same host. */
  readonly manifestUrl: string;
  /** Beginnings an address may have, each ending in `/`, in place of the manifest's own host. */
  readonly allow?: readonly string[];
  /** The largest file the app would download, in bytes. Default 4 GiB. */
  readonly maxFileBytes?: number;
};

type Fields = Readonly<Record<string, unknown>>;

/** A value and where it stood in the file. */
type Field = {
  readonly where: string;
  readonly value: unknown;
};

type LooseFile = {
  readonly where: string;
  readonly target: Field;
  readonly name?: Field;
  readonly url?: Field;
  readonly size: Field;
  readonly sha256: Field;
  readonly minSystem?: Field;
  readonly signerSha256?: Field;
};

type LooseUpdate = {
  readonly shape: Shape;
  readonly apps: readonly Field[];
  readonly channel?: Field;
  readonly version: Field;
  readonly versionCode?: Field;
  readonly released?: Field;
  readonly notes?: Field;
  readonly notesUrl?: Field;
  readonly page?: Field;
  readonly files: readonly LooseFile[];
};

class Refusal extends Error {
  readonly rule: RefusedRule;
  readonly where: string;

  constructor(rule: RefusedRule, where: string, message: string) {
    super(message);
    this.rule = rule;
    this.where = where;
  }
}

const MAX_FILE_BYTES: number = 4 * 1024 ** 3;
const MOST_FILES: number = 64;
const DEEPEST: number = 64;

/** Never throws for what the manifest holds. Throws when `options` are wrong, because those are the app's own. */
export function readUpdate(text: string, options: ReadOptions): ReadUpdate | NoUpdate | RefusedManifest {
  const allowed: readonly string[] = options.allow ?? [originOf(options.manifestUrl)];
  const badPrefix: string | undefined = allowed.find((prefix: string): boolean => !prefix.endsWith("/"));
  if (badPrefix !== undefined) throw new Error(`an allowed address ends in /, and this does not: ${badPrefix}`);
  try {
    const loose: LooseUpdate | undefined = loosen(parseObject(text), options.app);
    if (loose === undefined) return { kind: "none" };
    return { kind: "update", update: check(loose, options, allowed) };
  } catch (error: unknown) {
    if (!(error instanceof Refusal)) throw error;
    return { kind: "refused", rule: error.rule, where: error.where, message: error.message };
  }
}

function parseObject(text: string): Fields {
  if (text.length > MAX_MANIFEST_BYTES || new TextEncoder().encode(text).length > MAX_MANIFEST_BYTES) {
    throw new Refusal("too-large", "", `over ${MAX_MANIFEST_BYTES} bytes`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Refusal("not-json", "", "not JSON");
  }
  if (!isPlainJson(value, 1)) throw new Refusal("not-json", "", "JSON that some readers do not take");
  if (!isFields(value)) throw new Refusal("not-json", "", "not a JSON object");
  return value;
}

/**
 * JSON that every language reads the same: no number past what a double holds, no half of a character such as `\ud800`,
 * and nothing nested more than 64 deep.
 */
function isPlainJson(value: unknown, depth: number): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return !/\p{Surrogate}/u.test(value);
  if (typeof value !== "object" || value === null) return true;
  if (depth > DEEPEST) return false;
  return Object.entries(value).every(
    ([name, item]: [string, unknown]): boolean => isPlainJson(name, depth) && isPlainJson(item, depth + 1),
  );
}

/** Tells the shapes apart by the fields that only one of them has. */
function loosen(root: Fields, app: string): LooseUpdate | undefined {
  const format: unknown = root["format"];
  if (format !== undefined) {
    if (format === FORMAT) return fromRule(root);
    if (typeof format === "string" && /^[a-z0-9-]+-envelope\/[0-9]+$/.test(format)) {
      throw new Refusal("signed", "format", "a signed envelope: open it first, with the keys the app trusts");
    }
    if (typeof format === "string" && /^[a-z0-9-]+-release\/1$/.test(format)) return fromProductRelease(root);
    throw new Refusal("format", "format", `format ${JSON.stringify(format)}, and this reader knows ${FORMAT}`);
  }
  if (root["apps"] !== undefined) return fromAppsMap(root, app);
  if (root["version_code"] !== undefined) return fromHubRelease(root);
  if (root["versionCode"] !== undefined) return fromFeedRelease(root);
  if (root["version"] !== undefined) return fromFilesMap(root);
  throw new Refusal("unknown-shape", "", "none of the known shapes");
}

function at(fields: Fields, name: string, path: string = ""): Field {
  return { where: path === "" ? name : `${path}.${name}`, value: fields[name] };
}

function fromRule(root: Fields): LooseUpdate {
  return {
    shape: "app-update",
    apps: [at(root, "app")],
    channel: at(root, "channel"),
    version: at(root, "version"),
    versionCode: at(root, "version_code"),
    released: at(root, "released"),
    notes: at(root, "notes"),
    notesUrl: at(root, "notes_url"),
    page: at(root, "page"),
    files: listOf(at(root, "files")).map(({ where, value }: Field): LooseFile => {
      const file: Fields = fieldsOf({ where, value });
      return {
        where,
        target: at(file, "target", where),
        name: at(file, "name", where),
        url: at(file, "url", where),
        size: at(file, "size", where),
        sha256: at(file, "sha256", where),
        minSystem: at(file, "min_system", where),
        signerSha256: at(file, "signer_sha256", where),
      };
    }),
  };
}

/** `{version, released, notes, download, files: {target: {name, sha256, size}}}`: a notice, and a page to go to. */
function fromFilesMap(root: Fields): LooseUpdate {
  const notes: Field = at(root, "notes");
  const isLink: boolean = typeof notes.value === "string" && isPage(notes.value);
  const files: Fields = root["files"] === undefined ? {} : fieldsOf(at(root, "files"));
  // Not every language keeps the order of the file, so the targets are taken by name.
  const targets: readonly string[] = Object.keys(files).sort();
  return {
    shape: "files-map",
    apps: [],
    version: at(root, "version"),
    released: at(root, "released"),
    ...(isLink ? { notesUrl: notes } : { notes }),
    page: at(root, "download"),
    files: targets.map((target: string): LooseFile => {
      const where: string = `files.${target}`;
      const file: Fields = fieldsOf({ where, value: files[target] });
      return {
        where,
        target: { where, value: target },
        name: at(file, "name", where),
        size: at(file, "size", where),
        sha256: at(file, "sha256", where),
      };
    }),
  };
}

/** `{schemaVersion, apps: {package: {versionCode, versionName, url, sha256, sizeBytes}}}`: several apps in one file. */
function fromAppsMap(root: Fields, app: string): LooseUpdate | undefined {
  if (root["schemaVersion"] !== 1) throw new Refusal("format", "schemaVersion", "schemaVersion is not 1");
  const apps: Fields = fieldsOf(at(root, "apps"));
  if (!Object.hasOwn(apps, app)) return undefined;
  const where: string = `apps.${app}`;
  const entry: Fields = fieldsOf({ where, value: apps[app] });
  return {
    shape: "apps-map",
    apps: [{ where, value: app }],
    version: at(entry, "versionName", where),
    versionCode: at(entry, "versionCode", where),
    files: [androidFile(entry, where, { url: "url", size: "sizeBytes" })],
  };
}

/** `{version_code, version_name, sha256, size, url, published_at}`: one app. */
function fromHubRelease(root: Fields): LooseUpdate {
  return {
    shape: "hub-release",
    apps: [],
    version: at(root, "version_name"),
    versionCode: at(root, "version_code"),
    released: at(root, "published_at"),
    files: [androidFile(root, "", { url: "url", size: "size" })],
  };
}

/** `{versionCode, versionName, size, sha256, notes, downloadPath}`, with `certSha256` and more in the stored copy. */
function fromFeedRelease(root: Fields): LooseUpdate {
  const names: readonly Field[] = [at(root, "appId"), at(root, "packageName")];
  return {
    shape: "feed-release",
    apps: names.filter((name: Field): boolean => name.value !== undefined),
    version: at(root, "versionName"),
    versionCode: at(root, "versionCode"),
    released: at(root, "publishedAt"),
    notes: at(root, "notes"),
    files: [
      {
        ...androidFile(root, "", { url: "downloadPath", size: "size" }),
        signerSha256: at(root, "certSha256"),
      },
    ],
  };
}

function androidFile(
  fields: Fields,
  path: string,
  names: { readonly url: string; readonly size: string },
): LooseFile {
  return {
    where: path,
    target: { where: path, value: "android" },
    url: at(fields, names.url, path),
    size: at(fields, names.size, path),
    sha256: at(fields, "sha256", path),
  };
}

/** `{format: "NAME-release/1", product, channel, version, published_at, artifacts: [{target, kind, file, ...}]}`. */
function fromProductRelease(root: Fields): LooseUpdate {
  return {
    shape: "product-release",
    apps: [at(root, "product")],
    channel: at(root, "channel"),
    version: at(root, "version"),
    released: at(root, "published_at"),
    files: listOf(at(root, "artifacts")).map(({ where, value }: Field): LooseFile => {
      const file: Fields = fieldsOf({ where, value });
      const system: string = wordOf(file["target"]).replace(/^win32-/, "windows-").replace(/^darwin-/, "macos-");
      const kind: string = wordOf(file["kind"]).split("-").at(-1) ?? "";
      return {
        where,
        target: { where: `${where}.target`, value: `${system}-${kind}` },
        name: at(file, "file", where),
        size: at(file, "size", where),
        sha256: at(file, "sha256", where),
      };
    }),
  };
}

/** A missing word leaves a blank in the target, which is then refused. */
function wordOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function check(loose: LooseUpdate, options: ReadOptions, allowed: readonly string[]): Update {
  const isRule: boolean = loose.shape === "app-update";
  const app: string | undefined = checkApp(loose, options.app);
  const hasCode: boolean = ["apps-map", "hub-release", "feed-release"].includes(loose.shape);
  const version: string = textOf(loose.version);
  if (!hasCode && !isVersion(version)) refuseField(loose.version, "is not a version like 1.2.3");
  const versionCode: number | undefined = hasCode
    ? wholeOf(loose.versionCode ?? loose.version, MAX_VERSION_CODE)
    : optional(loose.versionCode, (field: Field): number => wholeOf(field, MAX_VERSION_CODE));
  const channel: string | undefined = optional(loose.channel, textOf);
  const released: string | undefined = optional(loose.released, textOf);
  const isDate: boolean = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z)?$/.test(released ?? "2026-01-01");
  if (isRule && !isDate) refuseField(loose.released, "is not a date, or a time that ends in Z");
  const notes: string | undefined = optional(loose.notes, anyTextOf);
  const notesUrl: string | undefined = optional(loose.notesUrl, pageOf);
  const page: string | undefined = optional(loose.page, pageOf);
  if (loose.files.length > MOST_FILES) throw new Refusal("field", "files", `more than ${MOST_FILES} files`);
  const files: readonly UpdateFile[] = loose.files.map((file: LooseFile): UpdateFile => {
    const checked: UpdateFile = checkFile(file, options, allowed);
    if (isRule && checked.url === undefined && page === undefined) {
      throw new Refusal("field", file.where, "has no url, and the manifest has no page to go to instead");
    }
    return checked;
  });
  if (isRule && files.length === 0 && page === undefined) throw new Refusal("field", "files", "no files and no page");
  for (const [index, file] of files.entries()) {
    if (files.findIndex((other: UpdateFile): boolean => other.target === file.target) !== index) {
      throw new Refusal("twice", loose.files[index]?.target.where ?? "", `two files for ${file.target}`);
    }
  }
  return {
    shape: loose.shape,
    ...(app === undefined ? {} : { app }),
    ...(channel === undefined ? {} : { channel }),
    version,
    ...(versionCode === undefined ? {} : { versionCode }),
    ...(released === undefined ? {} : { released }),
    ...(notes === undefined || notes === "" ? {} : { notes }),
    ...(notesUrl === undefined ? {} : { notesUrl }),
    ...(page === undefined ? {} : { page }),
    files,
  };
}

/** A shape that names its app has to name the one that asks. Two of them give an id and a package name: either will do. */
function checkApp(loose: LooseUpdate, app: string): string | undefined {
  if (loose.apps.length === 0) return undefined;
  const names: readonly string[] = loose.apps.map(textOf);
  if (!names.includes(app)) {
    throw new Refusal("app", loose.apps[0]?.where ?? "", `for ${names.join(", ")}, not ${app}`);
  }
  return app;
}

function checkFile(file: LooseFile, options: ReadOptions, allowed: readonly string[]): UpdateFile {
  const target: string = textOf(file.target);
  if (!/^[a-z0-9_]+(-[a-z0-9_]+)*$/.test(target)) refuseField(file.target, "is not a target like windows-x64");
  const place: string | undefined = optional(file.url, textOf);
  const url: string | undefined =
    place === undefined ? undefined : fileAddress(place, options.manifestUrl, allowed);
  if (place !== undefined && url === undefined) {
    throw new Refusal("address", file.url?.where ?? "", "not an address this app downloads from");
  }
  const isUrlRequired: boolean = file.name === undefined;
  if (isUrlRequired && url === undefined) refuseField(file.url, "is required");
  const name: string = file.name === undefined ? (url?.split("/").at(-1) ?? "") : textOf(file.name);
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(name) || name.includes("..")) {
    refuseField(file.name ?? file.url, "is not a plain file name");
  }
  const minSystem: string | undefined = optional(file.minSystem, textOf);
  if (minSystem !== undefined && !isSystem(minSystem)) refuseField(file.minSystem, "is not a system like 26 or 10.0.1");
  const signerSha256: string | undefined = optional(file.signerSha256, digestOf);
  return {
    target,
    name,
    ...(url === undefined ? {} : { url }),
    size: wholeOf(file.size, options.maxFileBytes ?? MAX_FILE_BYTES),
    sha256: digestOf(file.sha256),
    ...(minSystem === undefined ? {} : { minSystem }),
    ...(signerSha256 === undefined ? {} : { signerSha256 }),
  };
}

function refuseField(field: Field | undefined, problem: string): never {
  throw new Refusal("field", field?.where ?? "", problem);
}

function optional<T>(field: Field | undefined, read: (field: Field) => T): T | undefined {
  return field === undefined || field.value === undefined ? undefined : read(field);
}

function anyTextOf(field: Field): string {
  return typeof field.value === "string" ? field.value : refuseField(field, "is not text");
}

function textOf(field: Field): string {
  if (field.value === undefined) return refuseField(field, "is required");
  const text: string = anyTextOf(field);
  return /^[ \t\r\n]*$/.test(text) ? refuseField(field, "is blank") : text;
}

function pageOf(field: Field): string {
  const text: string = textOf(field);
  return isPage(text) ? text : refuseField(field, "is not an https address");
}

function wholeOf(field: Field, largest: number): number {
  const value: unknown = field.value;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > largest) {
    return refuseField(field, `is not a whole number from 1 to ${largest}`);
  }
  return value;
}

/** Capitals are the same digits, and certificate tools put colons between the bytes. */
function digestOf(field: Field): string {
  const digest: string = textOf(field).replaceAll(":", "").toLowerCase();
  return /^[0-9a-f]{64}$/.test(digest) ? digest : refuseField(field, "is not a SHA-256 of 64 hex digits");
}

function listOf(field: Field): readonly Field[] {
  if (field.value === undefined) return refuseField(field, "is required");
  if (!Array.isArray(field.value)) return refuseField(field, "is not a list");
  return field.value.map((value: unknown, index: number): Field => ({ where: `${field.where}[${index}]`, value }));
}

function fieldsOf(field: Field): Fields {
  return isFields(field.value) ? field.value : refuseField(field, "is not an object");
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
