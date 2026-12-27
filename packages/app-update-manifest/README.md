# @uppercut-labs/app-update-manifest

One rule for the file an app reads to learn about a new version, for Android and for desktop apps: a JSON schema, a reader, the decision whether to offer an update, signed manifests, and a command that makes and checks the file.

Written per app, these files all say the same thing in other words: `size` or `sizeBytes`, a path or a full address, a version code or none. Their readers disagree too, about what counts as a version and which addresses are safe. Here the rule is written down once, with shared cases. The reader also opens five older shapes, so a file that is already published does not have to change first.

The Python package `uppercut-app-update-manifest` reads the same files, decides by the same rule and passes the same cases.

## Install

```sh
npm install @uppercut-labs/app-update-manifest
```

Node 22 or later. No dependencies. The reader, the decision and `openEnvelope` also run in a browser, in Electron and in Cloudflare Workers; what needs a disk is in `@uppercut-labs/app-update-manifest/node`.

## Make a manifest

```sh
npx app-update make --app com.example.radio --url https://get.example.com/radio/update.json \
  --file android=out/radio-1.4.0.apk --signer android=8ef79ec31de8... \
  --notes "Plays again after a call." --output update.json
```

```json
{
  "format": "app-update/1",
  "app": "com.example.radio",
  "version": "1.4.0",
  "version_code": 14,
  "released": "2026-12-26T22:22:05.083Z",
  "notes": "Plays again after a call.",
  "files": [
    {
      "target": "android",
      "name": "radio-1.4.0.apk",
      "url": "radio-1.4.0.apk",
      "size": 8523,
      "sha256": "fbae4cf827973cc8b75042b5bb9299bdc6d27a3ea046c7bb400f9365465cfc98",
      "min_system": "26",
      "signer_sha256": "8ef79ec31de886947be28690b9c9067c0e617ebe9ffe98a2d067d68cf9116b28"
    }
  ]
}
```

The command measures each file. From an APK it also takes the package name, version, version code, minimum system and signer, with `aapt2` and `apksigner` from `ANDROID_HOME` or the `PATH`. It does so for every `.apk` and for whatever the `android` file is called. It refuses a debug build, another app's APK, and an APK signed by another key than `--signer` or the `--previous` manifest names. A valid signature by the wrong key is a mistake every phone would refuse, so without either of the two it stops and tells you who signed the file.

For a desktop app, name each file and the version: `--version 1.4.0 --file windows-x64=out/Notes.exe --file linux-x64-deb=out/notes.deb --base /download/1.4.0/`.

## Check a manifest

```sh
npx app-update check --app com.example.radio --url https://get.example.com/radio/update.json --files out update.json
```

```text
radio-1.4.0.apk: file-size: is 8525 bytes, not 8523
app-update: 1 problem, com.example.radio 1.4.0
```

| Command | What it does |
| --- | --- |
| `make --file TARGET=PATH...` | Writes a manifest, if it passes the check |
| `check MANIFEST` | Says whether a manifest may go out |
| `convert MANIFEST` | Writes an older shape as the rule's own |

| Option | What it does |
| --- | --- |
| `--app`, `--url` | Whose manifest it is, and where apps read it from. Always needed |
| `--allow PREFIX` | Files may come from here and not from the manifest's own host. Repeat it for more |
| `--previous MANIFEST` | The new one must be newer, signed by the same key and have a file for the same targets |
| `--files DIRECTORY` | `check` measures the files too. With none to measure it fails |
| `--key FILE` | Takes only a manifest signed with this Ed25519 key |
| `--sign-key FILE` | `make` writes a signed manifest |
| `--older` | `check` takes an older shape as it is |
| `--json` | The answer of `check` as JSON |

`app-update --help` has the rest. Exit codes: 0 it may go out, 1 it may not, 2 wrong usage, a file that cannot be opened or an APK that was refused. `--output` replaces the old file in one step, and leaves it alone when anything is wrong.

## Read one in an app

```ts
import { decideUpdate, readUpdate } from "@uppercut-labs/app-update-manifest";

const read = readUpdate(text, { app: "com.example.radio", manifestUrl });
if (read.kind === "update") {
  const decision = decideUpdate(read.update, {
    version: "1.3.0",
    versionCode: 13,
    targets: ["android"],
    system: "35",
  });
  // { kind: "offer", version: "1.4.0", file: { url: "https://get.example.com/radio/radio-1.4.0.apk", ... } }
}
```

| Function | What it does |
| --- | --- |
| `readUpdate(text, options)` | Reads a manifest: `update`, `none` or `refused` |
| `decideUpdate(update, installed)` | Says whether to offer it |
| `isCheckDue(lastAttemptMs, nowMs, intervalMs)` | Whether it is time to ask again |
| `openEnvelope(text, keys)` | Gives a signed manifest back when the signature holds |
| `judgeUpdate(text, options)`, `writeUpdate(update)` | What `check` and `make` do, without files |
| `isIntact(path, file)`, from `/node` | Whether a download is the file the manifest promised |
| `measureFile`, `readApk`, `signUpdate`, `publicKeyOf`, from `/node` | The parts of `make` |

