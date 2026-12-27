/** What a ticket's status says, in the few words every folder's own wording comes down to. */
export type TicketState =
  /** Finished and accepted. */
  | 'done'
  /** Built, but not accepted yet: a check, a review or a release still has to happen. */
  | 'review'
  | 'active'
  | 'blocked'
  | 'todo'
  /** Never to be done: canceled, superseded, a duplicate. */
  | 'dropped'
  /** A parent that only groups other tickets. It is done when every ticket that names it as its parent is. */
  | 'group'
  /** The ticket has a status and the first words of it are none of these. */
  | 'unknown'
  /** The ticket has no status. */
  | 'unstated';

export type StatedState = Exclude<TicketState, 'unknown' | 'unstated'>;

/** Extra wordings, each with the state it stands for. */
export type StatusWords = ReadonlyMap<string, StatedState>;

/** The first match wins, so a longer wording stands before the shorter one it starts with. */
const WORDINGS: readonly (readonly [RegExp, StatedState])[] = [
  [/^(?:epic|grouping|decomposed|parent)\b/, 'group'],
  [/^(?:not|un)[ -]?(?:yet )?(?:started|run|built|assigned|done|complete|scheduled)\b/, 'todo'],
  [/^(?:implementation|code|build)[ -](?:complete|done|ready)\b/, 'review'],
  [
    /^(?:done|completed?|closed|resolved|passed|accepted|released|shipped|merged|verified|qualified|finished|executed|live|fixed)\b/,
    'done',
  ],
  [/^(?:implemented|built|produced|in review|ready for review|review|awaiting (?:review|approval|acceptance))\b/, 'review'],
  [/^(?:in progress|started|active|doing|wip|partial(?:ly)?|working)\b/, 'active'],
  [/^(?:blocked|waiting|on hold|paused|deferred|gated|parked)\b/, 'blocked'],
  [/^(?:todo|to do|open|planned|planning|pending|proposed|specified|backlog|draft|ready|approved|new|queued|scheduled)\b/, 'todo'],
  [/^(?:cancell?ed|superseded|dropped|won'?t (?:do|fix)|wontfix|abandoned|obsolete|rejected|duplicate|retired|withdrawn)\b/, 'dropped'],
];

const STATED: ReadonlySet<string> = new Set<StatedState>(['done', 'review', 'active', 'blocked', 'todo', 'dropped', 'group']);

export function isStatedState(value: string): value is StatedState {
  return STATED.has(value);
}

function wording(status: string): string {
  return status
    .toLowerCase()
    .replace(/[*`"_]+/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[^a-z0-9]+/, '')
    .trim();
}

function matchWording(text: string, extra: StatusWords): StatedState | undefined {
  for (const [words, state] of extra) {
    if (text === wording(words) || text.startsWith(`${wording(words)} `)) {
      return state;
    }
  }
  return WORDINGS.find(([pattern]: readonly [RegExp, StatedState]): boolean => pattern.test(text))?.[1];
}

/** The state a status means, from its first words: `Complete; source-only preparation.` is done. */
export function readState(status: string, extra: StatusWords = new Map()): TicketState {
  const text: string = wording(status);
  // `Production: produced` under a Status heading: what stands before the colon says which status it is.
  return matchWording(text, extra) ?? matchWording(text.replace(/^[a-z]+: /, ''), extra) ?? 'unknown';
}

/** Whether nothing more will happen to a ticket, so a ticket that waits for it can go ahead. */
export function isSettled(state: TicketState): boolean {
  return state === 'done' || state === 'dropped';
}
