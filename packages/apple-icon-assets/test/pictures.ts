import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp, { type Metadata } from 'sharp';
import { afterAll } from 'vitest';

export const BACKGROUND: string = '#101820';

/** A red circle on a clear ground. */
export const ART: string = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30" fill="#ff0000"/></svg>';

/** The folders to take away in the end. */
let made: readonly string[] = [];

afterAll(async (): Promise<void> => {
  for (const folder of made) await rm(folder, { recursive: true, force: true });
});

/** A new folder with the art in it as art.svg. It is gone after the tests of the file. */
export async function workFolder(): Promise<string> {
  const folder: string = await mkdtemp(path.join(tmpdir(), 'apple-icon-assets-'));
  made = [...made, folder];
  await writeFile(path.join(folder, 'art.svg'), ART);
  return folder;
}

export type Pixel = readonly [red: number, green: number, blue: number, alpha: number];

/** One pixel of a picture, with full alpha when the picture has none. */
export async function pixel(file: string | Buffer, left: number, top: number): Promise<Pixel> {
  const raw: Buffer = await sharp(file).ensureAlpha().extract({ left, top, width: 1, height: 1 }).raw().toBuffer();
  return [raw.readUInt8(0), raw.readUInt8(1), raw.readUInt8(2), raw.readUInt8(3)];
}

/** "1280x768", and "with alpha" when it has an alpha channel. */
export async function shape(file: string | Buffer): Promise<string> {
  const found: Metadata = await sharp(file).metadata();
  return `${found.width}x${found.height}${found.hasAlpha === true ? ' with alpha' : ''}`;
}
