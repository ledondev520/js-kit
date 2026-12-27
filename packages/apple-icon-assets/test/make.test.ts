import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';
import { checkIcons, makeIcons, type MakeOptions, type Target } from '../src/index.js';
import { ART, BACKGROUND, pixel, shape, workFolder } from './pictures.js';

let folder: string = '';

beforeEach(async (): Promise<void> => {
  folder = await workFolder();
});

function options(targets: readonly Target[], more: Partial<MakeOptions> = {}): MakeOptions {
  return { art: path.join(folder, 'art.svg'), background: BACKGROUND, out: folder, targets, ...more };
}

async function json(...place: readonly string[]): Promise<unknown> {
  const value: unknown = JSON.parse(await readFile(path.join(folder, ...place), 'utf8'));
  return value;
}

describe('makeIcons', (): void => {
  it('makes everything from one picture, and all of it passes the check', async (): Promise<void> => {
    const written: readonly string[] = await makeIcons(options(['ios', 'watchos', 'macos', 'tvos', 'icon']));
    expect(written.map((file: string): string => path.relative(folder, file).replaceAll('\\', '/'))).toEqual([
      'Assets.xcassets/AppIcon.appiconset',
      'Assets.xcassets/App Icon & Top Shelf Image.brandassets',
      'AppIcon.icon',
    ]);
    const result: Awaited<ReturnType<typeof checkIcons>> = await checkIcons(folder);
    expect(result.problems).toEqual([]);
    expect(result.checked).toHaveLength(3);
  }, 60_000);

  it('gives the phone and the watch one full picture without an alpha channel', async (): Promise<void> => {
    await makeIcons(options(['ios', 'watchos']));
    const large: string = path.join(folder, 'Assets.xcassets/AppIcon.appiconset/icon-1024.png');
    expect(await shape(large)).toBe('1024x1024');
    expect(await pixel(large, 0, 0)).toEqual([0x10, 0x18, 0x20, 255]);
    expect(await pixel(large, 512, 512)).toEqual([255, 0, 0, 255]);
    expect(await json('Assets.xcassets/AppIcon.appiconset/Contents.json')).toEqual({
      images: [
        { filename: 'icon-1024.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
        { filename: 'icon-1024.png', idiom: 'universal', platform: 'watchos', size: '1024x1024' },
      ],
      info: { author: 'xcode', version: 1 },
    });
  });

  it('draws the Mac shape: a clear margin, round corners, the background, the art', async (): Promise<void> => {
    await makeIcons(options(['macos']));
    const set: string = path.join(folder, 'Assets.xcassets/AppIcon.appiconset');
    const large: string = path.join(set, 'mac-1024.png');
    expect((await pixel(large, 50, 512))[3]).toBe(0);
    expect((await pixel(large, 105, 105))[3]).toBe(0);
    expect(await pixel(large, 105, 512)).toEqual([0x10, 0x18, 0x20, 255]);
    expect(await pixel(large, 512, 512)).toEqual([255, 0, 0, 255]);
    expect((await readdir(set)).filter((file: string): boolean => file.endsWith('.png'))).toHaveLength(7);
    expect(await shape(path.join(set, 'mac-16.png'))).toBe('16x16 with alpha');
  });

  it('takes simpler art for the small Mac sizes, and leaves art alone that has its own shape', async (): Promise<void> => {
    const small: string = path.join(folder, 'small.svg');
    await writeFile(small, ART.replace('#ff0000', '#0000ff'));
    await makeIcons(options(['macos'], { smallArt: small, macShape: 'as-is' }));
    const set: string = path.join(folder, 'Assets.xcassets/AppIcon.appiconset');
    expect(await pixel(path.join(set, 'mac-64.png'), 32, 32)).toEqual([0, 0, 255, 255]);
    expect(await pixel(path.join(set, 'mac-128.png'), 64, 64)).toEqual([255, 0, 0, 255]);
    expect((await pixel(path.join(set, 'mac-128.png'), 0, 0))[3]).toBe(0);
  });

  it('puts the art of a TV icon on a layer of its own, above an opaque ground', async (): Promise<void> => {
    await makeIcons(options(['tvos']));
    const set: string = path.join(folder, 'Assets.xcassets/App Icon & Top Shelf Image.brandassets');
    const layer = (name: string): string => path.join(set, 'App Icon.imagestack', `${name}.imagestacklayer`, 'Content.imageset', `${name}@2x.png`);
    expect(await shape(layer('Front'))).toBe('800x480 with alpha');
    expect((await pixel(layer('Front'), 5, 5))[3]).toBe(0);
    expect(await pixel(layer('Front'), 400, 240)).toEqual([255, 0, 0, 255]);
    expect(await shape(layer('Back'))).toBe('800x480');
    expect(await shape(path.join(set, 'Top Shelf Image Wide.imageset', 'shelf@2x.png'))).toBe('4640x1440');
    expect(await shape(path.join(set, 'App Icon - App Store.imagestack/Back.imagestacklayer/Content.imageset/Back@1x.png'))).toBe('1280x768');
  }, 60_000);

  it('writes the background into the Icon Composer document', async (): Promise<void> => {
    await makeIcons(options(['icon'], { name: 'Shop Icon' }));
    expect(await json('Shop Icon.icon/icon.json')).toMatchObject({ fill: { solid: 'srgb:0.06275,0.09412,0.12549,1.00000' } });
    expect(await shape(path.join(folder, 'Shop Icon.icon/Assets/art.png'))).toBe('1024x1024 with alpha');
  });

  it('replaces its own set whole and leaves the rest of the catalog alone', async (): Promise<void> => {
    const catalog: string = path.join(folder, 'Assets.xcassets');
    await mkdir(path.join(catalog, 'AppIcon.appiconset'), { recursive: true });
    await mkdir(path.join(catalog, 'Logo.imageset'), { recursive: true });
    await writeFile(path.join(catalog, 'AppIcon.appiconset/old.png'), 'old');
    await makeIcons(options(['ios']));
    await expect(access(path.join(catalog, 'AppIcon.appiconset/old.png'))).rejects.toThrow('ENOENT');
    await access(path.join(catalog, 'Logo.imageset'));
  });

  it.each([
    ['a colour name', { background: 'black' }, /colour such as #101820/],
    ['a path as a name', { name: '../AppIcon' }, /the name may have/],
    ['no target', { targets: [] }, /at least one target/],
    ['missing art', { art: '/no/art.svg' }, /ENOENT/],
  ] as const)('refuses %s and writes nothing', async (_: string, change: Partial<MakeOptions>, message: RegExp): Promise<void> => {
    await expect(makeIcons({ ...options(['ios']), ...change })).rejects.toThrow(message);
    expect(await readdir(folder)).toEqual(['art.svg']);
  });

  it('refuses art that is not square, too small, or has no clear ground for layers', async (): Promise<void> => {
    const picture = async (name: string, width: number, height: number): Promise<string> => {
      const file: string = path.join(folder, name);
      await sharp({ create: { width, height, channels: 3, background: '#ff0000' } }).toFile(file);
      return file;
    };
    await expect(makeIcons(options(['ios'], { art: await picture('wide.png', 1200, 1024) }))).rejects.toThrow('1200 by 1024');
    await expect(makeIcons(options(['ios'], { art: await picture('small.png', 512, 512) }))).rejects.toThrow('512 pixels wide');
    await expect(makeIcons(options(['tvos'], { art: await picture('solid.png', 1024, 1024) }))).rejects.toThrow('transparent ground');
  });
});
