import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allDependenciesOf, createGraph, readTicketFolders, readyTickets, stateOf } from '../src/index.js';
import type { Dependency, TicketGraph, TicketNode } from '../src/index.js';
import { check, findNode, makeFolder, readGraph, runCli } from './support.js';

const PACK: Readonly<Record<string, string>> = {
  'tickets/PRJ-001-base.md': '# PRJ-001 - Base\n\nStatus: done\n',
  'tickets/PRJ-002-screen.md':
    '# PRJ-002 - Screen\n\nStatus: open\n\n## Dependencies\n\nPRJ-001.\n\n## Human actions\n\n- HA-1 - Create the account (at this ticket)\n- HA-2 - Pick a name (done)\n',
  'tickets/PRJ-003-export.md':
    '# PRJ-003 - Export\n\nStatus: open\n\n## Dependencies\n\nPRJ-002. PRJ-001 helps too.\n\n## Human actions\n\nNone.\n',
};

function ids(nodes: readonly TicketNode[]): readonly string[] {
  return nodes.map((node: TicketNode): string => node.id);
}

describe('checkTickets', (): void => {
  it('finds nothing wrong with a good pack', async (): Promise<void> => {
    expect(await check(PACK)).toEqual([]);
  });

  it('finds a dependency without a ticket file, unless it is allowed', async (): Promise<void> => {
    const files: Readonly<Record<string, string>> = { ...PACK, 'tickets/PRJ-004-x.md': '# PRJ-004 - X\n\nDepends on: PRJ-040, PRJ-051\n' };
    expect(await check(files)).toEqual([
      'missing-dependency PRJ-004-x.md PRJ-004 waits for PRJ-040, which has no ticket file',
      'missing-dependency PRJ-004-x.md PRJ-004 waits for PRJ-051, which has no ticket file',
    ]);
    expect(await check(files, { allowMissing: ['prj-40', 'PRJ-05*'] })).toEqual([]);
  });

  it('finds every circle, through Blocks too', async (): Promise<void> => {
    const found: readonly string[] = await check({
      'tickets/PRJ-001-a.md': '# PRJ-001 - A\n\nDepends on: PRJ-002\n',
      'tickets/PRJ-002-b.md': '# PRJ-002 - B\n\nDepends on: PRJ-001\n',
      'tickets/PRJ-003-c.md': '# PRJ-003 - C\n\n## Blocks\n\nPRJ-004\n',
      'tickets/PRJ-004-d.md': '# PRJ-004 - D\n\n## Blocks\n\nPRJ-003\n',
    });
    expect(found).toEqual([
      'circle PRJ-001-a.md the dependencies go round: PRJ-001 -> PRJ-002 -> PRJ-001',
      'circle PRJ-003-c.md the dependencies go round: PRJ-003 -> PRJ-004 -> PRJ-003',
    ]);
  });

  it('finds a done ticket that waits for an open one', async (): Promise<void> => {
    expect(await check({ ...PACK, 'tickets/PRJ-004-x.md': '# PRJ-004 - X\n\nStatus: Complete\nDepends on: PRJ-001, PRJ-003\n' })).toEqual([
      'done-too-early PRJ-004-x.md PRJ-004 is done, but it waits for PRJ-003, which is todo ("open")',
    ]);
  });

  it('finds an open ticket that waits for a dropped one', async (): Promise<void> => {
    expect(
      await check({
        'tickets/PRJ-001-a.md': '# PRJ-001 - A\n\nStatus: Canceled\n',
        'tickets/PRJ-002-b.md': '# PRJ-002 - B\n\nStatus: open\nDepends on: PRJ-001\n',
        'tickets/PRJ-003-c.md': '# PRJ-003 - C\n\nStatus: done\nDepends on: PRJ-001\n',
      }),
    ).toEqual(['dropped-dependency PRJ-002-b.md PRJ-002 waits for PRJ-001, which was dropped ("Canceled")']);
  });

  it('finds a status it cannot place, unless its wording is given', async (): Promise<void> => {
    const files: Readonly<Record<string, string>> = { 'tickets/PRJ-001-a.md': '# PRJ-001 - A\n\nStatus: vibing\n' };
    expect(await check(files)).toEqual(['unknown-status PRJ-001-a.md "vibing" does not start with a status this tool knows']);
    expect(await check(files, { words: new Map([['vibing', 'active']]) })).toEqual([]);
  });

  it('finds two tickets with one id and a heading with another one', async (): Promise<void> => {
    expect(
      await check({
        'tickets/PRJ-001-a.md': '# PRJ-001 - A\n',
        'tickets/old/PRJ-1-b.md': '# PRJ-001 - B\n',
        'tickets/PRJ-003-c.md': '# PRJ-004 - C\n',
      }),
    ).toEqual([
      'wrong-id PRJ-003-c.md the file is PRJ-003 and its heading says PRJ-004',
      'duplicate-id PRJ-1-b.md PRJ-1 is also PRJ-001-a.md',
    ]);
  });

  it('finds links to files that do not exist', async (): Promise<void> => {
    expect(
      await check({
        'evidence/PRJ-001 proof.md': 'x',
        'tickets/PRJ-001-a.md':
          '# PRJ-001 - A\n\n[Proof](../evidence/PRJ-001%20proof.md#run), [web](https://example.com/x.md), [here](#scope), [gone](../evidence/PRJ-002.md)\n\n`[code](nowhere.md)`\n',
      }),
    ).toEqual(['broken-link PRJ-001-a.md it links to ../evidence/PRJ-002.md, which does not exist']);
  });

  it('reads every way to write a link', async (): Promise<void> => {
    expect(
      await check({
        'tickets/my notes.md': 'x',
        'tickets/PRJ-001-a.md':
          '# PRJ-001 - A\n\n[a](<my notes.md>) [b](<../my proof.md>) [c][proof] [d](gone.md (Proof))\n\n[proof]: ../gone-too.md "Proof"\n',
      }),
    ).toEqual([
      'broken-link PRJ-001-a.md it links to ../my proof.md, which does not exist',
      'broken-link PRJ-001-a.md it links to gone.md, which does not exist',
      'broken-link PRJ-001-a.md it links to ../gone-too.md, which does not exist',
    ]);
  });

  it('finds a merge conflict marker', async (): Promise<void> => {
    expect(await check({ 'tickets/PRJ-001-a.md': '# PRJ-001 - A\n\n<<<<<<< HEAD\nOne\n' })).toEqual([
      'conflict-marker PRJ-001-a.md it holds a merge conflict marker',
    ]);
  });

  it('takes a line of equals signs for the underline of a heading', async (): Promise<void> => {
    expect(await check({ 'tickets/PRJ-001-a.md': '# PRJ-001 - A\n\nResults\n=======\n\nNone.\n' })).toEqual([]);
  });

  it('holds a pack to its format only when asked', async (): Promise<void> => {
    const whole: string = '# PRJ-001 — A\n\n## Goal\n\n## Scope\n\n## Acceptance Criteria\n\n## Dependencies\n\nNone.\n';
    const files: Readonly<Record<string, string>> = {
      'tickets/PRJ-001-a.md': whole,
      'tickets/PRJ-02.md': '# Second\n\n## Goal\n\n## Scope\n\n## Dependencies\n',
    };
    expect(await check(files)).toEqual([]);
    expect(await check(files, { isStrict: true })).toEqual([
      'format PRJ-02.md the file name is not PRJ-001-slug.md',
      'format PRJ-02.md the first heading is not "# PRJ-02 - Title"',
      'format PRJ-02.md there is no "## Acceptance criteria" section',
    ]);
  });
});

