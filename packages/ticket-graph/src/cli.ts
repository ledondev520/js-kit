#!/usr/bin/env node
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import type { ParseArgsConfig } from 'node:util';
import { checkTickets, countStates, readyTickets, shorten, ticketPath } from './check.js';
import type { CheckOptions, Finding } from './check.js';
import { readTicketFolders } from './folder.js';
import type { ReadOptions, TicketFolder } from './folder.js';
import { allDependenciesOf, createGraph, dependenciesOf, stateOf } from './graph.js';
import type { Dependency, TicketGraph, TicketNode } from './graph.js';
import { idKey } from './ids.js';
import { isStatedState } from './states.js';
import type { StatedState, TicketState } from './states.js';

const USAGE: string = `ticket-graph check [<path>...]        what is wrong with the tickets; exit 1 when something is
ticket-graph ready [<path>...]        the tickets that can start now
ticket-graph list  [<path>...]        every ticket with its state and what it still waits for
ticket-graph deps <id> [<path>...]    what one ticket waits for; --all follows it all the way down

A path is a ticket folder, or a repository whose folders named "tickets" are read. The default is this folder.

  --evidence <file>       the file that proves a ticket is done, such as "verification/{id}.md", from the
                          folder that holds the ticket folder
  --status <words=state>  a status wording of your own; the state is done, review, active, blocked, todo,
                          dropped or group. May be given more than once
  --allow-missing <id>    an id that may be named without a ticket file; "PRJ-0*" allows all that start so.
                          May be given more than once
  --strict                also require PRJ-001-slug.md, "# PRJ-001 - Title" and the sections Goal, Scope,
                          Acceptance criteria and Dependencies
  --all                   with deps: also what those tickets wait for
  --json                  print JSON

Exit status: 0 fine, 1 check found something, 2 wrong use or no ticket to read.
`;

