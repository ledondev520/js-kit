// The command as it is run, and the signed envelope it writes.
import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type NoUpdate,
  type OpenedEnvelope,
  openEnvelope,
  readUpdate,
  type ReadUpdate,
  type RefusedEnvelope,
  type RefusedManifest,
  type TrustedKey,
  type UpdateFile,
} from "../src/index.js";
import { isIntact, publicKeyOf, signUpdate } from "../src/node.js";
import { isJson, type Json } from "./cases.js";

const CLI: string = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const WHERE: readonly string[] = ["--app", "notes", "--url", "https://example.com/notes/update.json"];
// The openssl of macOS is LibreSSL, which has no command that checks an Ed25519 signature.
const HAS_OPENSSL_3: boolean = /^OpenSSL (?:[3-9]|\d\d)/.test(execFileSync("openssl", ["version"], { encoding: "utf8" }));

let folder: string = "";

beforeEach((): void => {
  folder = mkdtempSync(join(tmpdir(), "app-update-"));
  mkdirSync(join(folder, "out"));
  writeFileSync(join(folder, "out/Notes-1.4.0.exe"), "the windows build");
  writeFileSync(join(folder, "out/notes_1.4.0_amd64.deb"), "the linux build");
});

afterEach((): void => rmSync(folder, { recursive: true, force: true }));

function run(...args: readonly string[]): { code: number | null; out: string; err: string } {
  const { status, stdout, stderr }: SpawnSyncReturns<string> = spawnSync(process.execPath, [CLI, ...args], {
    cwd: folder,
    encoding: "utf8",
  });
  return { code: status, out: stdout, err: stderr };
}

function make(version: string, ...more: readonly string[]): ReturnType<typeof run> {
  const files: readonly string[] = [
    ...["--file", "windows-x64=out/Notes-1.4.0.exe", "--file", "linux-x64-deb=out/notes_1.4.0_amd64.deb"],
  ];
  return run("make", ...WHERE, ...files, "--version", version, "--released", "2026-12-15", ...more);
}

function newKey(name: string): void {
  const { privateKey, publicKey }: { readonly privateKey: string; readonly publicKey: string } = generateKeyPairSync(
    "ed25519",
    { privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } },
  );
  writeFileSync(join(folder, `${name}.pem`), privateKey);
  writeFileSync(join(folder, `${name}.pub.pem`), publicKey);
}

/** The digest as another program than Node has it. */
function opensslDigest(path: string): string {
  const said: string = execFileSync("openssl", ["dgst", "-sha256", path], { cwd: folder, encoding: "utf8" });
  return /[0-9a-f]{64}/.exec(said)?.[0] ?? said;
}

function fieldsOf(text: string): Json {
  const value: unknown = JSON.parse(text);
  if (!isJson(value)) throw new Error("not a JSON object");
  return value;
}

