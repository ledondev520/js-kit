import sharp from 'sharp';

const LONGEST_COPY = 128;
const SHORTEST_RUN = 3;
const LONGEST_RUN = 130;

/**
 * Turns a PNG into what an ICNS file holds for 16 and 32 pixels (`ic04` and `ic05`): the letters ARGB, then the
 * alpha, red, green and blue bytes, each channel packed on its own.
 */
export async function packArgb(png: Uint8Array): Promise<Buffer> {
  const pixels = await sharp(png).toColourspace('srgb').ensureAlpha().raw({ depth: 'uchar' }).toBuffer();
  const channels = [3, 0, 1, 2].map((offset) => packBytes(pixels.filter((_, index) => index % 4 === offset)));
  // iconutil loses the last value of a file that ends with it, so one byte without a meaning follows.
  return Buffer.concat([Buffer.from('ARGB', 'latin1'), ...channels, Buffer.from([0])]);
}

/** A number n below 128 stands before n + 1 bytes to copy; from 128 on, the next byte is repeated n - 125 times. */
export function packBytes(data: Uint8Array): Buffer {
  const packed: number[] = [];
  let at = 0;
  while (at < data.length) {
    const run = runLength(data, at);
    if (run >= SHORTEST_RUN) {
      packed.push(0x80 + run - SHORTEST_RUN, data[at]);
      at += run;
      continue;
    }
    const start = at;
    while (at < data.length && at - start < LONGEST_COPY && runLength(data, at) < SHORTEST_RUN) at += 1;
    packed.push(at - start - 1, ...data.subarray(start, at));
  }
  return Buffer.from(packed);
}

function runLength(data: Uint8Array, start: number): number {
  let end = start + 1;
  while (end < data.length && end - start < LONGEST_RUN && data[end] === data[start]) end += 1;
  return end - start;
}
