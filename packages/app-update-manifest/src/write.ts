// The rule's own shape, always with the same fields in the same order.
import { FORMAT } from "./read.js";

export type NewFile = {
  readonly target: string;
  readonly name: string;
  /** A name beside the manifest, a path on its host, or a full address. Left out when only a page is offered. */
  readonly url?: string;
  readonly size: number;
  readonly sha256: string;
  readonly minSystem?: string;
  readonly signerSha256?: string;
};

export type NewUpdate = {
  readonly app: string;
  readonly channel?: string;
  readonly version: string;
  readonly versionCode?: number;
  readonly released: string;
  readonly notes?: string;
  readonly notesUrl?: string;
  readonly page?: string;
  readonly files: readonly NewFile[];
};

/** Writes what it is given. `judgeUpdate` says whether that keeps the rule. */
export function writeUpdate(update: NewUpdate): string {
  // JSON.stringify leaves out what is undefined.
  const manifest: Readonly<Record<string, unknown>> = {
    format: FORMAT,
    app: update.app,
    channel: update.channel,
    version: update.version,
    version_code: update.versionCode,
    released: update.released,
    notes: update.notes,
    notes_url: update.notesUrl,
    page: update.page,
    files: update.files.map(
      (file: NewFile): Readonly<Record<string, unknown>> => ({
        target: file.target,
        name: file.name,
        url: file.url,
        size: file.size,
        sha256: file.sha256,
        min_system: file.minSystem,
        signer_sha256: file.signerSha256,
      }),
    ),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
