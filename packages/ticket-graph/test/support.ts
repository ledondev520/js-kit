import { spawnSync } from 'node:child_process';
import type { SpawnSyncReturns } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach } from 'vitest';
import { checkTickets, createGraph, dependenciesOf, readTicketFolders } from '../src/index.js';
import type { CheckOptions, Dependency, Finding, ReadOptions, TicketGraph, TicketNode } from '../src/index.js';

const CLI: string = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

let made: string[] = [];

afterEach(async (): Promise<void> => {
  await Promise.all(made.map((path: string): Promise<void> => rm(path, { recursive: true, force: true })));
  made = [];
});

/** A folder with these files, removed after the test. */
export async function makeFolder(files: Readonly<Record<string, string>>): Promise<string> {
  const root: string = await mkdtemp(join(tmpdir(), 'ticket-graph-'));
  made.push(root);
  for (const [name, text] of Object.entries(files)) {
    const path: string = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  return root;
}

export async function readGraph(files: Readonly<Record<string, string>>, options?: ReadOptions): Promise<TicketGraph> {
  return createGraph(await readTicketFolders([await makeFolder(files)], options));
}

export function findNode(graph: TicketGraph, id: string): TicketNode {
  const node: TicketNode | undefined = graph.nodes.find((candidate: TicketNode): boolean => candidate.id === id);
  if (node === undefined) {
    throw new Error(`no ticket ${id} among ${graph.nodes.map((candidate: TicketNode): string => candidate.id).join(', ')}`);
  }
  return node;
}

/** What a ticket waits for, as ids. A missing one ends in `?`. */
export function waits(graph: TicketGraph, id: string): readonly string[] {
  return dependenciesOf(graph, findNode(graph, id)).map((one: Dependency): string => (one.kind === 'missing' ? `${one.id}?` : one.id));
}

/** The findings as `rule file message`, with the file's own name. */
export async function check(files: Readonly<Record<string, string>>, options?: CheckOptions & ReadOptions): Promise<readonly string[]> {
  const findings: readonly Finding[] = await checkTickets(await readGraph(files, options), options);
  return findings.map((finding: Finding): string => `${finding.rule} ${finding.file.split(/[\\/]/).at(-1) ?? ''} ${finding.message}`);
}

export function runCli(cwd: string, ...args: readonly string[]): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
}
