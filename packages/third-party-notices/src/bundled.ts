import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { type InstalledPackage, locatePackage, packageIn, packageOfFile, readManifest, uniquePackages } from "./package-folder.js";

/** One file of a Rollup, Rolldown or Vite build, as its `generate` and `generateBundle` give it. */
export type BundleFile = {
  readonly type: "chunk" | "asset";
  /** On a chunk: the files it was made from. */
  readonly moduleIds?: readonly string[];
  /** On an asset, such as a font: the files it is a copy of. */
  readonly originalFileNames?: readonly string[];
};

/** The part of esbuild's metafile that says which files gave bytes to an output. */
export type EsbuildMetafile = {
  readonly outputs: Readonly<Record<string, { readonly inputs: Readonly<Record<string, { readonly bytesInOutput: number }>> }>>;
};

const STYLESHEET: RegExp = /\.(?:css|scss|sass|less|styl)$/i;
/** What Sass and Less add to a name that is written without an ending. */
const STYLESHEET_ENDINGS: readonly string[] = [".scss", ".sass", ".css", ".less"];

/** Helper code whose made-up module name does not start with its package, and where it can come from. */
const HELPER_SOURCES: readonly (readonly [prefix: string, packages: readonly string[]])[] = [
  // Vite 6 and 7 carry Rollup's CommonJS plugin inside them.
  ["commonjsHelpers", ["@rollup/plugin-commonjs", "vite"]],
  // Rolldown carries this one, for syntax that the target does not have.
  ["@oxc-project+runtime@", ["@oxc-project/runtime", "rolldown"]],
  ["__vite", ["vite"]],
  ["plugin-vue:", ["@vitejs/plugin-vue"]],
  ["tslib", ["tslib"]],
  ["rollupPluginBabelHelpers", ["@babel/helpers", "@rollup/plugin-babel"]],
];

/** The packages whose helper code a build writes in under a made-up module name. The first one installed is meant. */
function helperPackages(moduleName: string): readonly string[] {
  const known: readonly string[] | undefined = HELPER_SOURCES.find(([prefix]: readonly [string, readonly string[]]): boolean => moduleName.startsWith(prefix))?.[1];
  if (known !== undefined) return known;
  const name: string | undefined = /^(?:@[^/]+\/)?[^/:?]+(?=\/)/.exec(moduleName)?.[0];
  return name === undefined ? [] : [name];
}

/** A build tool's folder. pnpm puts Vite's own tools where only Vite finds them. */
function locateTool(root: string, name: string): string | undefined {
  const vite: string | undefined = locatePackage(root, "vite");
  return locatePackage(root, name) ?? (vite === undefined ? undefined : locatePackage(vite, name));
}

