// Which of two versions is newer. Semantic Versioning 2.0.0, with a limit on the size of each number so that every
// language reads the same ones.

type ParsedVersion = {
  readonly numbers: readonly [number, number, number];
  readonly preRelease: readonly string[];
};

const NUMBER: string = "0|[1-9][0-9]{0,8}";
const PRE_RELEASE: string = "(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)";
const BUILD: string = "[0-9A-Za-z-]+";
const VERSION: RegExp = new RegExp(
  `^(${NUMBER})\\.(${NUMBER})\\.(${NUMBER})(?:-(${PRE_RELEASE}(?:\\.${PRE_RELEASE})*))?(?:\\+${BUILD}(?:\\.${BUILD})*)?$`,
);
const LONGEST: number = 128;

/** `1.2.3`, `1.2.3-beta.2` or either with `+build`. No spaces, no leading zeros, no `v`. */
export function isVersion(value: string): boolean {
  return parse(value) !== undefined;
}

/** -1, 0 or 1. `+build` does not count. Throws when either is not a version. */
export function compareVersions(left: string, right: string): -1 | 0 | 1 {
  const [a, b]: readonly (ParsedVersion | undefined)[] = [parse(left), parse(right)];
  if (a === undefined || b === undefined) throw new Error(`not a version: ${a === undefined ? left : right}`);
  for (const [index, number] of a.numbers.entries()) {
    const other: number = b.numbers[index] ?? 0;
    if (number !== other) return number < other ? -1 : 1;
  }
  return comparePreReleases(a.preRelease, b.preRelease);
}

/**
 * Dotted numbers of any count, such as an Android API level or a Windows build: 10 is before 10.0.1. A part that is no
 * number counts as 0, so `6.8.0-45-generic` is 6.8.0.
 */
export function compareSystems(left: string, right: string): -1 | 0 | 1 {
  const [a, b]: readonly (readonly number[])[] = [systemNumbers(left), systemNumbers(right)];
  for (let index: number = 0; index < Math.max(a?.length ?? 0, b?.length ?? 0); index += 1) {
    const difference: number = (a?.[index] ?? 0) - (b?.[index] ?? 0);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  return 0;
}

function systemNumbers(system: string): readonly number[] {
  return system.split(".").map((part: string): number => (/^[0-9]{1,9}$/.test(part) ? Number(part) : 0));
}

export function isSystem(value: string): boolean {
  return /^[0-9]{1,6}(\.[0-9]{1,6}){0,3}$/.test(value);
}

function parse(value: string): ParsedVersion | undefined {
  const match: RegExpExecArray | null = value.length > LONGEST ? null : VERSION.exec(value);
  if (match === null) return undefined;
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    preRelease: match[4]?.split(".") ?? [],
  };
}

function comparePreReleases(left: readonly string[], right: readonly string[]): -1 | 0 | 1 {
  // A release is newer than any of its pre-releases.
  if (left.length === 0 || right.length === 0) return left.length === right.length ? 0 : left.length > 0 ? -1 : 1;
  for (const [index, part] of left.entries()) {
    const other: string | undefined = right[index];
    if (other === undefined) return 1;
    if (part !== other) return isPartBefore(part, other) ? -1 : 1;
  }
  return left.length < right.length ? -1 : 0;
}

function isPartBefore(part: string, other: string): boolean {
  const [isNumber, isOtherNumber]: readonly boolean[] = [/^[0-9]+$/.test(part), /^[0-9]+$/.test(other)];
  if (isNumber !== isOtherNumber) return isNumber === true;
  // Without leading zeros the longer number is the larger one, however long it is.
  if (isNumber === true && part.length !== other.length) return part.length < other.length;
  return part < other;
}