describe('evidence files', (): void => {
  const files: Readonly<Record<string, string>> = {
    'tickets/PRJ-001-a.md': '# PRJ-001 - A\n',
    'tickets/PRJ-002-b.md': '# PRJ-002 - B\n\n## Dependencies\n\nPRJ-001.\n',
    'tickets/PRJ-003-c.md': '# PRJ-003 - C\n\nStatus: done\n',
    'verification/PRJ-001.md': 'Tested.\n',
  };

  it('take a ticket without a status for done', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph(files, { evidence: 'verification/{id}.md' });
    expect(ids(readyTickets(graph))).toEqual(['PRJ-002']);
    expect(ids(readyTickets(await readGraph(files)))).toEqual(['PRJ-001']);
  });

  it('are missed when a ticket says it is done', async (): Promise<void> => {
    expect(await check(files, { evidence: 'verification/{id}.md' })).toEqual([
      'missing-evidence PRJ-003-c.md PRJ-003 says it is done, but its evidence file does not exist',
    ]);
  });
});

describe('readyTickets', (): void => {
  it('names open tickets whose dependencies are all done', async (): Promise<void> => {
    expect(ids(readyTickets(await readGraph(PACK)))).toEqual(['PRJ-002']);
  });

  it('leaves out blocked, started, built and unclear tickets, and those held by a missing one', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/PRJ-001-a.md': '# PRJ-001 - A\n\nStatus: blocked\n',
      'tickets/PRJ-002-b.md': '# PRJ-002 - B\n\nStatus: in progress\n',
      'tickets/PRJ-003-c.md': '# PRJ-003 - C\n\nStatus: implemented, not accepted\n',
      'tickets/PRJ-004-d.md': '# PRJ-004 - D\n\nStatus: vibing\n',
      'tickets/PRJ-005-e.md': '# PRJ-005 - E\n\nStatus: open\nDepends on: PRJ-077\n',
      'tickets/PRJ-006-f.md': '# PRJ-006 - F\n\nStatus: open\nDepends on: PRJ-003\n',
    });
    expect(ids(readyTickets(graph))).toEqual([]);
    expect(ids(readyTickets(graph, { allowMissing: ['PRJ-077'] }))).toEqual(['PRJ-005']);
  });

  it('takes a group for done when all of its tickets are', async (): Promise<void> => {
    const files: Readonly<Record<string, string>> = {
      'tickets/MAIL-001-cli.md': '# MAIL-001 - CLI\n\nStatus: grouping ticket; run its parts\n',
      'tickets/MAIL-001-01-a.md': '# MAIL-001-01 - A\n\nStatus: done\nParent: [MAIL-001](MAIL-001-cli.md)\n',
      'tickets/MAIL-001-02-b.md': '# MAIL-001-02 - B\n\nParent: MAIL-001 | Status: WAITING\n',
      'tickets/MAIL-002-app.md': '# MAIL-002 - App\n\nStatus: open\nDepends on: MAIL-001\n',
    };
    expect(ids(readyTickets(await readGraph(files)))).toEqual([]);
    const done: TicketGraph = await readGraph({
      ...files,
      'tickets/MAIL-001-02-b.md': '# MAIL-001-02 - B\n\nParent: MAIL-001 | Status: DONE\n',
    });
    expect(stateOf(done, findNode(done, 'MAIL-001'))).toBe('done');
    expect(ids(readyTickets(done))).toEqual(['MAIL-002']);
  });

  it('takes a group of groups for done, and leaves groups that hold each other open', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/PRJ-001-a.md': '# PRJ-001 - A\n\nStatus: epic\n',
      'tickets/PRJ-002-b.md': '# PRJ-002 - B\n\nStatus: epic\nParent: PRJ-001\n',
      'tickets/PRJ-003-c.md': '# PRJ-003 - C\n\nStatus: done\nParent: PRJ-002\n',
      'tickets/PRJ-004-d.md': '# PRJ-004 - D\n\nStatus: epic\nParent: PRJ-005\n',
      'tickets/PRJ-005-e.md': '# PRJ-005 - E\n\nStatus: epic\nParent: PRJ-004\n',
    });
    expect(graph.nodes.map((node: TicketNode): string => stateOf(graph, node))).toEqual(['done', 'done', 'done', 'group', 'group']);
  });
});

