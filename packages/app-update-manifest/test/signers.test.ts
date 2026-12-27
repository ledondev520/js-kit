import { expect, it } from "vitest";
import { signerDigests } from "../src/signers.js";

const OLD: string = "ab".repeat(32);
const NEW: string = "cd".repeat(32);

// Printed by apksigner for the same files, with the digests replaced.
it.each([
  ["build tools 36", `Signer #1 certificate DN: CN=Example\nSigner #1 certificate SHA-256 digest: ${OLD}\n`, [OLD]],
  ["build tools 37", `V3.0 Signer: certificate DN: CN=Example\nV3.0 Signer: certificate SHA-256 digest: ${OLD}\n`, [OLD]],
  [
    "a rotated key, build tools 36",
    `Signer (minSdkVersion=33, maxSdkVersion=2147483647) certificate SHA-256 digest: ${NEW}\nSigner (minSdkVersion=24, maxSdkVersion=32) certificate SHA-256 digest: ${OLD}\n`,
    [NEW, OLD],
  ],
  [
    "a rotated key, build tools 37",
    `V3.1 Signer: (minSdkVersion=33, maxSdkVersion=2147483647) certificate SHA-256 digest: ${NEW}\nV3.0 Signer: (minSdkVersion=24, maxSdkVersion=32) certificate SHA-256 digest: ${OLD}\n`,
    [NEW, OLD],
  ],
  ["the stamp of a shop", `Signer #1 certificate SHA-256 digest: ${OLD}\nSource Stamp Signer certificate SHA-256 digest: ${NEW}\n`, [OLD]],
  ["nothing", "", []],
])("reads %s", (_: string, printed: string, digests: readonly string[]): void => {
  expect(signerDigests(printed)).toEqual(digests);
});
