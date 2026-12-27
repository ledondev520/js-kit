import { idKey } from './ids.js';
import type { TicketFolder } from './folder.js';
import { isSettled } from './states.js';
import type { TicketState } from './states.js';
import type { Ticket } from './ticket.js';

/** A ticket and the folder it lives in. */
export type TicketNode = Ticket & {
  readonly folder: string;
};

/** A dependency that is another ticket of the graph. */
export type KnownDependency = {
  readonly kind: 'ticket';
  readonly id: string;
  readonly ticket: TicketNode;
};

/** An id that has no ticket file. */
export type MissingDependency = {
  readonly kind: 'missing';
  readonly id: string;
};

export type Dependency = KnownDependency | MissingDependency;

/** The tickets of some folders and what each one waits for. */
export type TicketGraph = {
  readonly nodes: readonly TicketNode[];
  readonly dependencies: ReadonlyMap<TicketNode, readonly Dependency[]>;
  readonly children: ReadonlyMap<TicketNode, readonly TicketNode[]>;
};

type Finder = (id: string, from: TicketNode) => readonly TicketNode[];

/**
 * Finds the ticket in the asking ticket's own folder, else in the others. Two files with one id are both found, so that
 * a finished copy cannot hide an open one.
 */
function createFinder(nodes: readonly TicketNode[]): Finder {
  let byKey: Map<string, readonly TicketNode[]> = new Map();
  for (const node of nodes) {
    for (const id of node.ids) {
      byKey.set(idKey(id), [...(byKey.get(idKey(id)) ?? []), node]);
    }
  }
  return (id: string, from: TicketNode): readonly TicketNode[] => {
    const matches: readonly TicketNode[] = byKey.get(idKey(id)) ?? [];
    const own: readonly TicketNode[] = matches.filter((node: TicketNode): boolean => node.folder === from.folder);
    return own.length > 0 ? own : matches;
  };
}

/** The parts of a ticket that was split: PRJ-001-A and PRJ-001-B for PRJ-001. */
function partsOf(id: string, from: TicketNode, nodes: readonly TicketNode[]): readonly TicketNode[] {
  return nodes.filter((node: TicketNode): boolean => node.folder === from.folder && idKey(node.id).startsWith(`${idKey(id)}-`));
}

function toKnown(ticket: TicketNode): KnownDependency {
  return { kind: 'ticket', id: ticket.id, ticket };
}

/**
 * Link the tickets. A ticket waits for the ids its own dependencies name, and for every ticket that says it blocks it,
 * so a new ticket can hold back a release without two branches editing the release ticket's one line. An id without a
 * file of its own stands for the parts it was split into.
 */
export function createGraph(folders: readonly TicketFolder[]): TicketGraph {
  const nodes: readonly TicketNode[] = folders.flatMap(({ path, tickets }: TicketFolder): readonly TicketNode[] =>
    tickets.map((ticket: Ticket): TicketNode => ({ ...ticket, folder: path })),
  );
  const find: Finder = createFinder(nodes);
  let dependencies: Map<TicketNode, readonly Dependency[]> = new Map();
  let children: Map<TicketNode, readonly TicketNode[]> = new Map();
  for (const node of nodes) {
    const own: readonly Dependency[] = node.dependencies.flatMap((id: string): readonly Dependency[] => {
      const tickets: readonly TicketNode[] = find(id, node);
      const found: readonly TicketNode[] = tickets.length === 0 ? partsOf(id, node, nodes) : tickets;
      return found.length === 0 ? [{ kind: 'missing', id }] : found.map(toKnown);
    });
    // One file can answer to several of the ids, and it is still one ticket to wait for.
    const byTicket: ReadonlyMap<unknown, Dependency> = new Map(
      own.map((dependency: Dependency): readonly [unknown, Dependency] => [
        dependency.kind === 'missing' ? dependency.id : dependency.ticket,
        dependency,
      ]),
    );
    dependencies.set(
      node,
      [...byTicket.values()].filter((dependency: Dependency): boolean => dependency.kind === 'missing' || dependency.ticket !== node),
    );
  }
  for (const node of nodes) {
    for (const blocked of node.blocks.flatMap((id: string): readonly TicketNode[] => find(id, node))) {
      const waits: readonly Dependency[] = dependencies.get(blocked) ?? [];
      const isKnown: boolean = waits.some((dependency: Dependency): boolean => dependency.kind === 'ticket' && dependency.ticket === node);
      if (blocked !== node && !isKnown) {
        dependencies.set(blocked, [...waits, toKnown(node)]);
      }
    }
    for (const parent of node.parent === undefined ? [] : find(node.parent, node)) {
      if (parent !== node) {
        children.set(parent, [...(children.get(parent) ?? []), node]);
      }
    }
  }
  return { nodes, dependencies, children };
}

/** What a ticket waits for directly. */
export function dependenciesOf(graph: TicketGraph, node: TicketNode): readonly Dependency[] {
  return graph.dependencies.get(node) ?? [];
}

/** Everything a ticket waits for, directly or through another ticket. */
export function allDependenciesOf(graph: TicketGraph, node: TicketNode): readonly Dependency[] {
  let found: Map<string, Dependency> = new Map();
  let queue: TicketNode[] = [node];
  for (let next: TicketNode | undefined = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const dependency of dependenciesOf(graph, next)) {
      const key: string = dependency.kind === 'ticket' ? `${dependency.ticket.folder}/${dependency.ticket.file}` : dependency.id;
      if (!found.has(key) && !(dependency.kind === 'ticket' && dependency.ticket === node)) {
        found.set(key, dependency);
        if (dependency.kind === 'ticket') {
          queue.push(dependency.ticket);
        }
      }
    }
  }
  return [...found.values()];
}

/** A ticket's state, with a group done when it has children and every one of them is, groups among them too. */
export function stateOf(graph: TicketGraph, node: TicketNode): TicketState {
  return groupState(graph, node, []);
}

function groupState(graph: TicketGraph, node: TicketNode, above: readonly TicketNode[]): TicketState {
  const children: readonly TicketNode[] = graph.children.get(node) ?? [];
  // Groups that are each other's parent stay open.
  if (node.state !== 'group' || children.length === 0 || above.includes(node)) {
    return node.state;
  }
  const isDone: boolean = children.every((child: TicketNode): boolean => isSettled(groupState(graph, child, [...above, node])));
  return isDone ? 'done' : node.state;
}

/** The circles in what tickets wait for, each as the tickets around it. One circle per group of tickets caught in one. */
export function findCycles(graph: TicketGraph): readonly (readonly TicketNode[])[] {
  let finished: Set<TicketNode> = new Set();
  let cycles: (readonly TicketNode[])[] = [];
  let path: TicketNode[] = [];
  const visit = (node: TicketNode): void => {
    path.push(node);
    for (const dependency of dependenciesOf(graph, node)) {
      if (dependency.kind === 'missing' || finished.has(dependency.ticket)) {
        continue;
      }
      const start: number = path.indexOf(dependency.ticket);
      if (start === -1) {
        visit(dependency.ticket);
      } else {
        cycles.push(path.slice(start));
      }
    }
    path.pop();
    finished.add(node);
  };
  for (const node of graph.nodes) {
    if (!finished.has(node)) {
      visit(node);
    }
  }
  return cycles;
}
