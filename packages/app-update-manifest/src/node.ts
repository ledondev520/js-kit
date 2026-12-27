// What needs a disk or a program: measuring files, reading an APK, signing.
import { execFile } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, type Hash, type KeyObject, sign } from "node:crypto";
import { createReadStream, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { ENVELOPE_FORMAT, keyIdOf } from "./envelope.js";
import type { UpdateFile } from "./read.js";
import { signerDigests } from "./signers.js";
import { compareSystems } from "./versions.js";

export type MeasuredFile = {
  readonly size: number;
  readonly sha256: string;
};

/** What Android will read from an APK. */
export type ApkFacts = {
  readonly packageName: string;
  readonly versionCode: number;
  readonly versionName: string;
  readonly minSystem?: string;
  readonly isDebuggable: boolean;
  readonly signerSha256: string;
};

const run: (command: string, args: readonly string[]) => Promise<{ stdout: string; stderr: string }> =
  promisify(execFile);

/** Reads the file as a stream, so its size does not matter. */
export async function measureFile(path: string): Promise<MeasuredFile> {
  let hash: Hash = createHash("sha256");
  let size: number = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { size, sha256: hash.digest("hex") };
}

/** Whether a download is the file the manifest promised. */
export async function isIntact(path: string, file: UpdateFile): Promise<boolean> {
  const measured: MeasuredFile = await measureFile(path);
  return measured.size === file.size && measured.sha256 === file.sha256;
}

/**
 * Asks aapt2 and apksigner, from ANDROID_HOME or the PATH. Throws when the signature does not hold, when there is not
 * exactly one signer, or when a tool is missing.
 */
export async function readApk(path: string): Promise<ApkFacts> {
  const [badging, certificates]: readonly string[] = await Promise.all([
    runBuildTool("aapt2", ["dump", "badging", path]),
    runBuildTool("apksigner", ["verify", "--print-certs", path]),
  ]);
  const named: RegExpExecArray | null = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m.exec(
    badging ?? "",
  );
  if (named === null) throw new Error(`aapt2 found no package, version code and version name in ${path}`);
  const [signer, ...others]: readonly string[] = signerDigests(certificates ?? "");
  if (signer === undefined || others.length > 0) throw new Error(`${path} does not have exactly one signer`);
  const minSystem: string | undefined = /^(?:sdkVersion|minSdkVersion):'(\d+)'/m.exec(badging ?? "")?.[1];
  return {
    packageName: named[1] ?? "",
    versionCode: Number(named[2]),
    versionName: named[3] ?? "",
    ...(minSystem === undefined ? {} : { minSystem }),
    isDebuggable: /^application-debuggable/m.test(badging ?? ""),
    signerSha256: signer,
  };
}

/** Puts the manifest in a signed envelope. The key is an Ed25519 private key in PEM. */
export async function signUpdate(text: string, privateKeyPem: string): Promise<string> {
  const privateKey: KeyObject = createPrivateKey(privateKeyPem);
  if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("the signing key is not an Ed25519 key");
  const payload: Buffer = Buffer.from(text, "utf8");
  const envelope: Readonly<Record<string, string>> = {
    format: ENVELOPE_FORMAT,
    key_id: await keyIdOf(rawPublicKey(privateKey)),
    payload: payload.toString("base64"),
    signature: sign(null, payload, privateKey).toString("base64"),
  };
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

/** The public half of a PEM key, private or public, as `openEnvelope` takes it. */
export function publicKeyOf(pem: string): string {
  return Buffer.from(rawPublicKey(createPublicKey(pem))).toString("base64");
}

function rawPublicKey(key: KeyObject): Uint8Array<ArrayBuffer> {
  const publicKey: KeyObject = key.type === "private" ? createPublicKey(key) : key;
  const x: string | undefined = publicKey.export({ format: "jwk" }).x;
  if (publicKey.asymmetricKeyType !== "ed25519" || x === undefined) throw new Error("not an Ed25519 key");
  return Uint8Array.from(Buffer.from(x, "base64url"));
}

async function runBuildTool(name: string, args: readonly string[]): Promise<string> {
  try {
    return (await run(findBuildTool(name), args)).stdout;
  } catch (error: unknown) {
    if (!(error instanceof Error)) throw error;
    const isMissing: boolean = "code" in error && error.code === "ENOENT";
    if (isMissing) throw new Error(`${name} is needed for an APK: set ANDROID_HOME, or put it on the PATH`);
    const said: string = "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
    const reason: string = said.split("\n").find((line: string): boolean => /error|not verify/i.test(line)) ?? said;
    throw new Error(`${name} refused ${args.at(-1)}: ${reason.trim()}`);
  }
}

/** The newest build tools of the Android SDK when there is one, and otherwise whatever is on the PATH. */
function findBuildTool(name: string): string {
  const sdk: string | undefined = process.env["ANDROID_HOME"] ?? process.env["ANDROID_SDK_ROOT"];
  if (sdk === undefined || !existsSync(join(sdk, "build-tools"))) return name;
  const newest: string | undefined = readdirSync(join(sdk, "build-tools"))
    .filter((version: string): boolean => /^\d+\.\d+\.\d+$/.test(version))
    .sort(compareSystems)
    .at(-1);
  return newest === undefined ? name : join(sdk, "build-tools", newest, name);
}
