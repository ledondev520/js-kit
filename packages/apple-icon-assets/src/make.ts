import { stat, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { renderOpaque, renderPng } from '@uppercut-labs/app-icon-generator';
import sharp, { type Metadata, type OverlayOptions, type Sharp } from 'sharp';
import { isSeeThrough } from './images.js';
import { freshFolder, MAC_SIZES, TV_ICONS, TV_SET, TV_SHELVES, writeContents, writeTvImageSet, writeTvStack, type CatalogImage, type LayerPicture } from './catalog.js';

export const TARGETS = ['ios', 'watchos', 'macos', 'tvos', 'icon'] as const;

/** A kind of icon to make. `icon` is a document for Icon Composer. */
export type Target = (typeof TARGETS)[number];

export type MakeOptions = {
  /** The art, square: a path to a PNG, SVG, JPEG or WebP. For `tvos` and `icon`, on a transparent ground. */
  readonly art: string;
  /** The colour behind the art, as #rrggbb. */
  readonly background: string;
  /** The folder that gets Assets.xcassets and AppIcon.icon. */
  readonly out: string;
  readonly targets: readonly Target[];
  /** The icon's name. Default AppIcon. */
  readonly name?: string;
  /** Art with less detail for the Mac's sizes up to 64 pixels. */
  readonly smallArt?: string;
  /** `rounded` draws the Mac's usual shape and margin; `as-is` takes art that has its own. Default `rounded`. */
  readonly macShape?: MacShape;
};

export type MacShape = 'rounded' | 'as-is';

/** The options after checking. */
type Job = {
  readonly art: string;
  readonly smallArt: string;
  readonly background: string;
  readonly name: string;
  readonly macShape: MacShape;
};

const LARGE: number = 1024;
const SMALL_ART_UP_TO: number = 64;
/** Apple's Mac grid: on 1024 pixels the shape is 824 wide with corners of 185. */
const MAC_BODY: number = 824 / 1024;
const MAC_CORNER: number = 185 / 1024;
/** How much of the height the art takes on a TV. The focus effect may crop the edges. */
const TV_ART: number = 0.8;
const CLEAR: string = '#00000000';
const COLOR: RegExp = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

/** Makes the icons and returns the sets and files it wrote. A set that was there is replaced whole; nothing else in the folder changes. */
export async function makeIcons(options: MakeOptions): Promise<readonly string[]> {
  const targets: ReadonlySet<Target> = new Set<Target>(options.targets);
  if (targets.size === 0) throw new RangeError('say at least one target');
  const job: Job = await checked(options, targets);
  const catalog: string = path.join(options.out, 'Assets.xcassets');
  let written: string[] = [];

  if (targets.has('ios') || targets.has('watchos') || targets.has('macos')) {
    written.push(await writeAppIconSet(path.join(catalog, `${job.name}.appiconset`), job, targets));
  }
  if (targets.has('tvos')) written.push(await writeTvIcons(path.join(catalog, TV_SET), job));
  if (written.length > 0) await writeContents(catalog, {});
  if (targets.has('icon')) written.push(await writeIconDocument(path.join(options.out, `${job.name}.icon`), job));
  return written;
}

async function checked(options: MakeOptions, targets: ReadonlySet<Target>): Promise<Job> {
  if (!COLOR.test(options.background)) throw new RangeError(`the background is a colour such as #101820, not ${options.background}`);
  const name: string = options.name ?? 'AppIcon';
  if (!/^[\w -]+$/.test(name)) throw new RangeError(`the name may have letters, digits, spaces, - and _, not ${name}`);
  for (const file of [options.art, options.smallArt]) {
    if (file !== undefined && !(await stat(file)).isFile()) throw new RangeError(`${file} is not a file`);
  }
  const { width = 0, height = 0, format }: Metadata = await sharp(options.art).metadata();
  if (width !== height) throw new RangeError(`the art is ${width} by ${height}, but an icon is square`);
  if (format !== 'svg' && width < LARGE) throw new RangeError(`the art is ${width} pixels wide, but the largest icon needs ${LARGE}`);
  if ((targets.has('tvos') || targets.has('icon')) && !(await isSeeThrough(options.art))) {
    throw new RangeError('tvos and icon show the art above its background, so the art needs a transparent ground');
  }
  return { art: options.art, smallArt: options.smallArt ?? options.art, background: options.background, name, macShape: options.macShape ?? 'rounded' };
}

async function writeAppIconSet(folder: string, job: Job, targets: ReadonlySet<Target>): Promise<string> {
  await freshFolder(folder);
  let images: CatalogImage[] = [];
  if (targets.has('ios') || targets.has('watchos')) {
    const filename: string = 'icon-1024.png';
    await writeFile(path.join(folder, filename), await renderOpaque(job.art, LARGE, { background: job.background }));
    for (const platform of ['ios', 'watchos'] as const) {
      if (targets.has(platform)) images.push({ filename, idiom: 'universal', platform, size: `${LARGE}x${LARGE}` });
    }
  }
  if (targets.has('macos')) {
    for (const pixels of new Set<number>(MAC_SIZES.flatMap((size: number): readonly number[] => [size, size * 2]))) {
      await writeFile(path.join(folder, `mac-${pixels}.png`), await renderMac(job, pixels));
    }
    for (const size of MAC_SIZES) {
      images.push({ filename: `mac-${size}.png`, idiom: 'mac', scale: '1x', size: `${size}x${size}` });
      images.push({ filename: `mac-${size * 2}.png`, idiom: 'mac', scale: '2x', size: `${size}x${size}` });
    }
  }
  await writeContents(folder, { images });
  return folder;
}

/** A Mac icon with the Mac's shape: the art on its background, with round corners and an empty margin. */
async function renderMac(job: Job, pixels: number): Promise<Buffer> {
  const art: string = pixels <= SMALL_ART_UP_TO ? job.smallArt : job.art;
  if (job.macShape === 'as-is') return renderPng(art, pixels);
  const body: number = Math.round(pixels * MAC_BODY);
  const margin: number = Math.floor((pixels - body) / 2);
  const corner: number = pixels * MAC_CORNER;
  const shape: Buffer = Buffer.from(`<svg width="${body}" height="${body}"><rect width="${body}" height="${body}" rx="${corner}" fill="#fff"/></svg>`);
  const cut: Buffer = await sharp(await renderOpaque(art, body, { background: job.background }))
    .ensureAlpha()
    .composite([{ input: shape, blend: 'dest-in' }])
    .png()
    .toBuffer();
  return sharp({ create: { width: pixels, height: pixels, channels: 4, background: CLEAR } })
    .composite([{ input: cut, left: margin, top: margin }])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function writeTvIcons(folder: string, job: Job): Promise<string> {
  await freshFolder(folder);
  const front: LayerPicture = { name: 'Front', render: (width: number, height: number): Promise<Buffer> => renderTv(job, width, height, 'art') };
  const back: LayerPicture = { name: 'Back', render: (width: number, height: number): Promise<Buffer> => renderTv(job, width, height, 'ground') };
  const shelf: LayerPicture = { name: 'shelf', render: (width: number, height: number): Promise<Buffer> => renderTv(job, width, height, 'both') };
  let assets: Readonly<Record<string, string>>[] = [];
  for (const [name, width, height] of TV_ICONS) {
    await writeTvStack(path.join(folder, `${name}.imagestack`), [front, back], width, height);
    assets.push({ filename: `${name}.imagestack`, idiom: 'tv', role: 'primary-app-icon', size: `${width}x${height}` });
  }
  for (const [name, role, width, height] of TV_SHELVES) {
    await writeTvImageSet(path.join(folder, `${name}.imageset`), shelf, width, height);
    assets.push({ filename: `${name}.imageset`, idiom: 'tv', role, size: `${width}x${height}` });
  }
  await writeContents(folder, { assets });
  return folder;
}

async function renderTv(job: Job, width: number, height: number, what: 'art' | 'ground' | 'both'): Promise<Buffer> {
  const background: string = what === 'art' ? CLEAR : job.background;
  const ground: Sharp = sharp({ create: { width, height, channels: what === 'art' ? 4 : 3, background } });
  if (what === 'ground') return ground.png({ compressionLevel: 9 }).toBuffer();
  const side: number = Math.round(height * TV_ART);
  const place: OverlayOptions = { input: await renderPng(job.art, side), left: Math.round((width - side) / 2), top: Math.round((height - side) / 2) };
  const drawn: Buffer = await ground.composite([place]).png({ compressionLevel: 9 }).toBuffer();
  return what === 'both' ? sharp(drawn).removeAlpha().png({ compressionLevel: 9 }).toBuffer() : drawn;
}

/** A document for Icon Composer: Xcode makes every size, shape and appearance from it. */
async function writeIconDocument(folder: string, job: Job): Promise<string> {
  await freshFolder(folder);
  await mkdir(path.join(folder, 'Assets'));
  await writeFile(path.join(folder, 'Assets', 'art.png'), await renderPng(job.art, LARGE));
  const channels: readonly string[] = (COLOR.exec(job.background) ?? []).slice(1).map((pair: string): string => (Number.parseInt(pair, 16) / 255).toFixed(5));
  const document: Readonly<Record<string, unknown>> = {
    fill: { solid: `srgb:${channels.join(',')},1.00000` },
    groups: [{ layers: [{ 'image-name': 'art.png', name: 'art' }] }],
    'supported-platforms': { circles: ['watchOS'], squares: 'shared' },
  };
  await writeFile(path.join(folder, 'icon.json'), `${JSON.stringify(document, null, 2)}\n`);
  return folder;
}
