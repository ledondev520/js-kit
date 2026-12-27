import path from 'node:path';
import { parseArgs } from 'node:util';
import { checkIcons, type CheckResult } from './check.js';
import { makeIcons, TARGETS, type MacShape, type Target } from './make.js';

const HELP: string = `Usage:
  apple-icon-assets make ART --background #rrggbb --out DIR --targets LIST [options]
  apple-icon-assets check PATH

make writes the icons for one app from one picture.
  --background COLOUR   the colour behind the art, such as #101820
  --out DIR             the folder that gets Assets.xcassets and the .icon document
  --targets LIST        any of ${TARGETS.join(',')}
  --name NAME           the icon's name (default AppIcon)
  --small-art FILE      simpler art for the Mac's sizes up to 64 pixels
  --mac-shape SHAPE     rounded (default), or as-is for art that has its own shape

check looks at every .appiconset, .brandassets, .icon and .icns at or below PATH.

Exit code 0: done, or nothing is wrong. 1: something is wrong, or there was no icon to check. 2: wrong use, or art that cannot be used.
`;

const MAC_SHAPES: readonly MacShape[] = ['rounded', 'as-is'];

const MAKE_OPTIONS = {
  background: { type: 'string' },
  out: { type: 'string' },
  targets: { type: 'string' },
  name: { type: 'string' },
  'small-art': { type: 'string' },
  'mac-shape': { type: 'string' },
} as const;

type MakeArguments = ReturnType<typeof parseArgs<{ args: string[]; allowPositionals: true; options: typeof MAKE_OPTIONS }>>;

/** A mistake on the command line. */
class UsageError extends Error {}

/** Where the command writes. */
export type Output = {
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
};

/** Runs the command and returns its exit code. */
export async function runCli(args: readonly string[], output: Output = { log: console.log, error: console.error }): Promise<number> {
  const [action, ...rest]: readonly string[] = args;
  try {
    if (action === 'make') return await make(rest, output);
    if (action === 'check') return await check(rest, output);
    output.log(HELP);
    return action === '--help' || action === '-h' ? 0 : 2;
  } catch (error) {
    output.error(`apple-icon-assets: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}

async function make(args: readonly string[], output: Output): Promise<number> {
  const { values, positionals }: MakeArguments = parseArgs({ args: [...args], allowPositionals: true, options: MAKE_OPTIONS });
  const [art, ...more]: readonly string[] = positionals;
  if (art === undefined || more.length > 0) throw new UsageError('make takes one picture');
  if (values.background === undefined || values.out === undefined || values.targets === undefined) {
    throw new UsageError('make needs --background, --out and --targets');
  }
  const written: readonly string[] = await makeIcons({
    art,
    background: values.background,
    out: values.out,
    targets: values.targets.split(',').map(parseTarget),
    ...(values.name === undefined ? {} : { name: values.name }),
    ...(values['small-art'] === undefined ? {} : { smallArt: values['small-art'] }),
    ...(values['mac-shape'] === undefined ? {} : { macShape: parseMacShape(values['mac-shape']) }),
  });
  for (const file of written) output.log(path.relative('.', file).replaceAll(path.sep, '/') || file);
  return 0;
}

async function check(args: readonly string[], output: Output): Promise<number> {
  const [root, ...more]: readonly string[] = args;
  if (root === undefined || more.length > 0) throw new UsageError('check takes one path');
  const { checked, problems }: CheckResult = await checkIcons(root);
  for (const problem of problems) output.log(problem);
  output.log(`${checked.length} ${checked.length === 1 ? 'icon' : 'icons'} checked, ${problems.length === 0 ? 'nothing wrong' : `${problems.length} wrong`}`);
  if (checked.length === 0) output.error(`apple-icon-assets: there is no icon at ${root}`);
  return problems.length > 0 || checked.length === 0 ? 1 : 0;
}

function parseTarget(text: string): Target {
  const target: Target | undefined = TARGETS.find((known: Target): boolean => known === text);
  if (target === undefined) throw new UsageError(`${text} is not a target: ${TARGETS.join(', ')}`);
  return target;
}

function parseMacShape(text: string): MacShape {
  const shape: MacShape | undefined = MAC_SHAPES.find((known: MacShape): boolean => known === text);
  if (shape === undefined) throw new UsageError(`${text} is not a shape: ${MAC_SHAPES.join(', ')}`);
  return shape;
}