function packageName(specifier: string): string {
  return /^(?:@[^/]+\/)?[^/]+/.exec(specifier)?.[0] ?? specifier;
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** Says on the terminal what this cannot place, since a package left out without a word is the one thing it must not do. */
function warn(message: string): void {
  console.warn(`third-party-notices: ${message}. If it is not yours, write an entry for it`);
}

/** The file a stylesheet's path stands for. Sass and Less leave out the ending, and Sass the `_` of a partial. */
function stylesheetAt(path: string): string | undefined {
  const names: readonly string[] = [basename(path), `_${basename(path)}`];
  const beside: readonly string[] = names.flatMap((name: string): readonly string[] =>
    ["", ...STYLESHEET_ENDINGS].map((ending: string): string => join(dirname(path), `${name}${ending}`)),
  );
  const inside: readonly string[] = ["_index", "index"].flatMap((name: string): readonly string[] =>
    STYLESHEET_ENDINGS.map((ending: string): string => join(path, `${name}${ending}`)),
  );
  return [...beside, ...inside].find(isFile);
}

/** The names in what follows `@import` and its kin: a list, with or without quotes and `url()`, after Less's options. */
function namesIn(statement: string): readonly string[] {
  return statement
    .replace(/^\s*\([^)]*\)/, "")
    .split(",")
    .flatMap((part: string): readonly string[] => {
      const match: RegExpExecArray | null = /^\s*(?:url\(\s*(?:["']([^"']+)["']|([^"'\s)]+))|["']([^"']+)["'])/.exec(part);
      const name: string | undefined = match?.[1] ?? match?.[2] ?? match?.[3];
      // Sass writes a package as pkg:name, and webpack as ~name.
      return name === undefined ? [] : [name.replace(/^(?:pkg:|~(?!\/))/, "")];
    });
}

/** The stylesheet a bare import such as `@import "tailwindcss"` stands for, or the file it names inside the package. */
function importedStylesheet(folder: string, specifier: string): string {
  const inside: string = specifier.slice(packageName(specifier).length);
  return resolve(folder, inside === "" ? (readManifest(folder).stylesheet ?? "index.css") : `.${inside}`);
}

/**
 * The packages a stylesheet pulls in with `@import`, `@use`, `@forward`, `@plugin` or `@tailwind`. Bundlers paste these in
 * and leave them out of their module lists, so the stylesheet itself is read.
 */
function stylesheetPackages(path: string, seen: Set<string>): readonly InstalledPackage[] {
  const file: string | undefined = stylesheetAt(path);
  if (file === undefined || seen.has(file) || !STYLESHEET.test(file)) return [];
  seen.add(file);
  const source: string = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const specifiers: readonly string[] = [...source.matchAll(/@(import|use|forward|plugin|tailwind)\b([^;{}]*)/g)].flatMap(
    // `@tailwind base` is how Tailwind 3 writes its reset styles in.
    ([, rule = "", rest = ""]: RegExpExecArray): readonly string[] => (rule === "tailwind" ? ["tailwindcss"] : namesIn(rest)),
  );
  return specifiers.flatMap((specifier: string): readonly InstalledPackage[] => {
    if (/^(?:[a-z]+:|\/|#)/i.test(specifier)) return [];
    const beside: string = resolve(dirname(file), specifier);
    if (specifier.startsWith(".") || stylesheetAt(beside) !== undefined) {
      const owner: InstalledPackage | undefined = packageOfFile(beside);
      return [...(owner === undefined ? [] : [owner]), ...stylesheetPackages(beside, seen)];
    }
    const folder: string | undefined = locatePackage(dirname(file), packageName(specifier));
    if (folder === undefined) {
      warn(`${file} imports "${specifier}", which is no file beside it and no installed package`);
      return [];
    }
    const found: InstalledPackage | undefined = packageIn(folder);
    return [...(found === undefined ? [] : [found]), ...stylesheetPackages(importedStylesheet(folder, specifier), seen)];
  });
}

/** The packages a list of module ids belongs to. The app's own files are left out; a build tool's helper code is kept. */
export function modulePackages(root: string, moduleIds: readonly string[]): readonly InstalledPackage[] {
  let seenStylesheets: Set<string> = new Set<string>();
  const found: readonly InstalledPackage[] = [...new Set(moduleIds)].flatMap((id: string): readonly InstalledPackage[] => {
    const path: string = id.replace(/^\0/, "").replace(/[?#].*$/, "");
    if (id.startsWith("\0") && !path.includes("node_modules")) {
      for (const name of helperPackages(path)) {
        const folder: string | undefined = locateTool(root, name);
        const helper: InstalledPackage | undefined = folder === undefined ? undefined : packageIn(folder, true);
        if (helper !== undefined) return [helper];
      }
      // An absolute path is a wrapper that a bundler made around one of the app's own files.
      if (!isAbsolute(path)) warn(`the build holds helper code called "${path}", and the package it is from was not found`);
      return [];
    }
    const file: string = resolve(root, path);
    const owner: InstalledPackage | undefined = packageOfFile(file);
    return [...(owner === undefined ? [] : [owner]), ...stylesheetPackages(file, seenStylesheets)];
  });
  return uniquePackages(found);
}

export function bundleModuleIds(files: Iterable<BundleFile>): readonly string[] {
  return [...files].flatMap((file: BundleFile): readonly string[] =>
    file.type === "chunk" ? (file.moduleIds ?? []) : (file.originalFileNames ?? []),
  );
}

/** The packages in the output of Rollup's or Rolldown's `bundle.generate()`. */
export function bundlePackages(root: string, files: Iterable<BundleFile>): readonly InstalledPackage[] {
  return modulePackages(root, bundleModuleIds(files));
}

/** The packages esbuild put in its output. A file it read and dropped does not count. */
export function esbuildPackages(root: string, metafile: EsbuildMetafile): readonly InstalledPackage[] {
  const files: readonly string[] = Object.values(metafile.outputs).flatMap(
    ({ inputs }: EsbuildMetafile["outputs"][string]): readonly string[] =>
      Object.entries(inputs)
        .filter(([, { bytesInOutput }]: [string, { readonly bytesInOutput: number }]): boolean => bytesInOutput > 0)
        .map(([file]: [string, { readonly bytesInOutput: number }]): string => file),
  );
  return modulePackages(root, files);
}
