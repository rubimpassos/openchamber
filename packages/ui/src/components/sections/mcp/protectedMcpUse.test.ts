import { describe, expect, test } from 'bun:test';
import type { ProtectedMcpStatus, ProtectedProjects } from './protectedMcp';
import { connectionUse, liveSelection, usedInProject } from './protectedMcpUse';

const FIRST = 'pmcp_00000000000000a1';
const SECOND = 'pmcp_00000000000000b2';

/** The first account everywhere, the second in one project, and a project that turned the name off. */
const projects: ProtectedProjects = {
  global: { jira: { connection: FIRST } },
  projects: [
    { directory: '/plain', servers: {} },
    { directory: '/client', servers: { jira: { connection: SECOND } } },
    { directory: '/off', servers: { jira: { connection: FIRST, disabled: true } } },
    { directory: '/unreadable', servers: null },
  ],
};

const statusIn = (effective: NonNullable<ProtectedMcpStatus['selections']>['effective']): ProtectedMcpStatus => ({
  host: { supported: true }, service: { state: 'not_installed' }, selections: { global: {}, project: {}, effective }, selectionsError: null,
});

describe('where a connection is used', () => {
  test('an account used everywhere names the projects it does not reach', () => {
    const use = connectionUse(projects, 'jira', FIRST);
    expect(use).toEqual({ name: 'jira', everywhere: true, directories: [], except: ['/client', '/off'], others: ['/client'], taken: false });
    expect(['/plain', '/client', '/off'].filter((directory) => usedInProject(use, directory))).toEqual(['/plain']);
  });

  test('an account of chosen projects knows another one covers the rest', () => {
    const use = connectionUse(projects, 'jira', SECOND);
    expect(use).toEqual({ name: 'jira', everywhere: false, directories: ['/client'], except: [], others: [], taken: true });
    expect(['/plain', '/client'].filter((directory) => usedInProject(use, directory))).toEqual(['/client']);
  });

  test('the open project speaks for a connection it uses, and a project that does otherwise', () => {
    // Given
    const status = statusIn({ jira: { connection: FIRST } });
    const live = (id: string) => liveSelection(status, projects, [connectionUse(projects, 'jira', id)], id, '/plain');
    // Then
    expect(live(FIRST)).toEqual({ directory: '/plain', names: ['jira'] });
    expect(live(SECOND)).toEqual({ directory: '/client', names: ['jira'] });
    expect(liveSelection(status, null, [], SECOND, '/plain')).toEqual({ directory: '/plain', names: [] });
  });
});
