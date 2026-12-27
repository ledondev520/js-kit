/**
 * Ticket ids as they are written in file names, headings and dependency lines: `PRJ-001`, `SHOP-API-004`, `LAB-062-A`,
 * `MAIL-004-06`, `T01`, `e12` and plain numbers such as `07`.
 */

const LETTER_ID: string = String.raw`(?:[A-Za-z][A-Za-z0-9]*-)*(?:[A-Za-z]{1,4})?\d{1,4}[A-Za-z]?(?:-(?:\d{2}|[A-Z]))*`;
/** What may stand between the two ends of a range. A hyphen counts only without spaces: `PRJ-001 - Title` is no range. */
const RANGE_WORD: string = String.raw`(?:-|—|\s*–\s*|\s*\.{2,3}\s*|\s+to\s+|\s+through\s+)`;
/** `S01-S05`, which reads as one id with a dash in its prefix until the hyphen is taken for a range. */
const HYPHEN_RANGE: RegExp = /(?<![A-Za-z0-9-])([A-Za-z]{1,4})(\d{1,4})-(\1\d{1,4})(?![A-Za-z0-9-])/gi;
const DATE: RegExp = /^\d{4}-\d{2}-\d{2}/;
const FILE_ID: RegExp = new RegExp(`^(${LETTER_ID})(?![A-Za-z0-9])`);
const TITLE_ID: RegExp = new RegExp(`^(${LETTER_ID})(?![A-Za-z0-9])(?:[–—](\\d{1,4})(?!\\d))?[\\s:.·|–—-]*(.*)$`);
/** `PRJ-007/009` and `PRJ-007, 009 and 010`, where only the first id is written out. */
const SHORT_LIST: RegExp = new RegExp(
  String.raw`(?<![A-Za-z0-9_./#-])(${LETTER_ID})(?:/(?=\d+(?![A-Za-z0-9]))|(?:\s*,\s*(?:and\s+)?|\s+and\s+)(?=\d+\s*(?:$|[,;/)\n]|\.(?!\d)|and\b)))(\d{2,4})(?!\d)`,
  'g',
);
/** Two whole ids with a slash between them. Without this the second one looks like a part of a path. */
const SLASHED_PAIR: RegExp = new RegExp(`(?<![A-Za-z0-9_./#-])(${LETTER_ID})/(?=[A-Za-z][A-Za-z0-9-]*\\d)`, 'g');
/** An id of something else, such as an ADR or a ticket of a repository that is not read here. */
const FOREIGN_ID: RegExp = /(?<![A-Za-z0-9_./#-])([A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*-\d{2,4}(?:-(?:\d{2}|[A-Z]))*)(?![A-Za-z0-9-])/g;
const TOKEN: RegExp = new RegExp(`(?<![A-Za-z0-9_./#-])(${LETTER_ID})(?![A-Za-z0-9])`, 'g');
/** How many tickets one range may name. A longer one is a typing mistake, such as `PRJ-001 to PRJ-9001`. */
const RANGE_MAX: number = 500;

export type TitleId = {
  readonly id: string;
  /** The last number of a heading that covers several tickets: 23 in `# APP-019–023 — Sign-in`. */
  readonly rangeEnd: number | undefined;
  readonly rest: string;
};

type IdParts = {
  readonly prefix: string;
  readonly digits: string;
};

/** The form ids are compared in: upper case, without leading zeros, so `prj-7` is `PRJ-007`. */
export function idKey(id: string): string {
  return id.toUpperCase().replace(/(?<!\d)0+(?=\d)/g, '');
}

/** The letters before an id's number, with the dash: `SHOP-API-` in `SHOP-API-004`, `` in `07`. */
export function idPrefix(id: string): string {
  return (/^((?:[A-Za-z][A-Za-z0-9]*-)*[A-Za-z]*)\d/.exec(id)?.[1] ?? '').toUpperCase();
}

/** The ticket id a file name starts with, or undefined for a file that is no ticket (`README.md`, `2026-10-01-log.md`). */
export function fileId(fileName: string): string | undefined {
  if (DATE.test(fileName)) {
    return undefined;
  }
  const id: string | undefined = FILE_ID.exec(fileName)?.[1];
  // `PRJ-001.report.md` is a note beside PRJ-001.md, not a second PRJ-001.
  return id === undefined || /^\.(?!md$)/i.test(fileName.slice(id.length)) ? undefined : id;
}

/** The id at the start of a heading's text, and the title after it. */
export function titleId(heading: string): TitleId | undefined {
  const match: RegExpExecArray | null = TITLE_ID.exec(heading.trim());
  const id: string | undefined = match?.[1];
  if (match === null || id === undefined) {
    return undefined;
  }
  const end: string | undefined = match[2];
  return { id, rangeEnd: end === undefined ? undefined : Number(end), rest: (match[3] ?? '').trim() };
}

function idParts(id: string): IdParts | undefined {
  const match: RegExpExecArray | null = /^(.*?)(\d+)$/.exec(id);
  return match === null ? undefined : { prefix: match[1] ?? '', digits: match[2] ?? '' };
}

/** Every id from one number to another: `PRJ-002` to 4 is `PRJ-002`, `PRJ-003`, `PRJ-004`. */
export function idsUpTo(first: string, last: number): readonly string[] {
  const parts: IdParts | undefined = idParts(first);
  const start: number = Number(parts?.digits);
  if (parts === undefined || last < start || last - start > RANGE_MAX) {
    return [first];
  }
  return Array.from(
    { length: last - start + 1 },
    (_: unknown, offset: number): string => `${parts.prefix}${String(start + offset).padStart(parts.digits.length, '0')}`,
  );
}

function rangeEnd(first: string, last: string): number | undefined {
  const lastParts: IdParts | undefined = idParts(last);
  if (lastParts === undefined || (lastParts.prefix !== '' && lastParts.prefix.toUpperCase() !== idParts(first)?.prefix.toUpperCase())) {
    return undefined;
  }
  return Number(lastParts.digits);
}

function unique(ids: readonly string[]): readonly string[] {
  return [...new Map(ids.map((id: string): readonly [string, string] => [idKey(id), id])).values()];
}

/** The text with every id in it written out, so that `PRJ-007/009 and 010` names three tickets. */
function spellOut(text: string): string {
  const spelled: string = text
    .replace(SLASHED_PAIR, '$1, ')
    .replace(SHORT_LIST, (whole: string, first: string, digits: string): string => {
      const parts: IdParts | undefined = idParts(first);
      return parts === undefined || idPrefix(first) === '' || parts.digits.length !== digits.length
        ? whole
        : `${first}, ${parts.prefix}${digits}`;
    });
  return spelled === text ? text : spellOut(spelled);
}

/** The ids in a text that look like tickets and start with none of these prefixes. */
export function foreignIds(text: string, prefixes: ReadonlySet<string>): readonly string[] {
  const ids: readonly string[] = [...text.matchAll(FOREIGN_ID)].map((match: RegExpExecArray): string => match[1] ?? '');
  return unique(ids.filter((id: string): boolean => !prefixes.has(idPrefix(id))));
}

/**
 * The ids with one of these prefixes that a text names, in order, each once. A range (`PRJ-001 to PRJ-004`, `S01–S05`,
 * `APP-003–018`) names every id in it, and so does a short list (`PRJ-007/009`, `PRJ-007, 009`).
 */
export function namedIds(text: string, prefixes: ReadonlySet<string>): readonly string[] {
  const plain: string = spellOut(text.replace(HYPHEN_RANGE, '$1$2 to $3'));
  let found: string[] = [];
  for (const match of plain.matchAll(TOKEN)) {
    const id: string = match[1] ?? '';
    if (idPrefix(id) === '' || !prefixes.has(idPrefix(id))) {
      continue;
    }
    const after: string = plain.slice(match.index + id.length);
    const range: RegExpExecArray | null = new RegExp(`^${RANGE_WORD}(${LETTER_ID})(?![A-Za-z0-9])`, 'i').exec(after);
    const end: number | undefined = range === null ? undefined : rangeEnd(id, range[1] ?? '');
    found.push(...(end === undefined ? [id] : idsUpTo(id, end)));
  }
  return unique(found);
}

/** The numbers that start the parts of a list, for folders whose tickets are plain numbers: `03, 11 - Live site` is 03 and 11. */
export function namedNumbers(text: string): readonly string[] {
  const parts: readonly string[] = text.split(text.includes(';') ? /;|\n/ : /,|\n|\band\b/);
  let found: string[] = [];
  for (const part of parts) {
    const match: RegExpExecArray | null = new RegExp(
      `^[\\s#*-]*(?:tickets?\\s+)?#?(\\d{1,4})(?![A-Za-z0-9]|\\.\\d)(?:(?:\\s*(?:–|\\.{2,3}|\\bto\\b|\\bthrough\\b)\\s*|-)(\\d{1,4})(?![A-Za-z0-9]|\\.\\d))?`,
      'i',
    ).exec(part);
    const first: string | undefined = match?.[1];
    if (first !== undefined) {
      const end: string | undefined = match?.[2];
      found.push(...(end === undefined ? [first] : idsUpTo(first, Number(end))));
    }
  }
  return unique(found);
}
