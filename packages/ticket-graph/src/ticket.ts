import { fileId, foreignIds, idKey, idPrefix, idsUpTo, namedIds, namedNumbers, titleId } from './ids.js';
import type { TitleId } from './ids.js';
import { fieldValue, linkedPaths, readMarkdown, withoutLinks } from './markdown.js';
import type { MarkdownParts, Section } from './markdown.js';
import { readState } from './states.js';
import type { StatusWords, TicketState } from './states.js';

const STATUS_LABELS: string = 'status|(?:full-contract )?state|production[ _]status';
const NEEDS_LABELS: string = 'depends[ -]on|(?:(?!historical|no )[a-z]+ )?dependenc(?:y|ies)(?: leaves)?|blocked[ -]by|prerequisites?';
const BLOCKS_LABELS: string = 'blocks|unblocks';
const NEEDS_KEYS: readonly string[] = ['depends_on', 'dependencies', 'blocked_by', 'needs'];
const BLOCKS_KEYS: readonly string[] = ['blocks', 'unblocks'];
const NEEDS_SECTION: RegExp = /^(?:depends on|dependenc(?:y|ies)|blocked by|prerequisites?)\b/i;
const BLOCKS_SECTION: RegExp = /^(?:blocks|unblocks|work unblocked)$/i;
/** A line that says it without a label: `Depends on PRJ-010, PRJ-017; ADR-029.` */
const NEEDS_LINE: RegExp = /(?:^|\n)[ \t>*-]*(?:depends on|blocked by|waits for)[ \t]+(?=[*_`[]*[A-Za-z]+[A-Za-z0-9-]*\d)([^\n]*(?:\n[^\n]+)*)/i;
const NOTHING: RegExp = /^[\s*_`-]*(?:none|nothing|no (?:dependencies|blockers|tickets?)|n\/a)\b/i;
/** A list item's own id with its title after it: `PRJ-101: Release`. The title may name other tickets; they do not count. */
const TITLED_ITEM: RegExp = /^([\s*_`]*[A-Za-z][A-Za-z0-9-]*\d+[A-Za-z0-9-]*[*_`]*)\s*(?::\s|\s[–—-]\s).*$/s;
/** Not `=======`, which also underlines a heading: a conflict has the other two as well. */
const CONFLICT_MARKER: RegExp = /^(?:<{7}|>{7}|\|{7})(?: |$)/m;
/** `[x] Create the account`, `Done: ...` or `Create the account (done 2026-11-02)`, but not `Say when the page is done`. */
const FINISHED_ACTION: RegExp = /^(?:\[x\]|done\b)|(?:[:(]|\s[–—-])\s*done\b/i;
const DONE_FOLDERS: ReadonlySet<string> = new Set(['done', 'completed', 'closed']);

/** A sentence after the first one that still states a dependency: `The screenshots need PRJ-005 merged.` */
const NEED_WORDS: RegExp = /\b(?:needs?|needed|requires?|required|depends? on|waits? for|blocked by)\b/i;
const HEDGE_WORDS: RegExp =
  /\b(?:not?|never|cannot|without|independent|independently|only|unless|optional|(?:needed|required) by)\b|n't\b/i;

export type Ticket = {
  readonly id: string;
  /** Every id the file answers to. More than one when the heading names a range or a second id. */
  readonly ids: readonly string[];
  readonly title: string;
  /** Path from the ticket folder, with forward slashes. */
  readonly file: string;
  readonly state: TicketState;
  /** The words the state was read from, or '' when it was not stated in words. */
  readonly status: string;
  readonly dependencies: readonly string[];
  /** Ids a dependency section mentions in passing, which do not count as dependencies. */
  readonly mentions: readonly string[];
  /** Ids a dependency section names that are like no ticket read here: an ADR, or a ticket kept somewhere else. */
  readonly foreign: readonly string[];
  readonly blocks: readonly string[];
  readonly parent: string | undefined;
  /** What a person still has to do for this ticket, from its `## Human actions` section. */
  readonly humanActions: readonly string[];
  readonly sectionNames: readonly string[];
  /** Paths the ticket links to, as written. */
  readonly links: readonly string[];
  /** The id the heading gives, when it is another one than the file name's. */
  readonly conflictingId: string | undefined;
  readonly hasHeadingId: boolean;
  readonly hasConflictMarker: boolean;
  /** Whether the file that proves the ticket is done exists. `unused` when the reader was given no place to look. */
  readonly evidence: 'present' | 'absent' | 'unused';
};

export type TicketFile = {
  /** Path from the ticket folder, with forward slashes. */
  readonly file: string;
  readonly text: string;
};

type Identity = {
  readonly id: string;
  readonly ids: readonly string[];
  readonly title: string;
  readonly conflictingId: string | undefined;
  readonly hasHeadingId: boolean;
};

type NamedTickets = {
  readonly counted: readonly string[];
  readonly mentioned: readonly string[];
};

type Relation = NamedTickets & {
  readonly foreign: readonly string[];
};

function baseName(file: string): string {
  return file.split('/').at(-1) ?? file;
}

function startsWithId(fileName: string, id: string): boolean {
  return new RegExp(`^${id}(?![A-Za-z0-9])`, 'i').test(fileName);
}

function distinct(ids: readonly string[]): readonly string[] {
  return [...new Map(ids.map((id: string): readonly [string, string] => [idKey(id), id])).values()];
}

function readIdentity(file: string, parts: MarkdownParts): Identity | undefined {
  const name: string = baseName(file);
  const fromFile: string | undefined = fileId(name);
  const stated: string | undefined = parts.frontMatter.get('id')?.[0];
  if (fromFile === undefined || (stated === undefined && parts.frontMatter.has('ticket'))) {
    return undefined;
  }
  const heading: TitleId | undefined = titleId(parts.heading);
  // `# 05 - Finish the sample` in PRJ-019-finish.md: a place in an order, not another ticket's id.
  const isPlaceInOrder: boolean = heading !== undefined && idPrefix(heading.id) === '' && idPrefix(fromFile) !== '';
  const headingId: string | undefined = isPlaceInOrder ? undefined : heading?.id;
  // The heading says where the id ends when the file name cannot: PRJ-012-64-bit.md is PRJ-012, not PRJ-012-64.
  const id: string = stated ?? (headingId !== undefined && startsWithId(name, headingId) ? headingId : fromFile);
  const range: readonly string[] = heading?.rangeEnd === undefined ? [] : idsUpTo(heading.id, heading.rangeEnd);
  // `# T-11 ...` in 11-background.md is one ticket with two ids. Another number is a mistake.
  const isSecondId: boolean = headingId !== undefined && idPrefix(id) === '' && idKey(headingId).endsWith(idKey(id));
  const isSame: boolean = headingId === undefined || idKey(headingId) === idKey(id) || range.length > 0;
  return {
    id,
    ids: distinct([id, ...range, ...(isSecondId && headingId !== undefined ? [headingId] : [])]),
    title: (headingId === undefined ? undefined : heading?.rest) || parts.frontMatter.get('title')?.[0] || parts.heading,
    conflictingId: isSame || isSecondId ? undefined : headingId,
    hasHeadingId: headingId !== undefined,
  };
}

/** The ids of the ticket a file holds. Empty when the file is no ticket. */
export function ticketIds(ticketFile: TicketFile): readonly string[] {
  return readIdentity(ticketFile.file, readMarkdown(ticketFile.text))?.ids ?? [];
}

function sentences(text: string): readonly string[] {
  return text
    .replace(/\s*\n\s*/g, ' ')
    .split(/(?<=[.!?][*_`)]*)\s+(?=[*_`("[]*[A-Z])/)
    .filter((sentence: string): boolean => sentence.trim() !== '');
}

function isIdList(sentence: string, ids: readonly string[]): boolean {
  const withoutAsides: string = sentence.replace(/\([^()]*\)/g, '');
  const rest: string = ids.reduce((text: string, id: string): string => text.replace(new RegExp(id, 'gi'), ''), withoutAsides);
  return /^(?:[\s,;.&*_`()–—-]|and|to|through)*$/i.test(rest);
}

/** A sentence that follows the statement counts when it is a bare list of ids or says plainly that one is needed. */
function readRemark(sentence: string, prefixes: ReadonlySet<string>): NamedTickets {
  const ids: readonly string[] = namedIds(sentence, prefixes);
  const isCounted: boolean = isIdList(sentence, ids) || (NEED_WORDS.test(sentence) && !HEDGE_WORDS.test(sentence));
  return isCounted ? { counted: ids, mentioned: [] } : { counted: [], mentioned: ids };
}

/** The ids one statement waits for: its first sentence, and the sentences after it as remarks. */
function readStatement(text: string, prefixes: ReadonlySet<string>, hasNumbers: boolean): readonly NamedTickets[] {
  const [first = '', ...later]: readonly string[] = sentences(text);
  if (NOTHING.test(first)) {
    return [{ counted: [], mentioned: namedIds(text, prefixes) }];
  }
  const statement: string = /[;,]/.test(first) ? first : first.replace(TITLED_ITEM, '$1');
  return [
    { counted: [...(hasNumbers ? namedNumbers(statement) : []), ...namedIds(statement, prefixes)], mentioned: [] },
    ...later.map((sentence: string): NamedTickets => readRemark(sentence, prefixes)),
  ];
}

/** What a field or a section says: every list item is a statement, and so is the first paragraph. Later paragraphs are remarks. */
function readStatements(value: string, labels: string, prefixes: ReadonlySet<string>, hasNumbers: boolean): readonly NamedTickets[] {
  return withoutLinks(value)
    .trim()
    .split(/\n\s*\n|\n(?=[ \t]*(?:[-*+]|\d+\.)[ \t])/)
    .flatMap((part: string, index: number): readonly NamedTickets[] => {
      const item: string = part.replace(/^[ \t]*(?:[-*+]|\d+\.)[ \t]+/, '');
      const labelled: string | undefined = fieldValue(part, labels);
      return index === 0 || item !== part || labelled !== undefined
        ? readStatement(labelled ?? item, prefixes, hasNumbers)
        : sentences(part).map((sentence: string): NamedTickets => readRemark(sentence, prefixes));
    });
}

function readRelation(
  parts: MarkdownParts,
  keys: readonly string[],
  labels: string,
  sectionName: RegExp,
  prefixes: ReadonlySet<string>,
  hasNumbers: boolean,
  line?: RegExp,
): Relation {
  const own: readonly Section[] = [...parts.sections, ...parts.subsections].filter((section: Section): boolean =>
    sectionName.test(section.name),
  );
  const field: string | undefined =
    fieldValue(parts.lead, labels) ?? (own.length === 0 ? (fieldValue(parts.body, labels) ?? line?.exec(parts.body)?.[1]) : undefined);
  const values: readonly string[] = [
    ...keys.map((key: string): string => (parts.frontMatter.get(key) ?? []).join(', ')),
    ...(field === undefined ? [] : [field]),
    ...own.map((section: Section): string => section.text),
  ];
  const named: readonly NamedTickets[] = values.flatMap((value: string): readonly NamedTickets[] =>
    readStatements(value, labels, prefixes, hasNumbers),
  );
  const counted: readonly string[] = distinct(named.flatMap((one: NamedTickets): readonly string[] => one.counted));
  const countedKeys: ReadonlySet<string> = new Set(counted.map(idKey));
  const mentioned: readonly string[] = distinct(named.flatMap((one: NamedTickets): readonly string[] => one.mentioned));
  return {
    counted,
    mentioned: mentioned.filter((id: string): boolean => !countedKeys.has(idKey(id))),
    foreign: distinct(values.flatMap((value: string): readonly string[] => foreignIds(withoutLinks(value), prefixes))),
  };
}

function firstLine(text: string): string {
  return text.trim().split('\n', 1)[0]?.replace(/\*\*/g, '').trim() ?? '';
}

function readStatus(parts: MarkdownParts): string {
  const key: string | undefined = ['status', 'state', 'production_status']
    .map((name: string): string | undefined => parts.frontMatter.get(name)?.[0])
    .find((value: string | undefined): boolean => value !== undefined);
  const section: Section | undefined = [...parts.sections, ...parts.subsections].find(({ name }: Section): boolean =>
    /^stat(?:us|e)\b/i.test(name),
  );
  return firstLine(key ?? fieldValue(parts.lead, STATUS_LABELS) ?? section?.text ?? '');
}

function readHumanActions(parts: MarkdownParts): readonly string[] {
  const section: Section | undefined = parts.sections.find(({ name }: Section): boolean => /^human actions?\b/i.test(name));
  if (section === undefined || NOTHING.test(section.text)) {
    return [];
  }
  const items: readonly string[] = [...section.text.matchAll(/^(?:[-*+]|\d+[.)]) +(.+)$/gm)].map((match: RegExpExecArray): string => match[1] ?? '');
  return (items.length > 0 ? items : [firstLine(section.text)])
    .map((item: string): string => withoutLinks(item).replace(/\*\*/g, '').replace(/^\[ \]/, '').trim())
    .filter((item: string): boolean => item !== '' && !FINISHED_ACTION.test(item));
}

/**
 * Read one ticket file. Undefined when the file is no ticket. `prefixes` are the letters the ids in question start with
 * (see `idPrefix`), so that `SHA-256` in a dependency line is not taken for a ticket.
 */
export function parseTicket(ticketFile: TicketFile, prefixes: ReadonlySet<string>, words?: StatusWords): Ticket | undefined {
  const parts: MarkdownParts = readMarkdown(ticketFile.text);
  const identity: Identity | undefined = readIdentity(ticketFile.file, parts);
  if (identity === undefined) {
    return undefined;
  }
  const ownKeys: ReadonlySet<string> = new Set(identity.ids.map(idKey));
  const others = (ids: readonly string[]): readonly string[] => ids.filter((id: string): boolean => !ownKeys.has(idKey(id)));
  const hasNumbers: boolean = idPrefix(identity.id) === '';
  const needs: Relation = readRelation(parts, NEEDS_KEYS, NEEDS_LABELS, NEEDS_SECTION, prefixes, hasNumbers, NEEDS_LINE);
  const blocks: Relation = readRelation(parts, BLOCKS_KEYS, BLOCKS_LABELS, BLOCKS_SECTION, prefixes, hasNumbers);
  const parent: string = withoutLinks(parts.frontMatter.get('parent')?.[0] ?? fieldValue(parts.lead, 'parent') ?? '');
  const status: string = readStatus(parts);
  const folders: readonly string[] = ticketFile.file.toLowerCase().split('/').slice(0, -1);
  const unstated: TicketState = folders.some((folder: string): boolean => DONE_FOLDERS.has(folder)) ? 'done' : 'unstated';
  return {
    ...identity,
    file: ticketFile.file,
    state: status === '' ? unstated : readState(status, words),
    status,
    dependencies: others(needs.counted),
    mentions: others(needs.mentioned),
    foreign: needs.foreign,
    blocks: others(blocks.counted),
    parent: others(namedIds(parent, prefixes))[0],
    humanActions: readHumanActions(parts),
    sectionNames: parts.sections.map((section: Section): string => section.name),
    links: linkedPaths(parts.body),
    hasConflictMarker: CONFLICT_MARKER.test(ticketFile.text),
    evidence: 'unused',
  };
}
