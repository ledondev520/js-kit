// A signed manifest: an Ed25519 signature over the exact bytes of the manifest, which travel in base64 beside it.
// Uses Web Crypto, so it runs in Node, a browser and a Worker.
import { MAX_MANIFEST_BYTES } from "./read.js";

export const ENVELOPE_FORMAT: string = "app-update-envelope/1";

/** A key the app was built with. */
export type TrustedKey = {
  /** The raw 32 bytes of the Ed25519 public key, as base64 or base64url. */
  readonly publicKey: string;
};

export type OpenedEnvelope = {
  readonly kind: "opened";
  /** The manifest inside, for `readUpdate`. */
  readonly text: string;
  readonly keyId: string;
};

export type RefusedEnvelope = {
  readonly kind: "refused";
  readonly rule: "not-an-envelope" | "unknown-key" | "bad-signature";
  readonly message: string;
};

type EnvelopeFields = {
  readonly kind: "fields";
  readonly keyId: string;
  readonly payload: Uint8Array<ArrayBuffer>;
  readonly signature: Uint8Array<ArrayBuffer>;
};

/** Nothing inside is read before the signature holds. Takes every `NAME-envelope/1` with the same four fields. */
export async function openEnvelope(
  text: string,
  keys: readonly TrustedKey[],
): Promise<OpenedEnvelope | RefusedEnvelope> {
  const fields: EnvelopeFields | RefusedEnvelope = parseEnvelope(text);
  if (fields.kind === "refused") return fields;
  for (const key of keys) {
    const raw: Uint8Array<ArrayBuffer> | undefined = decodeBase64(
      key.publicKey.replaceAll("-", "+").replaceAll("_", "/").replace(/=+$/, ""),
    );
    if (raw?.length !== 32) throw new Error("a trusted key is not 32 bytes in base64");
    if ((await keyIdOf(raw)) !== fields.keyId) continue;
    const publicKey: CryptoKey = await crypto.subtle.importKey("raw", raw, "Ed25519", false, ["verify"]);
    const isValid: boolean = await crypto.subtle.verify("Ed25519", publicKey, fields.signature, fields.payload);
    if (!isValid) return refuse("bad-signature", "the signature does not fit the manifest");
    return { kind: "opened", text: new TextDecoder().decode(fields.payload), keyId: fields.keyId };
  }
  return refuse("unknown-key", `signed by ${fields.keyId}, which is not a key this app trusts`);
}

/** `ed25519:` and the first 16 hex digits of the SHA-256 of the raw public key. */
export async function keyIdOf(raw: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest: Uint8Array = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
  const hex: readonly string[] = [...digest.slice(0, 8)].map((byte: number): string =>
    byte.toString(16).padStart(2, "0"),
  );
  return `ed25519:${hex.join("")}`;
}

function parseEnvelope(text: string): EnvelopeFields | RefusedEnvelope {
  const refused: RefusedEnvelope = refuse("not-an-envelope", "not an envelope with key_id, payload and signature");
  // Base64 makes a third more of it.
  if (text.length > MAX_MANIFEST_BYTES * 1.5) return refused;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refused;
  }
  if (typeof value !== "object" || value === null) return refused;
  if (!("format" in value) || !("key_id" in value) || !("payload" in value) || !("signature" in value)) {
    return refused;
  }
  const { format, key_id: keyId, payload, signature }: Readonly<Record<string, unknown>> = value;
  if (typeof format !== "string" || !/^[a-z0-9-]+-envelope\/1$/.test(format) || typeof keyId !== "string") {
    return refused;
  }
  const [payloadBytes, signatureBytes]: readonly (Uint8Array<ArrayBuffer> | undefined)[] = [payload, signature].map(
    (part: unknown): Uint8Array<ArrayBuffer> | undefined =>
      typeof part === "string" ? decodeBase64(part.replace(/=+$/, "")) : undefined,
  );
  if (payloadBytes === undefined || signatureBytes?.length !== 64) return refused;
  return { kind: "fields", keyId, payload: payloadBytes, signature: signatureBytes };
}

/** Takes base64 with its padding cut off. */
function decodeBase64(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9+/]*$/.test(text) || text.length % 4 === 1) return undefined;
  return Uint8Array.from(atob(text), (letter: string): number => letter.charCodeAt(0));
}

function refuse(rule: RefusedEnvelope["rule"], message: string): RefusedEnvelope {
  return { kind: "refused", rule, message };
}
