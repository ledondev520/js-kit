import sharp, { type Metadata, type Stats } from 'sharp';

/** What a picture file says about itself. */
export type PictureFacts = {
  readonly width: number;
  readonly height: number;
  /** The file has an alpha channel, even when every pixel in it is opaque. */
  readonly hasAlpha: boolean;
};

const PNG_START: Buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const PNG_END: Buffer = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const JPEG_START: Buffer = Buffer.from([0xff, 0xd8, 0xff]);
const JPEG_END: Buffer = Buffer.from([0xff, 0xd9]);

/** The facts of a PNG or JPEG, or undefined when it is neither or was cut off. */
export async function readPicture(data: Buffer): Promise<PictureFacts | undefined> {
  if (!isWhole(data)) return undefined;
  const found: Metadata | undefined = await sharp(data)
    .metadata()
    .catch((): undefined => undefined);
  if (found?.width === undefined || found.height === undefined) return undefined;
  return { width: found.width, height: found.height, hasAlpha: found.hasAlpha === true };
}

/** A picture that is cut off still tells its size, so its end is looked at too. */
function isWhole(data: Buffer): boolean {
  const isPng: boolean = data.subarray(0, 4).equals(PNG_START) && data.subarray(-8).equals(PNG_END);
  const isJpeg: boolean = data.subarray(0, 3).equals(JPEG_START) && data.subarray(-2).equals(JPEG_END);
  return isPng || isJpeg;
}

/** Whether some pixel lets the ground through. */
export async function isSeeThrough(picture: string | Buffer): Promise<boolean> {
  const { isOpaque }: Stats = await sharp(picture).stats();
  return !isOpaque;
}

/** Whether the bytes are an SVG drawing, which has no pixels. */
export function isSvg(data: Buffer): boolean {
  return data.toString('utf8', 0, 1024).includes('<svg');
}
