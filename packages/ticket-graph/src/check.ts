import { access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { dependenciesOf, findCycles, stateOf } from './graph.js';
import type { Dependency, TicketGraph, TicketNode } from './graph.js';
import { idKey } from './ids.js';
import { isSettled } from './states.js';
import type { TicketState } from './states.js';

export type FindingRule =
  | 'duplicate-id'
  | 'wrong-id'
  | 'conflict-marker'
  | 'unknown-status'
  | 'missing-dependency'
  | 'dropped-dependency'
  | 'circle'
  | 'done-too-early'
  | 'broken-link'
  | 'missing-evidence'
  | 'format';

export type Finding = {
  readonly rule: FindingRule;
  /** Absolute path of the ticket file. */
  readonly file: string;
  readonly message: string;
};

export type CheckOptions = {
  /** Ids that may be named without a ticket file, for work kept somewhere else. `PRJ-0*` allows every id that starts so. */
  readonly allowMissing?: readonly string[];
  /** Also hold every ticket to the build pack format: `PRJ-001-slug.md`, `# PRJ-001 - Title` and the four sections. */
  readonly isStrict?: boolean;
};

const PACK_SECTIONS: readonly string[] = ['Goal', 'Scope', 'Acceptance criteria', 'Dependencies'];
const PACK_FILE_NAME: RegExp = /^[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)*-\d{3}-[a-z0-9.-]+\.md$/;

export function ticketPath(node: TicketNode): string {
  return join(node.folder, node.file);
}

function isAllowed(id: string, allowMissing: readonly string[]): boolean {
  return allowMissing.some((allowed: string): boolean =>
    allowed.endsWith('*') ? id.toUpperCase().startsWith(allowed.slice(0, -1).toUpperCase()) : idKey(allowed) === idKey(id),
  );
}

async function doesExist(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    // access() only fails when the path cannot be reached, which for a link is the finding itself.
    return false;
  }
}

function duplicateFindings(graph: TicketGraph): readonly Finding[] {
  let first: Map<string, TicketNode> = new Map();
  let findings: Finding[] = [];
  for (const node of graph.nodes) {
    for (const id of node.ids) {
      const key: string = `${node.folder}\n${idKey(id)}`;
      const earlier: TicketNode | undefined = first.get(key);
      if (earlier === undefined) {
        first.set(key, node);
      } else {
        findings.push({ rule: 'duplicate-id', file: ticketPath(node), message: `${id} is also ${earlier.file}` });
      }
    }
  }
  return findings;
}

function dependencyFindings(graph: TicketGraph, node: TicketNode, allowMissing: readonly string[]): readonly Finding[] {
  const file: string = ticketPath(node);
  const isDone: boolean = stateOf(graph, node) === 'done';
  return dependenciesOf(graph, node).flatMap((dependency: Dependency): readonly Finding[] => {
    if (dependency.kind === 'missing') {
      return isAllowed(dependency.id, allowMissing)
        ? []
        : [{ rule: 'missing-dependency', file, message: `${node.id} waits for ${dependency.id}, which has no ticket file` }];
    }
    const state: TicketState = stateOf(graph, dependency.ticket);
    if (state === 'dropped' && !isSettled(stateOf(graph, node))) {
      return [
        {
          rule: 'dropped-dependency',
          file,
          message: `${node.id} waits for ${dependency.id}, which was dropped ("${dependency.ticket.status}")`,
        },
      ];
    }
    return isDone && (state === 'todo' || state === 'active' || state === 'blocked')
      ? [
          {
            rule: 'done-too-early',
            file,
            message: `${node.id} is done, but it waits for ${dependency.id}, which is ${state} ("${shorten(dependency.ticket.status)}")`,
          },
        ]
      : [];
  });
}

