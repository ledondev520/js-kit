import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** One picture in an image set, as its Contents.json names it. */
export type CatalogImage = {
  readonly filename: string;
  readonly idiom: string;
  readonly platform?: string;
  readonly scale?: '1x' | '2x';
  readonly size?: string;
};

/** A picture in a layer or a shelf, at normal size. It is written at twice the size too. */
export type LayerPicture = {
  readonly name: string;
  render(width: number, height: number): Promise<Buffer>;
};

const INFO: { readonly author: string; readonly version: number } = { author: 'xcode', version: 1 };

/** The sizes a Mac icon has in an asset catalog. Two sizes at normal and double scale can share a file. */
export const MAC_SIZES: readonly number[] = [16, 32, 128, 256, 512];

/** The name Xcode gives a TV app's icon and shelf pictures. */
export const TV_SET: string = 'App Icon & Top Shelf Image.brandassets';

/** What a TV app needs, with its size in points. */
export const TV_ICONS: readonly (readonly [name: string, width: number, height: number])[] = [
  ['App Icon - App Store', 1280, 768],
  ['App Icon', 400, 240],
];
export const TV_SHELVES: readonly (readonly [name: string, role: string, width: number, height: number])[] = [
  ['Top Shelf Image Wide', 'top-shelf-image-wide', 2320, 720],
  ['Top Shelf Image', 'top-shelf-image', 1920, 720],
];

/** Empties and makes a folder that one set owns, so no picture of an older icon stays in it. */
export async function freshFolder(folder: string): Promise<void> {
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
}

/** Writes a folder's Contents.json. */
export async function writeContents(folder: string, contents: Readonly<Record<string, unknown>>): Promise<void> {
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'Contents.json'), `${JSON.stringify({ ...contents, info: INFO }, null, 2)}\n`);
}

/** Writes an image set for Apple TV, at normal and double scale. */
export async function writeTvImageSet(folder: string, picture: LayerPicture, width: number, height: number): Promise<void> {
  await mkdir(folder, { recursive: true });
  let images: CatalogImage[] = [];
  for (const [scale, factor] of [['1x', 1], ['2x', 2]] as const) {
    const filename: string = `${picture.name}@${scale}.png`;
    await writeFile(path.join(folder, filename), await picture.render(width * factor, height * factor));
    images.push({ filename, idiom: 'tv', scale });
  }
  await writeContents(folder, { images });
}

/** Writes a TV icon of layers. The first layer is in front. */
export async function writeTvStack(folder: string, layers: readonly LayerPicture[], width: number, height: number): Promise<void> {
  await writeContents(folder, { layers: layers.map((layer: LayerPicture): { filename: string } => ({ filename: `${layer.name}.imagestacklayer` })) });
  for (const layer of layers) {
    const home: string = path.join(folder, `${layer.name}.imagestacklayer`);
    await writeContents(home, {});
    await writeTvImageSet(path.join(home, 'Content.imageset'), layer, width, height);
  }
}