describe('human actions', (): void => {
  it('keeps every one that is not marked as done', async (): Promise<void> => {
    const list: string = [
      '1. Create the account',
      '2) Say when the page is done',
      '- [ ] Pick a name',
      '- [x] Buy the domain',
      '- Sign the form: done',
      '- Send the photo (done 2026-11-02)',
    ].join('\n');
    const graph: TicketGraph = await readGraph({ 'tickets/PRJ-001-a.md': `# PRJ-001 - A\n\n## Human actions\n\n${list}\n` });
    expect(findNode(graph, 'PRJ-001').humanActions).toEqual(['Create the account', 'Say when the page is done', 'Pick a name']);
  });
});

describe('allDependenciesOf', (): void => {
  it('follows dependencies all the way down, and stops in a circle', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/PRJ-001-a.md': '# PRJ-001 - A\n\nDepends on: PRJ-003\n',
      'tickets/PRJ-002-b.md': '# PRJ-002 - B\n\nDepends on: PRJ-001\n',
      'tickets/PRJ-003-c.md': '# PRJ-003 - C\n\nDepends on: PRJ-002, PRJ-009\n',
    });
    expect(allDependenciesOf(graph, findNode(graph, 'PRJ-002')).map((one: Dependency): string => one.id)).toEqual([
      'PRJ-001',
      'PRJ-003',
      'PRJ-009',
    ]);
  });
});