describe("make and check", (): void => {
  it("measures the files, and the check with the files agrees", async (): Promise<void> => {
    const made: ReturnType<typeof run> = make(
      "1.4.0",
      ...["--base", "/download/1.4.0/", "--min-system", "windows-x64=10.0.19041", "--output", "update.json"],
    );
    expect(made).toEqual({ code: 0, out: "", err: "" });
    expect(readdirSync(folder).sort()).toEqual(["out", "update.json"]);
    const checked: ReturnType<typeof run> = run("check", ...WHERE, "--files", "out", "update.json");
    expect(checked).toEqual({ code: 0, out: "app-update: ok, notes 1.4.0\n", err: "" });
    const read: ReadUpdate | NoUpdate | RefusedManifest = readUpdate(readFileSync(join(folder, "update.json"), "utf8"), {
      app: "notes",
      manifestUrl: "https://example.com/notes/update.json",
    });
    const [windows, linux]: readonly UpdateFile[] = read.kind === "update" ? read.update.files : [];
    if (windows === undefined || linux === undefined) throw new Error("two files went in");
    expect(windows).toMatchObject({
      url: "https://example.com/download/1.4.0/Notes-1.4.0.exe",
      size: 17,
      sha256: opensslDigest("out/Notes-1.4.0.exe"),
      minSystem: "10.0.19041",
    });
    expect(await isIntact(join(folder, "out/Notes-1.4.0.exe"), windows)).toBe(true);
    expect(await isIntact(join(folder, "out/Notes-1.4.0.exe"), linux)).toBe(false);
  });

  it("finds a file that changed, one of another size and one that is not there", (): void => {
    make("1.4.0", "--output", "update.json");
    writeFileSync(join(folder, "out/Notes-1.4.0.exe"), "the windows BUILD");
    writeFileSync(join(folder, "out/notes_1.4.0_amd64.deb"), "half");
    const checked: ReturnType<typeof run> = run("check", ...WHERE, "--files", "out", "--json", "update.json");
    expect(checked.code).toBe(1);
    expect(JSON.parse(checked.out)).toMatchObject({ ok: false, problems: [{ rule: "file-hash" }, { rule: "file-size" }] });
    rmSync(join(folder, "out/Notes-1.4.0.exe"));
    expect(run("check", ...WHERE, "--files", "out", "update.json").out).toContain("Notes-1.4.0.exe: file-missing");
  });

  it("does not pass a check of files that had none to measure", (): void => {
    const page: readonly string[] = ["--page", "https://example.com/notes", "--output", "update.json"];
    expect(run("make", ...WHERE, "--version", "1.4.0", ...page).code).toBe(0);
    expect(run("check", ...WHERE, "update.json").code).toBe(0);
    const checked: ReturnType<typeof run> = run("check", ...WHERE, "--files", "out", "update.json");
    expect([checked.code, checked.out]).toEqual([1, expect.stringContaining("no-files")]);
  });

  it("refuses a release that is not newer, and one that drops a target", (): void => {
    make("1.4.0", "--output", "old.json");
    const same: ReturnType<typeof run> = make("1.4.0+2", "--previous", "old.json", "--output", "update.json");
    expect([same.code, same.out]).toEqual([1, expect.stringContaining("not-newer: 1.4.0+2 is not newer than 1.4.0")]);
    expect(readdirSync(folder)).not.toContain("update.json");
    const less: readonly string[] = ["--file", "windows-x64=out/Notes-1.4.0.exe", "--previous", "old.json"];
    expect(run("make", ...WHERE, "--version", "1.5.0", ...less).out).toContain("target-gone");
    expect(make("1.5.0", "--previous", "old.json").code).toBe(0);
  });

  it("keeps the old manifest when the new one cannot be written", (): void => {
    make("1.4.0", "--output", "update.json");
    const before: string = readFileSync(join(folder, "update.json"), "utf8");
    expect(make("one", "--output", "update.json").code).toBe(1);
    expect(make("1.5.0", "--output", "nowhere/update.json").code).toBe(2);
    expect(readFileSync(join(folder, "update.json"), "utf8")).toBe(before);
  });

  it("offers only the page when the files have no address", (): void => {
    expect(make("1.4.0", "--no-address").code).toBe(1);
    const made: ReturnType<typeof run> = make("1.4.0", "--no-address", "--page", "https://example.com/notes");
    expect([made.code, made.out.includes('"url"')]).toEqual([0, false]);
  });

  it("asks for a version code and the signer when a file is for Android", (): void => {
    writeFileSync(join(folder, "update.json"), make("1.4.0").out.replace("windows-x64", "android"));
    const { out }: ReturnType<typeof run> = run("check", ...WHERE, "update.json");
    expect(out).toContain("version-code: ");
    expect(out).toContain("signer: ");
  });

  it("exits 2 on wrong usage and on files that are not there", (): void => {
    for (const args of [
      [],
      ["mend", ...WHERE, "x"],
      ["check", "--url", "https://example.com/u", "x"],
      ["check", ...WHERE],
      ["check", ...WHERE, "missing.json"],
      ["check", ...WHERE, "--colour", "x"],
      ["check", "--app", "notes", "--url", "http://example.com/u", "out/Notes-1.4.0.exe"],
      ["make", ...WHERE, "--version", "1.4.0"],
      ["make", ...WHERE, "--version", "1.4.0", "--file", "out/Notes-1.4.0.exe"],
      ["make", ...WHERE, "--version", "1.4.0", "--file", "windows-x64=missing.exe"],
      ["make", ...WHERE, "--file", "windows-x64=out/Notes-1.4.0.exe"],
    ]) {
      const { code, out, err }: ReturnType<typeof run> = run(...args);
      expect([args, code, out]).toEqual([args, 2, ""]);
      expect(err).toMatch(/^app-update: /);
    }
    expect(run("--help").code).toBe(0);
  });
});

