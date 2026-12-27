# @uppercut-labs/apple-icon-assets

Makes an app's icon for iPhone, Apple Watch, Mac and Apple TV from one picture, in the forms Xcode takes: an asset catalog, a layered TV icon with its top shelf pictures, and an Icon Composer document. It also checks the icons a project already has: a picture that is missing, cut off, the wrong size or transparent where the App Store refuses it.

It draws with [`@uppercut-labs/app-icon-generator`](https://www.npmjs.com/package/@uppercut-labs/app-icon-generator), which makes the plain formats (ICO, ICNS, web, Android, Linux). Use that one alone when you need no asset catalog, or an `.icns` for a Mac app that is put together without Xcode.

## Install

```sh
npm install --save-dev @uppercut-labs/apple-icon-assets
```

Node 22 or later. It needs neither a Mac nor Xcode.

## Use

```console
$ npx apple-icon-assets make logo.svg --background '#101820' --out App --targets ios,macos,tvos,icon
App/Assets.xcassets/AppIcon.appiconset
App/Assets.xcassets/App Icon & Top Shelf Image.brandassets
App/AppIcon.icon
$ npx apple-icon-assets check App
3 icons checked, nothing wrong
```

| Target | What it writes |
| --- | --- |
| `ios`, `watchos` | One 1024 pixel picture in `AppIcon.appiconset`, the art on the background, without an alpha channel |
| `macos` | The ten Mac sizes in the same set, with the Mac's rounded shape and margin |
| `tvos` | A layered icon in both sizes, art above background, and both top shelf pictures |
| `icon` | `AppIcon.icon`, a document for Icon Composer, from which Xcode 26 and later makes every size and appearance |

| Option of `make` | What it does |
| --- | --- |
| `--background #rrggbb` | The colour behind the art |
| `--out DIR` | The folder that gets `Assets.xcassets` and the `.icon` |
| `--targets LIST` | Any of the above, with commas |
| `--name NAME` | The icon's name (default `AppIcon`) |
| `--small-art FILE` | Simpler art for the Mac's sizes up to 64 pixels |
| `--mac-shape as-is` | For art that has its own shape and margin |

`check PATH` looks at every `.appiconset`, `.brandassets`, `.icon` and `.icns` at or below a path.

| Exit code | Meaning |
| --- | --- |
| 0 | Done, or nothing is wrong |
| 1 | Something is wrong, or there was no icon to check |
| 2 | Wrong use, or art that cannot be used |

From code: `makeIcons(options)` gives the paths it wrote, `checkIcons(path)` gives `{ checked, problems }`.

## What the check finds

- A picture that `Contents.json` names but that is missing, cut off or not the size the entry says, and one in the folder that nothing names.
- A size without a picture, and a Mac size that is not there at all.
- An alpha channel in the 1024 pixel icon, also when nothing shows through. Dark and tinted variants may have one.
- A TV icon that lacks one of its four parts, has fewer than 2 or more than 5 layers, or can be seen through at the back.
- A picture that an Icon Composer document names but does not have, also for a single appearance.
- An `.icns` that is cut off, has a picture of another size than its type says, or none of 512 pixels or more.
- An `.icns` with a PNG in `icp4`, `icp5` or `icp6`. macOS shows those three scrambled when the file is the icon of an app.

## Rules and limits

- The art is square, and an SVG or at least 1024 pixels wide. For `tvos` and `icon` it needs a transparent ground, because it lies above the background there.
- A set that was there is replaced whole, so no old picture stays in it. Everything else in the catalog is left alone.
- It writes two layers for a TV and one for Icon Composer. For more depth, open the result there.
- Give a Watch app its own `--out`. In one set with the Mac's sizes, Xcode's compiler warns about the Watch picture when it builds for the Mac.
- PNG and JPEG pictures are measured. Of an SVG, only that it is there.

## Tests

```sh
npm install && npm test
npm run test:xcode
```

The first looks at the files down to single pixels and runs on Linux, macOS and Windows. The second needs a Mac with Xcode: `actool`, Xcode's own compiler, compiles every kind of icon and may not complain. It passes with Xcode 27.2 for iPhone, Watch, Mac, TV and Icon Composer.

## License

MIT