function formatFindings(node: TicketNode): readonly Finding[] {
  const file: string = ticketPath(node);
  const names: ReadonlySet<string> = new Set(node.sectionNames.map((name: string): string => name.toLowerCase()));
  const messages: readonly string[] = [
    ...(PACK_FILE_NAME.test(node.file.split('/').at(-1) ?? '') ? [] : ['the file name is not PRJ-001-slug.md']),
    ...(node.hasHeadingId ? [] : [`the first heading is not "# ${node.id} - Title"`]),
    ...PACK_SECTIONS.filter((name: string): boolean => !names.has(name.toLowerCase())).map(
      (name: string): string => `there is no "## ${name}" section`,
    ),
  ];
  return messages.map((message: string): Finding => ({ rule: 'format', file, message }));
}

function ownFindings(node: TicketNode): readonly Finding[] {
  const file: string = ticketPath(node);
  return [
    ...(node.conflictingId === undefined
      ? []
      : [{ rule: 'wrong-id', file, message: `the file is ${node.id} and its heading says ${node.conflictingId}` } satisfies Finding]),
    ...(node.hasConflictMarker ? [{ rule: 'conflict-marker', file, message: 'it holds a merge conflict marker' } satisfies Finding] : []),
    ...(node.state === 'unknown'
      ? [
          {
            rule: 'unknown-status',
            file,
            message: `"${shorten(node.status)}" does not start with a status this tool knows`,
          } satisfies Finding,
        ]
      : []),
    ...(node.evidence === 'absent' && node.state === 'done'
      ? [{ rule: 'missing-evidence', file, message: `${node.id} says it is done, but its evidence file does not exist` } satisfies Finding]
      : []),
  ];
}

async function linkFindings(node: TicketNode): Promise<readonly Finding[]> {
  const file: string = ticketPath(node);
  let findings: Finding[] = [];
  for (const link of node.links) {
    if (!(await doesExist(resolve(dirname(file), link)))) {
      findings.push({ rule: 'broken-link', file, message: `it links to ${link}, which does not exist` });
    }
  }
  return findings;
}

/** A status cut to a length that fits on a line. */
export function shorten(status: string): string {
  return status.length > 60 ? `${status.slice(0, 57).trimEnd()}...` : status;
}

/** Everything wrong with the tickets of a graph, in file order. */
export async function checkTickets(graph: TicketGraph, options: CheckOptions = {}): Promise<readonly Finding[]> {
  let findings: Finding[] = [...duplicateFindings(graph)];
  for (const node of graph.nodes) {
    findings.push(...ownFindings(node), ...dependencyFindings(graph, node, options.allowMissing ?? []), ...(await linkFindings(node)));
    if (options.isStrict === true) {
      findings.push(...formatFindings(node));
    }
  }
  for (const cycle of findCycles(graph)) {
    const [start]: readonly TicketNode[] = cycle;
    if (start !== undefined) {
      const ids: readonly string[] = [...cycle, start].map((node: TicketNode): string => node.id);
      findings.push({ rule: 'circle', file: ticketPath(start), message: `the dependencies go round: ${ids.join(' -> ')}` });
    }
  }
  return findings.toSorted((a: Finding, b: Finding): number => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** The tickets somebody can start now: not started, and nothing they wait for is still open. */
export function readyTickets(graph: TicketGraph, options: CheckOptions = {}): readonly TicketNode[] {
  return graph.nodes.filter((node: TicketNode): boolean => {
    const isOpen: boolean = node.state === 'todo' || node.state === 'unstated';
    return (
      isOpen &&
      dependenciesOf(graph, node).every((dependency: Dependency): boolean =>
        dependency.kind === 'missing' ? isAllowed(dependency.id, options.allowMissing ?? []) : isSettled(stateOf(graph, dependency.ticket)),
      )
    );
  });
}

/** How many tickets are in each state. */
export function countStates(graph: TicketGraph): ReadonlyMap<TicketState, number> {
  let counts: Map<TicketState, number> = new Map();
  for (const node of graph.nodes) {
    const state: TicketState = stateOf(graph, node);
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  return counts;
}