describe("the older shapes", (): void => {
  const older: string = JSON.stringify({
    version: "1.4.0",
    released: "2026-12-15",
    notes: "https://example.com/notes/1.4.0",
    download: "https://example.com/download",
    files: { "windows-x64": { name: "Notes-1.4.0.exe", sha256: "ab".repeat(32), size: 17 } },
  });

  it("are a problem for check unless --older is given, and convert writes the rule's own", (): void => {
    writeFileSync(join(folder, "latest.json"), older);
    expect(run("check", ...WHERE, "latest.json").out).toContain("older-shape: the files-map shape");
    expect(run("check", ...WHERE, "--older", "latest.json").code).toBe(0);
    expect(run("convert", ...WHERE, "--output", "update.json", "latest.json")).toEqual({ code: 0, out: "", err: "" });
    expect(run("check", ...WHERE, "update.json").code).toBe(0);
    expect(JSON.parse(readFileSync(join(folder, "update.json"), "utf8"))).toEqual({
      format: "app-update/1",
      app: "notes",
      version: "1.4.0",
      released: "2026-12-15",
      notes_url: "https://example.com/notes/1.4.0",
      page: "https://example.com/download",
      files: [{ target: "windows-x64", name: "Notes-1.4.0.exe", size: 17, sha256: "ab".repeat(32) }],
    });
  });

  it("can be the previous manifest of the first one in the rule's shape", (): void => {
    writeFileSync(join(folder, "latest.json"), older);
    expect(make("1.4.0", "--previous", "latest.json").out).toContain("not-newer");
    expect(make("1.4.1", "--previous", "latest.json").code).toBe(0);
  });
});

describe("a signed manifest", (): void => {
  it("opens with the right key, for the command and for an app", async (): Promise<void> => {
    newKey("release");
    newKey("other");
    expect(make("1.4.0", "--sign-key", "release.pem", "--output", "update.json").code).toBe(0);
    expect(run("check", ...WHERE, "update.json").out).toContain("signed: a signed envelope");
    expect(run("check", ...WHERE, "--key", "other.pub.pem", "update.json").out).toContain("unknown-key");
    const keys: readonly string[] = ["--key", "other.pub.pem", "--key", "release.pub.pem"];
    expect(run("check", ...WHERE, ...keys, "--files", "out", "update.json").code).toBe(0);
    const trusted: TrustedKey = { publicKey: publicKeyOf(readFileSync(join(folder, "release.pub.pem"), "utf8")) };
    const text: string = readFileSync(join(folder, "update.json"), "utf8");
    const opened: OpenedEnvelope | RefusedEnvelope = await openEnvelope(text, [trusted]);
    expect(opened).toMatchObject({ kind: "opened", keyId: expect.stringMatching(/^ed25519:[0-9a-f]{16}$/) });
  });

  it.skipIf(!HAS_OPENSSL_3)("has a signature that openssl agrees with", (): void => {
    newKey("release");
    const envelope: Json = fieldsOf(make("1.4.0", "--sign-key", "release.pem").out);
    writeFileSync(join(folder, "payload"), Buffer.from(String(envelope["payload"]), "base64"));
    writeFileSync(join(folder, "signature"), Buffer.from(String(envelope["signature"]), "base64"));
    const verify: readonly string[] = ["-verify", "-pubin", "-inkey", "release.pub.pem", "-rawin", "-in", "payload"];
    expect(
      execFileSync("openssl", ["pkeyutl", ...verify, "-sigfile", "signature"], { cwd: folder, encoding: "utf8" }),
    ).toContain("Verified Successfully");
  });

  it("is refused when one byte changed, and when the signature was taken off", async (): Promise<void> => {
    newKey("release");
    const pem: string = readFileSync(join(folder, "release.pem"), "utf8");
    const trusted: readonly TrustedKey[] = [{ publicKey: publicKeyOf(pem) }];
    const envelope: Json = fieldsOf(await signUpdate('{"version":"1.4.0"}', pem));
    const changed: string = Buffer.from('{"version":"1.9.0"}').toString("base64");
    expect(await openEnvelope(JSON.stringify({ ...envelope, payload: changed }), trusted)).toMatchObject({
      rule: "bad-signature",
    });
    for (const broken of [
      '{"version":"1.4.0"}',
      "not json",
      "null",
      JSON.stringify({ ...envelope, signature: "AAAA" }),
      JSON.stringify({ ...envelope, payload: "a b" }),
      JSON.stringify({ ...envelope, format: "app-update-envelope/2" }),
    ]) {
      expect(await openEnvelope(broken, trusted)).toMatchObject({ rule: "not-an-envelope" });
    }
    writeFileSync(join(folder, "plain.json"), make("1.4.0").out);
    expect(run("check", ...WHERE, "--key", "release.pem", "plain.json").out).toContain("not-an-envelope");
  });
});