`readUpdate` never throws for what a manifest holds. A refusal names the rule and the field. A decision is one of: offer, current, system too old, no file for this computer, cannot compare. The app still does the download, the limits on time and size while it runs, and the installing.

## The rule

1. The file is one JSON object of at most 256 KiB, nested at most 64 deep, with no number past what a double holds and no half of a character such as `\ud800`. `format` is `app-update/1`.
2. `app` names the app. A reader refuses a manifest for another one.
3. `version` is Semantic Versioning, `1.4.0` or `1.4.0-beta.2`, with at most nine digits in each number. A pre-release is older than its release, and `+build` does not count.
4. `version_code` is Android's own number, 1 to 2100000000. When the manifest and the installed app both have one, it alone decides which is newer. An `android` file needs it.
5. `released` is a date, or a time in UTC that ends in `Z`. `channel`, `notes`, `notes_url` and `page` may be left out. The last two are https addresses in ASCII, and `page` is where a person can get the new version.
6. Each of the `files` has a `target`, a `name`, a `size` in bytes and a `sha256` in small letters. One target has one file, and the order of the files means nothing.
7. `url` is a name beside the manifest, a path on its host, or a full address. It has no query, no escapes and no `..`. It must be on the manifest's own host, or begin with an address the app itself allows. Only https counts, or plain http on the same computer (from an Android emulator, `10.0.2.2`). A file may go without one when the manifest has a `page`.
8. `min_system` is the oldest system the file runs on, as text in that system's own numbers: `26` for an Android API level, `13.0`, `10.0.19041`. In the system an app says it runs on, a part that is no number counts as 0: `6.8.0-45-generic` is 6.8.0.
9. `signer_sha256` is the SHA-256 of the certificate the file is signed with. An `android` file needs it, and it does not change from one release to the next.
10. An app never offers a version older than its own.
11. Readers pass over fields they do not know, and take a digest in capitals or with colons. Writers write neither, and `check` reports both.

Common targets are `android`, `windows-x64`, `macos-arm64`, `linux-x64-deb` and `linux-x64-tar`. An app lists the ones it can install, best first.

### Signed manifests

A checksum in a manifest only proves that a download is what the manifest says. Where whoever can change the server must not be able to push a version, sign the manifest: `make --sign-key` puts it in an envelope with an Ed25519 signature over its exact bytes.

```json
{ "format": "app-update-envelope/1", "key_id": "ed25519:64537f3f344efc7f", "payload": "<base64>", "signature": "<base64>" }
```

`openEnvelope(text, keys)` gives the manifest back only when the signature holds, for `readUpdate` to read. A reader that is handed an envelope refuses it with the rule `signed`. Android refuses an update signed by another key by itself, so there the certificate does this job.

## Older shapes

| Shape | How it looks |
| --- | --- |
| `files-map` | `{version, released, notes, download, files: {"windows-x64": {name, sha256, size}}}`. The app shows a notice and opens the page |
| `apps-map` | `{schemaVersion: 1, apps: {"com.example.radio": {versionCode, versionName, url, sha256, sizeBytes}}}`. Several apps in one file |
| `hub-release` | `{version_code, version_name, sha256, size, url, published_at}`. One app, and `url` is a path |
| `feed-release` | `{versionCode, versionName, size, sha256, notes, downloadPath}`, and where it is stored also `appId`, `packageName`, `certSha256` and `publishedAt` |
| `product-release` | `{format: "NAME-release/1", product, channel, version, published_at, artifacts: [{target, kind, file, size, sha256}]}`, mostly in a signed `NAME-release-envelope/1`. `win32-x64` with `windows-portable` becomes the target `windows-x64-portable` |

To move an app over, first release a version that reads with this package. It opens the old file. Change what the server publishes only when no installed copy still has the old reader, because an old reader cannot open the new file.

## Limits

- A manifest without a signature is as safe as its server. An old signed one that is served again is not offered, but the app cannot tell that a newer one is being held back.
- An APK whose signing key was rotated has two signers, and is refused.
- An APK can be read on Linux and macOS only, because `apksigner` is a batch file on Windows. Everything else runs there too.
- `files-map` and `hub-release` do not name their app, and `feed-release` may leave it out, so the reader cannot tell that such a file is another app's. The rule's own shape always names it.
- `signer_sha256` is what `make` and `check --files` hold an APK to. The reader passes it on and does not open a download to compare: Android does that when it installs, and for other systems nothing here does.
- A field that is there twice counts by its last value. When the first one breaks rule 1, this reader does not see it, and one in another language may refuse the file.
- A GitHub release is not a manifest. Attach `update.json` to the release, and `/releases/latest/download/update.json` always gives the newest.

## The cases

`cases/manifests.json` has what a manifest holds and what a reader must make of it, `cases/versions.json` the order of versions, `cases/decisions.json` what an app does with an update. The package exports them and the schema, for a reader in another language: `@uppercut-labs/app-update-manifest/cases/manifests.json`, `/schema.json`.

## Tests

```sh
npm install && npm test
npm run test:android
```

The first runs the cases and the command, with real files and with signatures that openssl checks where it can. It runs on Linux, macOS and Windows. The second signs small APKs with keys made for the test and needs `aapt2`, `apksigner` and `keytool` on the `PATH`. It was run on macOS with build tools 35, 36 and 37.

## License

MIT