const OPTIONS = {
  evidence: { type: 'string' },
  status: { type: 'string', multiple: true },
  'allow-missing': { type: 'string', multiple: true },
  strict: { type: 'boolean' },
  all: { type: 'boolean' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const satisfies ParseArgsConfig['options'];

type CommandLine = {
  readonly command: string | undefined;
  readonly rest: readonly string[];
  readonly read: ReadOptions;
  readonly check: CheckOptions;
  readonly isDeep: boolean;
  readonly isJson: boolean;
  readonly isHelp: boolean;
};

type Output = {
  readonly json: unknown;
  readonly lines: readonly string[];
  readonly exitCode: number;
};

/** A mistake in how the command was called, or a folder with nothing to read. */
class UsageError extends Error {
  override readonly name: string = 'UsageError';
}

function parseWords(values: readonly string[]): ReadonlyMap<string, StatedState> {
  let words: Map<string, StatedState> = new Map();
  for (const value of values) {
    const at: number = value.lastIndexOf('=');
    const state: string = value.slice(at + 1).trim();
    if (at < 1 || !isStatedState(state)) {
      throw new UsageError(`--status takes <words>=<state>, not "${value}"`);
    }
    words.set(value.slice(0, at), state);
  }
  return words;
}

function shownPath(path: string): string {
  const fromHere: string = relative(process.cwd(), path);
  return (fromHere === '' ? '.' : fromHere.startsWith('..') ? path : fromHere).replaceAll(sep, '/');
}

function shownFile(node: TicketNode): string {
  return shownPath(ticketPath(node));
}

function dependencyState(graph: TicketGraph, dependency: Dependency): string {
  return dependency.kind === 'missing' ? 'no ticket file' : stateOf(graph, dependency.ticket);
}

function openDependencies(graph: TicketGraph, node: TicketNode): readonly string[] {
  return dependenciesOf(graph, node)
    .filter((dependency: Dependency): boolean => !['done', 'dropped'].includes(dependencyState(graph, dependency)))
    .map((dependency: Dependency): string => dependency.id);
}

function summary(graph: TicketGraph, folders: readonly TicketFolder[]): string {
  const states: readonly string[] = [...countStates(graph)].map(
    ([state, count]: readonly [TicketState, number]): string => `${count} ${state === 'unstated' ? 'without a status' : state}`,
  );
  const others: number = folders.reduce((count: number, folder: TicketFolder): number => count + folder.otherFiles.length, 0);
  return `${graph.nodes.length} tickets (${states.join(', ')})${others === 0 ? '' : `, ${others} other ${others === 1 ? 'file' : 'files'} skipped`}`;
}

async function check(graph: TicketGraph, folders: readonly TicketFolder[], options: CheckOptions): Promise<Output> {
  const findings: readonly Finding[] = await checkTickets(graph, options);
  return {
    json: {
      ok: findings.length === 0,
      tickets: graph.nodes.length,
      states: Object.fromEntries(countStates(graph)),
      findings: findings.map((finding: Finding): Finding => ({ ...finding, file: shownPath(finding.file) })),
      otherFiles: folders.flatMap((folder: TicketFolder): readonly string[] =>
        folder.otherFiles.map((file: string): string => `${shownPath(folder.path)}/${file}`),
      ),
    },
    lines: [
      ...findings.map((finding: Finding): string => `${shownPath(finding.file)}: ${finding.rule}: ${finding.message}`),
      `${summary(graph, folders)}: ${findings.length === 0 ? 'nothing wrong' : `${findings.length} found`}`,
    ],
    exitCode: findings.length === 0 ? 0 : 1,
  };
}

function describe(graph: TicketGraph, node: TicketNode): object {
  const { id, title, status, humanActions, mentions, foreign }: TicketNode = node;
  return {
    id,
    title,
    file: shownFile(node),
    state: stateOf(graph, node),
    status,
    dependencies: dependenciesOf(graph, node).map((dependency: Dependency): object => ({
      id: dependency.id,
      state: dependencyState(graph, dependency),
    })),
    waitsFor: openDependencies(graph, node),
    humanActions,
    mentions,
    foreign,
  };
}

function ready(graph: TicketGraph, folders: readonly TicketFolder[], options: CheckOptions): Output {
  const nodes: readonly TicketNode[] = readyTickets(graph, options);
  const active: readonly TicketNode[] = graph.nodes.filter((node: TicketNode): boolean => node.state === 'active');
  const unclear: readonly TicketNode[] = graph.nodes.filter((node: TicketNode): boolean => node.state === 'unknown');
  const hasNoState: boolean = graph.nodes.every((node: TicketNode): boolean => node.state === 'unstated');
  return {
    json: {
      ready: nodes.map((node: TicketNode): object => describe(graph, node)),
      active: active.map((node: TicketNode): string => node.id),
      unclear: unclear.map((node: TicketNode): string => node.id),
    },
    lines: [
      ...nodes.flatMap((node: TicketNode): readonly string[] => [
        `${node.id}  ${node.title}`,
        ...node.humanActions.map((action: string): string => `    needs a person: ${action}`),
        ...(node.mentions.length === 0
          ? []
          : [`    also mentions ${node.mentions.join(', ')} without saying it waits: read its dependencies`]),
        ...(node.foreign.length === 0 ? [] : [`    also names ${node.foreign.join(', ')}, which is like no ticket read here: look it up`]),
      ]),
      ...(nodes.length === 0 ? [`nothing can start: ${summary(graph, folders)}`] : []),
      ...(active.length === 0 ? [] : [`in progress: ${active.map((node: TicketNode): string => node.id).join(', ')}`]),
      ...(unclear.length === 0
        ? []
        : [`left out, because their status is unclear: ${unclear.map((node: TicketNode): string => node.id).join(', ')}`]),
      ...(hasNoState
        ? ['no ticket says whether it is done, so this is where the work starts; --evidence can name the file that proves it']
        : []),
    ],
    exitCode: 0,
  };
}

function list(graph: TicketGraph, folders: readonly TicketFolder[]): Output {
  return {
    json: { tickets: graph.nodes.map((node: TicketNode): object => describe(graph, node)) },
    lines: [
      ...graph.nodes.map((node: TicketNode): string => {
        const open: readonly string[] = openDependencies(graph, node);
        return `${node.id}  ${stateOf(graph, node)}  ${node.title}${open.length === 0 ? '' : `  (waits for ${open.join(', ')})`}`;
      }),
      summary(graph, folders),
    ],
    exitCode: 0,
  };
}

function deps(graph: TicketGraph, id: string, isDeep: boolean): Output {
  const nodes: readonly TicketNode[] = graph.nodes.filter((node: TicketNode): boolean =>
    node.ids.some((other: string): boolean => idKey(other) === idKey(id)),
  );
  const [node, second]: readonly TicketNode[] = nodes;
  if (node === undefined) {
    throw new UsageError(`there is no ticket ${id}`);
  }
  if (second !== undefined) {
    throw new UsageError(`${id} is in more than one place: ${nodes.map(shownFile).join(', ')}. Name one ticket folder`);
  }
  const found: readonly Dependency[] = isDeep ? allDependenciesOf(graph, node) : dependenciesOf(graph, node);
  const open: readonly string[] = found
    .filter((dependency: Dependency): boolean => !['done', 'dropped'].includes(dependencyState(graph, dependency)))
    .map((dependency: Dependency): string => dependency.id);
  return {
    json: {
      id: node.id,
      state: stateOf(graph, node),
      dependencies: found.map((one: Dependency): object => ({ id: one.id, state: dependencyState(graph, one) })),
      waitsFor: open,
      mentions: node.mentions,
      foreign: node.foreign,
    },
    lines: [
      ...found.map(
        (one: Dependency): string =>
          `${one.id}  ${dependencyState(graph, one)}${one.kind === 'ticket' && one.ticket.status !== '' ? `  "${shorten(one.ticket.status)}"` : ''}`,
      ),
      `${node.id} waits for ${found.length}; still open: ${open.length === 0 ? 'none' : open.join(', ')}`,
      ...(node.mentions.length === 0 ? [] : [`its dependency section also mentions ${node.mentions.join(', ')}, which do not count`]),
      ...(node.foreign.length === 0 ? [] : [`it also names ${node.foreign.join(', ')}, which is like no ticket read here`]),
    ],
    exitCode: 0,
  };
}

function parseCommandLine(args: readonly string[]): CommandLine {
  const parsed: ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>> = parseArgs({
    args: [...args],
    options: OPTIONS,
    allowPositionals: true,
  });
  const [command, ...rest]: readonly string[] = parsed.positionals;
  return {
    command,
    rest,
    read: {
      words: parseWords(parsed.values.status ?? []),
      ...(parsed.values.evidence === undefined ? {} : { evidence: parsed.values.evidence }),
    },
    check: { allowMissing: parsed.values['allow-missing'] ?? [], isStrict: parsed.values.strict === true },
    isDeep: parsed.values.all === true,
    isJson: parsed.values.json === true,
    isHelp: parsed.values.help === true,
  };
}

/** Whether a folder is a path or lies below it. */
function isUnder(folder: string, path: string): boolean {
  const fromPath: string = relative(resolve(path), folder);
  return fromPath.split(/[\\/]/)[0] !== '..' && !isAbsolute(fromPath);
}

async function run(line: CommandLine): Promise<Output> {
  if (line.isHelp || line.command === undefined) {
    return { json: { usage: USAGE }, lines: [USAGE.trimEnd()], exitCode: line.isHelp ? 0 : 2 };
  }
  if (!['check', 'ready', 'list', 'deps'].includes(line.command)) {
    throw new UsageError(`there is no command "${line.command}"; see --help`);
  }
  const [id, ...afterId]: readonly string[] = line.rest;
  if (line.command === 'deps' && id === undefined) {
    throw new UsageError('deps needs a ticket id');
  }
  const given: readonly string[] = line.command === 'deps' ? afterId : line.rest;
  const paths: readonly string[] = given.length === 0 ? ['.'] : given;
  const folders: readonly TicketFolder[] = await readTicketFolders(paths, line.read);
  const empty: readonly string[] = paths.filter(
    (path: string): boolean => !folders.some((folder: TicketFolder): boolean => folder.tickets.length > 0 && isUnder(folder.path, path)),
  );
  if (empty.length > 0) {
    throw new UsageError(`no ticket found under ${given.length === 0 ? 'this folder' : empty.join(', ')}`);
  }
  const graph: TicketGraph = createGraph(folders);
  switch (line.command) {
    case 'check':
      return check(graph, folders, line.check);
    case 'ready':
      return ready(graph, folders, line.check);
    case 'deps':
      return deps(graph, id ?? '', line.isDeep);
    default:
      return list(graph, folders);
  }
}

try {
  const line: CommandLine = parseCommandLine(process.argv.slice(2));
  const output: Output = await run(line);
  const text: string = line.isJson ? JSON.stringify(output.json, null, 2) : output.lines.join('\n');
  (output.exitCode === 2 ? process.stderr : process.stdout).write(`${text}\n`);
  process.exitCode = output.exitCode;
} catch (error) {
  // Wrong use or an unreadable path: one line says what, and a stack trace would only hide it.
  process.stderr.write(`ticket-graph: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
