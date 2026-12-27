// What `apksigner verify --print-certs` says about who signed an APK.

/**
 * The SHA-256 of every certificate, each once. Build tools up to 36 write `Signer #1 certificate SHA-256 digest: ...`,
 * and from 37 on `V3.0 Signer: certificate SHA-256 digest: ...`. A key that was rotated gives two. The stamp of a shop
 * (`Source Stamp Signer`) is not a signer.
 */
export function signerDigests(printed: string): readonly string[] {
  const lines: RegExp = /^(?:V[\d.]+ )?Signer\b.*certificate SHA-256 digest: ([0-9a-f]{64})\r?$/gm;
  return [...new Set([...printed.matchAll(lines)].map((line: RegExpExecArray): string => line[1] ?? ""))];
}
