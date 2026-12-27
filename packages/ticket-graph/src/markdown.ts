/** The parts of a ticket file: front matter, heading, `##` sections, `Key: value` fields and links. */

export type FrontMatter = ReadonlyMap<string, readonly string[]>;

export type Section = {
  readonly name: string;
  readonly text: string;
};

export type MarkdownParts = {
  readonly frontMatter: FrontMatter;
  /** The text of the first `#` heading, or '' when there is none. */
  readonly heading: string;
  /** What stands between the heading and the first `##`. */
  readonly lead: string;
  readonly sections: readonly Section[];
  /** The `###` and deeper headings, each with its own text: a `### Dependencies` under `## Details` counts too. */
  readonly subsections: readonly Section[];
  /** The file without front matter, fenced code and HTML comments. */
  readonly body: string;
};

/** Any other bold label, or a `Label:` at the start of a line, which ends the field before it. */
const NEXT_LABEL: string = String.raw`\*\*[A-Za-z][^*\n]{1,40}\*\*|\n[ \t>*-]*[A-Z][A-Za-z ]{1,30}:[ \t]|\n#`;
const LIST_ITEM: string = String.raw`[ \t]*(?:[-*+]|\d+\.)[ \t]`;
/** An empty line ends a field as well, except between two items of a list. */
const EMPTY_LINE: string = String.raw`(?<!\n${LIST_ITEM}[^\n]*)\n[ \t]*\n|\n[ \t]*\n(?!${LIST_ITEM})`;
const FIELD_END: RegExp = new RegExp(`${NEXT_LABEL}|${EMPTY_LINE}`);

/** What may stand between a link's brackets: `<a path with spaces>` or a path, and then a title. */
const LINK_TARGET: string = String.raw`(?:<([^<>\n]+)>|([^()\s<>]+(?:\([^()\s]*\)[^()\s<>]*)?))(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?`;
const LINK: RegExp = new RegExp(String.raw`(?<!\\)\]\(\s*${LINK_TARGET}\s*\)`, 'g');
/** The line `[name]: path`, which `[words][name]` takes its target from. */
const LINK_DEFINITION: RegExp = new RegExp(String.raw`^ {0,3}\[[^\]\n^][^\]\n]*\]:[ \t]*${LINK_TARGET}[ \t]*$`, 'gm');

