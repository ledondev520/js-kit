// make and check with real APKs, read by aapt2 and apksigner. The APKs in test/apks hold only a manifest; they were made
// with `aapt2 link` and are signed here with keys made for the test.
import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type ApkFacts, readApk } from "../src/node.js";

const CLI: string = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const APKS: string = fileURLToPath(new URL("./apks", import.meta.url));
const WHERE: readonly string[] = ["--app", "com.example.radio", "--url", "https://example.com/radio/update.json"];

let folder: string = "";
let release: string = "";
let other: string = "";

beforeAll(async (): Promise<void> => {
  folder = mkdtempSync(join(tmpdir(), "app-update-"));
  for (const key of ["release", "other"]) {
    const store: readonly string[] = ["-keystore", `${key}.p12`, "-storepass", "password", "-alias", "a"];
    const owner: readonly string[] = ["-keyalg", "EC", "-dname", "CN=Example", "-validity", "10000"];
    execFileSync("keytool", ["-genkeypair", ...store, ...owner], { cwd: folder, stdio: "pipe" });
  }
  signApk("unsigned-14.apk", "release", "radio-14.apk");
  signApk("unsigned-15.apk", "release", "radio-15.apk");
  signApk("unsigned-15.apk", "other", "radio-15-other-key.apk");
  signApk("unsigned-16-debuggable.apk", "release", "radio-16-debuggable.apk");
  release = (await readApk(join(folder, "radio-14.apk"))).signerSha256;
  other = (await readApk(join(folder, "radio-15-other-key.apk"))).signerSha256;
}, 120_000);

afterAll((): void => rmSync(folder, { recursive: true, force: true }));

function signApk(unsigned: string, key: string, signed: string): void {
  const options: readonly string[] = ["--ks", `${key}.p12`, "--ks-pass", "pass:password", "--out", signed];
  execFileSync("apksigner", ["sign", ...options, join(APKS, unsigned)], { cwd: folder, stdio: "pipe" });
}

function run(...args: readonly string[]): { code: number | null; out: string; err: string } {
  const { status, stdout, stderr }: SpawnSyncReturns<string> = spawnSync(process.execPath, [CLI, ...args], {
    cwd: folder,
    encoding: "utf8",
  });
  return { code: status, out: stdout, err: stderr };
}

it("reads what Android will read", async (): Promise<void> => {
  const facts: ApkFacts = await readApk(join(folder, "radio-14.apk"));
  expect(facts).toEqual({
    packageName: "com.example.radio",
    versionCode: 14,
    versionName: "1.4.0",
    minSystem: "26",
    isDebuggable: false,
    signerSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  const certificate: Buffer = execFileSync(
    "keytool",
    ["-exportcert", "-keystore", "release.p12", "-storepass", "password", "-alias", "a"],
    { cwd: folder, stdio: "pipe" },
  );
  const digest: string = execFileSync("openssl", ["dgst", "-sha256"], { input: certificate, encoding: "utf8" });
  expect(digest).toContain(facts.signerSha256);
});

it("holds the first release to --signer and the next to the one before", (): void => {
  const first: ReturnType<typeof run> = run("make", ...WHERE, "--file", "android=radio-14.apk");
  expect([first.code, first.err]).toEqual([2, expect.stringContaining(`signed by ${release}: if that is`)]);
  const colons: string = release.toUpperCase().replace(/..(?=.)/g, "$&:");
  const made: ReturnType<typeof run> = run(
    ...["make", ...WHERE, "--file", "android=radio-14.apk", "--signer", `android=${colons}`, "--output", "old.json"],
  );
  expect(made).toEqual({ code: 0, out: "", err: "" });
  expect(JSON.parse(readFileSync(join(folder, "old.json"), "utf8"))).toMatchObject({
    version: "1.4.0",
    version_code: 14,
    files: [{ target: "android", url: "radio-14.apk", min_system: "26", signer_sha256: release }],
  });
  expect(run("check", ...WHERE, "--files", ".", "old.json").code).toBe(0);
  const next: readonly string[] = ["make", ...WHERE, "--previous", "old.json", "--file"];
  expect(run(...next, "android=radio-15.apk").code).toBe(0);
  expect(run(...next, "android=radio-15-other-key.apk").err).toContain(`signed by ${other}, not ${release}`);
  // A newer name does not help: Android goes by the version code.
  const renamed: ReturnType<typeof run> = run(...next, "android=radio-14.apk", "--version", "1.9.0");
  expect([renamed.code, renamed.out]).toEqual([1, expect.stringContaining("version code 14 is not above 14")]);
});

it("refuses a debug build, another app, an unsigned APK and a wrong version code", (): void => {
  const signer: readonly string[] = ["--signer", `android=${release}`];
  expect(run("make", ...WHERE, "--file", "android=radio-16-debuggable.apk", ...signer).err).toContain("debug build");
  expect(run("make", ...WHERE, "--file", `android=${join(APKS, "unsigned-14.apk")}`, ...signer).err).toContain(
    "apksigner refused",
  );
  const elsewhere: readonly string[] = ["--app", "com.example.tv", "--url", "https://example.com/u.json"];
  expect(run("make", ...elsewhere, "--file", "android=radio-14.apk", ...signer).err).toContain("is com.example.radio");
  expect(run("make", ...WHERE, "--file", "android=radio-14.apk", ...signer, "--version-code", "15").err).toContain(
    "has version code 14, not 15",
  );
});

it("holds an Android file to the same whatever it is called", (): void => {
  const signer: readonly string[] = ["--signer", `android=${release}`];
  for (const name of ["radio.APK", "radio.bin"]) {
    copyFileSync(join(folder, "radio-15-other-key.apk"), join(folder, name));
    const made: ReturnType<typeof run> = run("make", ...WHERE, "--file", `android=${name}`, ...signer);
    expect([name, made.code, made.err]).toEqual([name, 2, expect.stringContaining(`signed by ${other}, not ${release}`)]);
  }
  const good: string = run("make", ...WHERE, "--file", "android=radio-15.apk", ...signer).out;
  const size: number = readFileSync(join(folder, "radio-15-other-key.apk")).length;
  const digest: string = execFileSync("openssl", ["dgst", "-sha256", "radio.bin"], { cwd: folder, encoding: "utf8" });
  const swapped: string = good
    .replaceAll("radio-15.apk", "radio.bin")
    .replace(/"size": \d+/, `"size": ${size}`)
    .replace(/"sha256": "[0-9a-f]+"/, `"sha256": "${/[0-9a-f]{64}/.exec(digest)?.[0]}"`);
  writeFileSync(join(folder, "swapped.json"), swapped);
  expect(run("check", ...WHERE, "--files", ".", "swapped.json").out).toContain(`file-signer: is signed by ${other}`);
});

it("refuses two APKs of different builds in one manifest", (): void => {
  const files: readonly string[] = ["--file", "android=radio-15.apk", "--file", "android-tv=radio-14.apk"];
  const signers: readonly string[] = ["--signer", `android=${release}`, "--signer", `android-tv=${release}`];
  const made: ReturnType<typeof run> = run("make", ...WHERE, ...files, ...signers);
  expect([made.code, made.err]).toEqual([2, expect.stringContaining("version codes 15 and 14")]);
});