describe('the command', (): void => {
  it('checks the repository it stands in', async (): Promise<void> => {
    const result: ReturnType<typeof runCli> = runCli(await makeFolder({ ...PACK, 'tickets/README.md': '# Index\n' }), 'check');
    expect(result.stdout).toBe('3 tickets (1 done, 2 todo), 1 other file skipped: nothing wrong\n');
    expect(result.status).toBe(0);
  });

  it('exits 1 and names each file when something is wrong', async (): Promise<void> => {
    const root: string = await makeFolder({ ...PACK, 'tickets/PRJ-004-x.md': '# PRJ-004 - X\n\nDepends on: PRJ-050\n' });
    const result: ReturnType<typeof runCli> = runCli(root, 'check');
    expect(result.stdout.split('\n')[0]).toBe(
      'tickets/PRJ-004-x.md: missing-dependency: PRJ-004 waits for PRJ-050, which has no ticket file',
    );
    expect(result.status).toBe(1);
    expect(runCli(root, 'check', '--allow-missing', 'PRJ-050').status).toBe(0);
    const json: unknown = JSON.parse(runCli(root, 'check', '--json').stdout);
    expect(json).toMatchObject({ ok: false, tickets: 4, findings: [{ rule: 'missing-dependency', file: 'tickets/PRJ-004-x.md' }] });
  });

  it('says what can start, with what a person has to do first', async (): Promise<void> => {
    const result: ReturnType<typeof runCli> = runCli(await makeFolder(PACK), 'ready');
    expect(result.stdout).toBe('PRJ-002  Screen\n    needs a person: HA-1 - Create the account (at this ticket)\n');
    expect(result.status).toBe(0);
  });

  it('names what it could not look up beside a ticket that looks ready', async (): Promise<void> => {
    const root: string = await makeFolder({ 'tickets/PRJ-001-a.md': '# PRJ-001 - A\n\nStatus: open\nDepends on: OPS-004\n' });
    const note: string = 'also names OPS-004, which is like no ticket read here';
    expect(runCli(root, 'ready').stdout).toBe(`PRJ-001  A\n    ${note}: look it up\n`);
    expect(runCli(root, 'deps', 'PRJ-001').stdout).toContain(note);
  });

  it('exits 2 when one of several paths holds no ticket, or the evidence file is the same for all', async (): Promise<void> => {
    const root: string = await makeFolder({ ...PACK, 'docs/tickets/README.md': '# None yet\n', 'proof.md': 'x' });
    expect(runCli(root, 'check', 'tickets', 'docs').stderr).toBe('ticket-graph: no ticket found under docs\n');
    expect(runCli(root, 'check').status).toBe(0);
    const everywhere: ReturnType<typeof runCli> = runCli(root, 'list', '--evidence', 'proof.md');
    expect(everywhere.status).toBe(2);
    expect(everywhere.stderr).toContain('{id}');
  });

  it('says so when no ticket has a status', async (): Promise<void> => {
    const root: string = await makeFolder({ 'tickets/PRJ-001-a.md': '# PRJ-001 - A\n' });
    expect(runCli(root, 'ready').stdout).toContain('no ticket says whether it is done');
  });

  it('shows what one ticket waits for', async (): Promise<void> => {
    const root: string = await makeFolder(PACK);
    expect(runCli(root, 'deps', 'prj-3').stdout).toBe(
      'PRJ-002  todo  "open"\nPRJ-003 waits for 1; still open: PRJ-002\nits dependency section also mentions PRJ-001, which do not count\n',
    );
    expect(runCli(root, 'deps', 'PRJ-003', '--all').stdout).toContain('PRJ-001  done  "done"\nPRJ-003 waits for 2; still open: PRJ-002\n');
  });

  it('lists every ticket', async (): Promise<void> => {
    const lines: readonly string[] = runCli(await makeFolder(PACK), 'list').stdout.split('\n');
    expect(lines[2]).toBe('PRJ-003  todo  Export  (waits for PRJ-002)');
  });

  it.each([
    ['no ticket to read', ['check']],
    ['an unknown command', ['fly']],
    ['no command', []],
    ['a path that does not exist', ['check', 'nowhere']],
    ['an unknown option', ['check', '--fast']],
    ['a wrong state', ['check', '--status', 'vibing=fine']],
    ['deps without an id', ['deps']],
  ])('exits 2 for %s', async (_: string, args: readonly string[]): Promise<void> => {
    const result: ReturnType<typeof runCli> = runCli(await makeFolder({ 'README.md': '# Nothing\n' }), ...args);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toBe('');
  });

  it('exits 2 for an id that is not there, or in two folders', async (): Promise<void> => {
    const root: string = await makeFolder({ 'a/tickets/RUN-001-x.md': '# RUN-001 - X\n', 'b/tickets/RUN-001-y.md': '# RUN-001 - Y\n' });
    expect(runCli(root, 'deps', 'RUN-002').stderr).toBe('ticket-graph: there is no ticket RUN-002\n');
    expect(runCli(root, 'deps', 'RUN-001').stderr).toContain('is in more than one place');
    expect(runCli(root, 'deps', 'RUN-001', 'a/tickets').status).toBe(0);
  });

  it('reads a ticket folder with another name when it is given', async (): Promise<void> => {
    const root: string = await makeFolder({
      'work/issues/01-a.md': '# 01 - A\n',
      'work/issues/02-b.md': '# 02 - B\n\n**Blocked by:** 01\n',
    });
    const graph: TicketGraph = createGraph(await readTicketFolders([join(root, 'work/issues')]));
    expect(ids(readyTickets(graph))).toEqual(['01']);
  });
});