function unquote(value: string): string {
  const text: string = value.trim();
  return /^(["']).*\1$/s.test(text) ? text.slice(1, -1) : text.replace(/\s+#.*$/, '');
}

function listItems(value: string): readonly string[] {
  return value
    .replace(/^\[|\]\s*(?:#.*)?$/g, '')
    .split(',')
    .map(unquote)
    .filter((item: string): boolean => item !== '');
}

/**
 * The top-level keys of a front matter block, each with its value or list. Nested mappings are left out: no ticket
 * keeps its id, status or dependencies in one.
 */
function readFrontMatter(block: string): FrontMatter {
  let fields: Map<string, readonly string[]> = new Map();
  let current: string | undefined;
  // A `[a, b]` list may go on over several lines.
  const lines: string = block.replace(/^[A-Za-z_][\w-]*:[ \t]*\[[^\]]*\]/gm, (list: string): string => list.replace(/\s*\n\s*/g, ' '));
  for (const line of lines.split('\n')) {
    const pair: RegExpExecArray | null = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    const item: RegExpExecArray | null = /^\s*-\s+(.+)$/.exec(line);
    if (pair !== null) {
      current = (pair[1] ?? '').toLowerCase().replace(/-/g, '_');
      const value: string = (pair[2] ?? '').trim();
      fields.set(current, value.startsWith('[') ? listItems(value) : [unquote(value)].filter((text: string): boolean => text !== ''));
    } else if (item !== null && current !== undefined) {
      fields.set(current, [...(fields.get(current) ?? []), unquote(item[1] ?? '')]);
    }
  }
  return fields;
}

function withoutFences(text: string): string {
  let fence: string | undefined;
  return text
    .split('\n')
    .filter((line: string): boolean => {
      if (fence === undefined) {
        // Three backticks with another one further on are code inside the line, not the start of a block.
        fence = /^\s*(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1];
        return fence === undefined;
      }
      // Only the bare mark ends a block: a line such as "```js" inside it is part of the code.
      if (/^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1]?.startsWith(fence) === true) {
        fence = undefined;
      }
      return false;
    })
    .join('\n');
}

function toSection(part: string): Section {
  const end: number = part.indexOf('\n');
  return end === -1 ? { name: part.trim(), text: '' } : { name: part.slice(0, end).trim(), text: part.slice(end + 1) };
}

export function readMarkdown(source: string): MarkdownParts {
  const text: string = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const block: RegExpExecArray | null = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  const body: string = withoutFences(block === null ? text : text.slice(block[0].length)).replace(/<!--[\s\S]*?-->/g, '');
  const [top = '', ...rest]: readonly string[] = body.split(/^## /m);
  const heading: RegExpExecArray | null = /^# +(.+)$/m.exec(top);
  return {
    frontMatter: block === null ? new Map() : readFrontMatter(block[1] ?? ''),
    heading: (heading?.[1] ?? '').trim(),
    lead: heading === null ? top : top.slice(heading.index + heading[0].length),
    sections: rest.map(toSection),
    subsections: body
      .split(/^(?=#{1,6} )/m)
      .filter((part: string): boolean => /^#{3,6} /.test(part))
      .map((part: string): Section => toSection(part.replace(/^#+ /, ''))),
    body,
  };
}

/**
 * The value of the first `Label: value` a text holds under one of these labels, in any of the ways tickets write it:
 * on its own line, in bold, in a list, or after another field on the same line. An aside may stand before the colon:
 * `Dependencies (manifest):`. `labels` is a regular expression's alternatives, compared without case.
 */
export function fieldValue(text: string, labels: string): string | undefined {
  const label: RegExp = new RegExp(
    String.raw`(?:^|[\n.;·|*]|\s{2})[ \t>*-]*(?:\*\*(?:${labels})(?: \([^()\n]*\))?(?::\*\*|\*\*:?)|(?:${labels})(?: \([^()\n]*\))?:)(?:\*\*)?[ \t]*`,
    'i',
  );
  const found: RegExpExecArray | null = label.exec(text);
  if (found === null) {
    return undefined;
  }
  const after: string = text.slice(found.index + found[0].length);
  const end: number = after.replace(/^\n/, ' ').search(FIELD_END);
  return (end === -1 ? after : after.slice(0, end)).replace(/[\s·|;]+$/, '').trim();
}

/** Link targets that are paths, without their `#part` and `?query`, decoded. */
export function linkedPaths(text: string): readonly string[] {
  const prose: string = text.replace(/`[^`\n]*`/g, '');
  const targets: readonly string[] = [...prose.matchAll(LINK), ...prose.matchAll(LINK_DEFINITION)].map(
    (match: RegExpExecArray): string => match[1] ?? match[2] ?? '',
  );
  return [
    ...new Set(
      targets
        .filter((target: string): boolean => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(target))
        .map((target: string): string => decodePath(target.replace(/[?#].*$/, '')))
        .filter((target: string): boolean => target !== ''),
    ),
  ];
}

function decodePath(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    // A bare % in a file name is not an escape: the path is the text as written.
    return target;
  }
}

/** A text with `[words](target)` as its words, or as the target's file name when only that says which ticket it is. */
export function withoutLinks(text: string): string {
  return text.replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_: string, words: string, target: string): string =>
    /\d/.test(words) ? words : `${words} ${/^[a-z]+:/i.test(target) ? '' : (target.split('/').at(-1) ?? '')}`,
  );
}
