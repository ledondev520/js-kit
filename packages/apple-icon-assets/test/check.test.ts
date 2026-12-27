import { copyFile, mkdir, readFile, rm, truncate, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { packIcns } from '@uppercut-labs/app-icon-generator';
import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';
import { checkIcons, makeIcons, runCli, type CheckResult } from '../src/index.js';
import { BACKGROUND, workFolder } from './pictures.js';

let folder: string = '';
let set: string = '';
let tv: string = '';

beforeEach(async (): Promise<void> => {
  folder = await workFolder();
  set = path.join(folder, 'Assets.xcassets/AppIcon.appiconset');
  tv = path.join(folder, 'Assets.xcassets/App Icon & Top Shelf Image.brandassets');
});

async function make(targets: string): Promise<void> {
  const code: number = await runCli(['make', path.join(folder, 'art.svg'), '--background', BACKGROUND, '--out', folder, '--targets', targets], quiet().output);
  expect(code).toBe(0);
}

type Quiet = {
  readonly lines: readonly string[];
  readonly output: { readonly log: (line: string) => void; readonly error: (line: string) => void };
};

function quiet(): Quiet {
  let lines: string[] = [];
  const keep = (line: string): void => {
    lines.push(line);
  };
  return { lines, output: { log: keep, error: keep } };
}

async function problems(): Promise<readonly string[]> {
  const result: CheckResult = await checkIcons(folder);
  return result.problems.map((problem: string): string => problem.slice(problem.indexOf(': ') + 2));
}

async function replaceIn(file: string, from: string, to: string): Promise<void> {
  const text: string = await readFile(file, 'utf8');
  expect(text).toContain(from);
  await writeFile(file, text.replace(from, to));
}

async function plain(file: string, width: number, height: number, channels: 3 | 4 = 3): Promise<void> {
  await sharp({ create: { width, height, channels, background: '#ff0000' } }).toFile(file);
}

describe('checkIcons on an app icon set', (): void => {
  it('names a picture that is missing, cut off, the wrong size, or left over', async (): Promise<void> => {
    await make('ios,macos');
    await unlink(path.join(set, 'mac-32.png'));
    await truncate(path.join(set, 'mac-128.png'), 60);
    await plain(path.join(set, 'mac-512.png'), 500, 500);
    await plain(path.join(set, 'old.png'), 10, 10);
    expect(await problems()).toEqual([
      'mac-32.png is missing',
      'mac-128.png is not a whole PNG or JPEG file',
      'mac-512.png is 500x500, not 512x512',
      'old.png is in the folder, but Contents.json does not name it',
    ]);
  });

  it('refuses an alpha channel in the phone icon, also when nothing shows through', async (): Promise<void> => {
    await make('ios');
    await plain(path.join(set, 'icon-1024.png'), 1024, 1024, 4);
    expect(await problems()).toEqual(['icon-1024.png has an alpha channel, which the App Store refuses']);
  });

  it('allows it in a dark variant', async (): Promise<void> => {
    await make('ios');
    await plain(path.join(set, 'dark.png'), 1024, 1024, 4);
    const dark: string = '{ "appearances": [{ "appearance": "luminosity", "value": "dark" }], "filename": "dark.png", "idiom": "universal", "size": "1024x1024" }, ';
    await replaceIn(path.join(set, 'Contents.json'), '"images": [', `"images": [ ${dark}`);
    expect(await problems()).toEqual([]);
  });

  it('names a slot without a picture and a Mac size that is not there', async (): Promise<void> => {
    await make('macos');
    await replaceIn(path.join(set, 'Contents.json'), '"filename": "mac-16.png",', '');
    await replaceIn(path.join(set, 'Contents.json'), '"size": "512x512"', '"size": "256x256"');
    expect(await problems()).toEqual([
      'has no picture for mac 16x16 1x',
      'mac-512.png is 512x512, not 256x256',
      'mac-16.png is in the folder, but Contents.json does not name it',
      'has no Mac picture for 512x512 at 1x',
    ]);
  });

  it('refuses a set without a picture, and one without a readable Contents.json', async (): Promise<void> => {
    await mkdir(set, { recursive: true });
    await writeFile(path.join(set, 'Contents.json'), '{"images": []}');
    expect(await problems()).toEqual(['names no picture', 'has neither a 1024x1024 picture nor pictures for the Mac']);
    await writeFile(path.join(set, 'Contents.json'), '{"images": [');
    expect(await problems()).toEqual(['has no Contents.json that can be read']);
  });
});

describe('checkIcons on the others', (): void => {
  it('names what is wrong with a TV icon', async (): Promise<void> => {
    await make('tvos');
    const stack: string = path.join(tv, 'App Icon.imagestack');
    await copyFile(path.join(stack, 'Front.imagestacklayer/Content.imageset/Front@1x.png'), path.join(stack, 'Back.imagestacklayer/Content.imageset/Back@1x.png'));
    await rm(path.join(tv, 'Top Shelf Image.imageset/shelf@2x.png'));
    await replaceIn(path.join(tv, 'App Icon - App Store.imagestack/Contents.json'), '"filename": "Front.imagestacklayer"', '"name": "Front"');
    await replaceIn(path.join(tv, 'Contents.json'), '"role": "top-shelf-image-wide"', '"role": "top-shelf"');
    expect(await problems()).toEqual([
      'App Icon.imagestack: Back.imagestacklayer: is the last layer, so nothing may show through it',
      'has no top-shelf-image-wide of 2320x720',
      'Top Shelf Image.imageset: shelf@2x.png is missing',
    ]);
    await writeFile(path.join(stack, 'Contents.json'), '{"layers": [{"filename": "Back.imagestacklayer"}]}');
    expect(await problems()).toContain('App Icon.imagestack: has 1 layers, but a TV icon has 2 to 5');
  }, 60_000);

  it('names a picture that an Icon Composer document lacks, also one for a single appearance', async (): Promise<void> => {
    await make('icon');
    const document: string = path.join(folder, 'AppIcon.icon/icon.json');
    await replaceIn(document, '"image-name": "art.png"', '"image-name": "art.png", "image-name-specializations": [{ "appearance": "dark", "value": "night.png" }]');
    expect(await problems()).toEqual(['night.png is missing']);
    await writeFile(document, '{"groups": []}');
    expect(await problems()).toEqual(['names no picture']);
  });

  it('looks into an icns file', async (): Promise<void> => {
    const file: string = path.join(folder, 'AppIcon.icns');
    const picture = (size: number): Promise<Buffer> => sharp({ create: { width: size, height: size, channels: 4, background: '#ff0000' } }).png().toBuffer();
    const whole: Buffer = packIcns([{ type: 'ic09', data: await picture(512) }]);
    await writeFile(file, whole);
    expect(await problems()).toEqual([]);
    await writeFile(file, whole.subarray(0, -1));
    expect(await problems()).toEqual(['is not a whole icns file']);
    await writeFile(file, packIcns([{ type: 'icp4', data: await picture(16) }, { type: 'ic09', data: await picture(512) }]));
    expect(await problems()).toEqual(['the picture icp4 is a PNG, which macOS shows scrambled in an app']);
    const small: Buffer = await picture(64);
    await writeFile(file, packIcns([{ type: 'ic07', data: small }]));
    expect(await problems()).toEqual(['the picture ic07 is 64x64, not 128x128', 'has no picture of 512 pixels or more']);
  });
});

describe('the command', (): void => {
  it('fails when there was no icon to check', async (): Promise<void> => {
    let { lines, output }: Quiet = quiet();
    expect(await runCli(['check', folder], output)).toBe(1);
    expect(lines).toContain(`apple-icon-assets: there is no icon at ${folder}`);
  });

  it('prints each problem and exits with 1, or 0 when nothing is wrong', async (): Promise<void> => {
    await makeIcons({ art: path.join(folder, 'art.svg'), background: BACKGROUND, out: folder, targets: ['ios'] });
    let good: Quiet = quiet();
    expect(await runCli(['check', set], good.output)).toBe(0);
    expect(good.lines).toEqual(['1 icon checked, nothing wrong']);
    await unlink(path.join(set, 'icon-1024.png'));
    let bad: Quiet = quiet();
    expect(await runCli(['check', folder], bad.output)).toBe(1);
    expect(bad.lines).toEqual(['Assets.xcassets/AppIcon.appiconset: icon-1024.png is missing', '1 icon checked, 1 wrong']);
  });

  it.each([
    [[]],
    [['draw']],
    [['make', 'art.svg']],
    [['make', 'art.svg', '--background', '#000000', '--out', '.', '--targets', 'ios,android']],
    [['make', 'art.svg', '--background', '#000000', '--out', '.', '--targets', 'macos', '--mac-shape', 'square']],
    [['make', 'art.svg', '--colour', 'red']],
    [['check']],
    [['check', '/no/such/folder']],
  ])('exits with 2 on wrong use: %j', async (args: readonly string[]): Promise<void> => {
    expect(await runCli(args, quiet().output)).toBe(2);
  });
});
