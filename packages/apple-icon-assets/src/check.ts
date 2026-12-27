import { readdir, readFile, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { ICNS_PNG_TYPES } from '@uppercut-labs/app-icon-generator';
import { MAC_SIZES, TV_ICONS, TV_SHELVES } from './catalog.js';
import { isSeeThrough, isSvg, readPicture, type PictureFacts } from './images.js';

/** What a check looked at, and what is wrong with it. */
export type CheckResult = {
  readonly checked: readonly string[];
  readonly problems: readonly string[];
};

type Json = Readonly<Record<string, unknown>>;

const SKIPPED: ReadonlySet<string> = new Set<string>(['node_modules', '.git', 'build', 'DerivedData', '.build']);
const LARGE_ICNS: ReadonlySet<string> = new Set<string>(['ic09', 'ic10', 'ic14']);
/** macOS shows a PNG in these scrambled when the file is the icon of an app. */
const SCRAMBLED_AS_PNG: ReadonlySet<string> = new Set<string>(['icp4', 'icp5', 'icp6']);
const ICNS_SIZES: ReadonlyMap<string, number> = new Map<string, number>(ICNS_PNG_TYPES);

/** Checks every icon at or below a path: app icon sets, TV icons, Icon Composer documents and icns files. */
export async function checkIcons(root: string): Promise<CheckResult> {
  let checked: string[] = [];
  let problems: string[] = [];
  for (const place of await findIcons(root)) {
    const shown: string = path.relative(root, place).replaceAll(path.sep, '/') || path.basename(root);
    checked.push(shown);
    for (const problem of await problemsOf(place)) problems.push(`${shown}: ${problem}`);
  }
  return { checked, problems };
}

async function findIcons(place: string): Promise<readonly string[]> {
  if (/\.(appiconset|brandassets|icon|icns)$/.test(place)) return [place];
  if (!(await stat(place)).isDirectory()) return [];
  let found: string[] = [];
  const entries: readonly Dirent[] = await readdir(place, { withFileTypes: true });
  for (const entry of entries.toSorted((first: Dirent, second: Dirent): number => (first.name < second.name ? -1 : 1))) {
    const isIcon: boolean = entry.isDirectory() ? !SKIPPED.has(entry.name) : entry.isFile() && entry.name.endsWith('.icns');
    if (isIcon) found.push(...(await findIcons(path.join(place, entry.name))));
  }
  return found;
}

async function problemsOf(place: string): Promise<readonly string[]> {
  if (place.endsWith('.icns')) return icnsProblems(await readFile(place));
  const contents: Json | undefined = await readObject(path.join(place, place.endsWith('.icon') ? 'icon.json' : 'Contents.json'));
  if (contents === undefined) return [`has no ${place.endsWith('.icon') ? 'icon.json' : 'Contents.json'} that can be read`];
  if (place.endsWith('.icon')) return documentProblems(place, contents);
  return place.endsWith('.brandassets') ? tvProblems(place, contents) : appIconProblems(place, contents);
}

async function appIconProblems(folder: string, contents: Json): Promise<readonly string[]> {
  const images: readonly Json[] = objects(contents['images']);
  let problems: string[] = [...(await pictureProblems(folder, images))];
  const large: Json | undefined = images.find((image: Json): boolean => image['size'] === '1024x1024');
  const mac: readonly Json[] = images.filter((image: Json): boolean => image['idiom'] === 'mac');
  if (large === undefined && mac.length === 0) problems.push('has neither a 1024x1024 picture nor pictures for the Mac');
  for (const image of images) {
    // A dark or tinted variant is drawn on the system's own ground, so it may be transparent. A Mac icon has a margin.
    if (image['idiom'] === 'mac' || image['appearances'] !== undefined || typeof image['filename'] !== 'string') continue;
    const file: string = path.join(folder, image['filename']);
    const facts: PictureFacts | undefined = (await exists(file)) ? await readPicture(await readFile(file)) : undefined;
    if (facts?.hasAlpha === true) problems.push(`${image['filename']} has an alpha channel, which the App Store refuses`);
  }
  if (mac.length > 0) {
    for (const size of MAC_SIZES) {
      for (const scale of ['1x', '2x'] as const) {
        const isThere: boolean = mac.some((image: Json): boolean => image['size'] === `${size}x${size}` && image['scale'] === scale);
        if (!isThere) problems.push(`has no Mac picture for ${size}x${size} at ${scale}`);
      }
    }
  }
  return [...new Set<string>(problems)];
}

/** Whether every picture that a set names is there and has its size, and whether the set names every picture it has. */
async function pictureProblems(folder: string, images: readonly Json[]): Promise<readonly string[]> {
  let problems: string[] = [];
  let named: Set<string> = new Set<string>();
  if (images.length === 0) problems.push('names no picture');
  for (const image of images) {
    const filename: unknown = image['filename'];
    if (typeof filename !== 'string') {
      problems.push(`has no picture for ${describe(image)}`);
      continue;
    }
    named.add(filename);
    const problem: string | undefined = await pictureProblem(path.join(folder, filename), wantedPixels(image));
    if (problem !== undefined) problems.push(`${filename} ${problem}`);
  }
  for (const file of await readdir(folder)) {
    if (/\.(png|jpe?g|svg|pdf)$/i.test(file) && !named.has(file)) problems.push(`${file} is in the folder, but Contents.json does not name it`);
  }
  return problems;
}

async function pictureProblem(file: string, wanted: readonly [number, number] | undefined): Promise<string | undefined> {
  if (!(await exists(file))) return 'is missing';
  const data: Buffer = await readFile(file);
  if (isSvg(data)) return undefined;
  const facts: PictureFacts | undefined = await readPicture(data);
  if (facts === undefined) return 'is not a whole PNG or JPEG file';
  if (wanted === undefined || (facts.width === wanted[0] && facts.height === wanted[1])) return undefined;
  return `is ${facts.width}x${facts.height}, not ${wanted[0]}x${wanted[1]}`;
}

/** "16x16" at "2x" is 32 by 32 pixels. */
function wantedPixels(image: Json): readonly [number, number] | undefined {
  const match: RegExpExecArray | null = /^([\d.]+)x([\d.]+)$/.exec(String(image['size'] ?? ''));
  if (match === null) return undefined;
  const scale: number = Number.parseInt(String(image['scale'] ?? '1x'), 10);
  return [Math.round(Number(match[1]) * scale), Math.round(Number(match[2]) * scale)];
}

function describe(image: Json): string {
  return ['idiom', 'platform', 'size', 'scale'].flatMap((key: string): readonly string[] => (typeof image[key] === 'string' ? [image[key]] : [])).join(' ');
}

async function tvProblems(folder: string, contents: Json): Promise<readonly string[]> {
  const assets: readonly Json[] = objects(contents['assets']);
  let problems: string[] = [];
  const wanted: readonly (readonly [role: string, width: number, height: number])[] = [
    ...TV_ICONS.map(([, width, height]: readonly [string, number, number]): readonly [string, number, number] => ['primary-app-icon', width, height]),
    ...TV_SHELVES.map(([, role, width, height]: readonly [string, string, number, number]): readonly [string, number, number] => [role, width, height]),
  ];
  for (const [role, width, height] of wanted) {
    const asset: Json | undefined = assets.find((entry: Json): boolean => entry['role'] === role && entry['size'] === `${width}x${height}`);
    const filename: unknown = asset?.['filename'];
    if (typeof filename !== 'string') {
      problems.push(`has no ${role} of ${width}x${height}`);
      continue;
    }
    const place: string = path.join(folder, filename);
    const found: readonly string[] = filename.endsWith('.imagestack') ? await stackProblems(place, width, height) : await tvImageSetProblems(place, width, height);
    problems.push(...found.map((problem: string): string => `${filename}: ${problem}`));
  }
  return problems;
}

async function stackProblems(folder: string, width: number, height: number): Promise<readonly string[]> {
  const contents: Json | undefined = await readObject(path.join(folder, 'Contents.json'));
  if (contents === undefined) return ['has no Contents.json that can be read'];
  const layers: readonly unknown[] = objects(contents['layers']).map((layer: Json): unknown => layer['filename']);
  if (layers.length < 2 || layers.length > 5) return [`has ${layers.length} layers, but a TV icon has 2 to 5`];
  let problems: string[] = [];
  for (const [index, layer] of layers.entries()) {
    if (typeof layer !== 'string') continue;
    const set: string = path.join(folder, layer, 'Content.imageset');
    const found: readonly string[] = await tvImageSetProblems(set, width, height);
    problems.push(...found.map((problem: string): string => `${layer}: ${problem}`));
    if (index === layers.length - 1 && found.length === 0 && (await hasSeeThroughPicture(set))) {
      problems.push(`${layer}: is the last layer, so nothing may show through it`);
    }
  }
  return problems;
}

async function tvImageSetProblems(folder: string, width: number, height: number): Promise<readonly string[]> {
  const contents: Json | undefined = await readObject(path.join(folder, 'Contents.json'));
  if (contents === undefined) return ['has no Contents.json that can be read'];
  const images: readonly Json[] = objects(contents['images']);
  return pictureProblems(
    folder,
    images.map((image: Json): Json => ({ ...image, size: `${width}x${height}` })),
  );
}

async function hasSeeThroughPicture(folder: string): Promise<boolean> {
  for (const file of await readdir(folder)) {
    if (file.endsWith('.png') && (await isSeeThrough(path.join(folder, file)))) return true;
  }
  return false;
}

async function documentProblems(folder: string, contents: Json): Promise<readonly string[]> {
  const layers: readonly Json[] = objects(contents['groups']).flatMap((group: Json): readonly Json[] => objects(group['layers']));
  const names: readonly string[] = layers.flatMap((layer: Json): readonly string[] => imageNames(layer));
  let problems: string[] = names.length === 0 ? ['names no picture'] : [];
  for (const name of new Set<string>(names)) {
    const problem: string | undefined = await pictureProblem(path.join(folder, 'Assets', name), undefined);
    if (problem !== undefined) problems.push(`${name} ${problem}`);
  }
  return problems;
}

/** A layer names its picture, or a different one for each appearance. */
function imageNames(layer: Json): readonly string[] {
  const values: readonly unknown[] = [layer['image-name'], ...objects(layer['image-name-specializations']).map((entry: Json): unknown => entry['value'])];
  return values.filter((value: unknown): value is string => typeof value === 'string');
}

async function icnsProblems(data: Buffer): Promise<readonly string[]> {
  if (data.length < 8 || data.toString('latin1', 0, 4) !== 'icns' || data.readUInt32BE(4) !== data.length) return ['is not a whole icns file'];
  let problems: string[] = [];
  let types: Set<string> = new Set<string>();
  let position: number = 8;
  while (position + 8 <= data.length) {
    const type: string = data.toString('latin1', position, position + 4);
    const size: number = data.readUInt32BE(position + 4);
    if (size < 8 || position + size > data.length) return ['is not a whole icns file'];
    types.add(type);
    const wanted: number | undefined = ICNS_SIZES.get(type);
    const facts: PictureFacts | undefined = await readPicture(data.subarray(position + 8, position + size));
    if (SCRAMBLED_AS_PNG.has(type) && facts !== undefined) problems.push(`the picture ${type} is a PNG, which macOS shows scrambled in an app`);
    else if (wanted !== undefined && facts !== undefined && (facts.width !== wanted || facts.height !== wanted)) {
      problems.push(`the picture ${type} is ${facts.width}x${facts.height}, not ${wanted}x${wanted}`);
    }
    position += size;
  }
  if (![...types].some((type: string): boolean => LARGE_ICNS.has(type))) problems.push('has no picture of 512 pixels or more');
  return problems;
}

async function exists(file: string): Promise<boolean> {
  const found: { isFile(): boolean } | undefined = await stat(file).catch((): undefined => undefined);
  return found?.isFile() === true;
}

async function readObject(file: string): Promise<Json | undefined> {
  if (!(await exists(file))) return undefined;
  const text: string = await readFile(file, 'utf8');
  try {
    const value: unknown = JSON.parse(text);
    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function objects(value: unknown): readonly Json[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
