import { expect, test } from 'bun:test';
import type { ProtectedCard } from '@/components/sections/mcp/protectedMcpCards';
import { GLOBAL_TARGET } from '@/components/sections/shared/projectTarget';
import { accountUrl, configuredMcpAccounts, installedMcpServers } from './installedMcp';

const card = (id: string, use: ProtectedCard['use']): ProtectedCard => ({
  connection: { id, name: 'aws', revision: 1, enabled: true, transport: 'http', credential: 'none', target: { kind: 'url', label: 'https://aws.test/mcp' } },
  name: 'aws', use, global: use !== 'unused', project: use === 'project',
});
const configured = { name: 'aws', type: 'remote' as const, url: 'https://aws.test/mcp' };
const pick = (cards: ProtectedCard[], servers = [configured]) => {
  const found = installedMcpServers(cards, configuredMcpAccounts(servers, [], [])).get('aws');
  return found?.kind === 'protected' ? found.card.connection.id : found?.kind;
};

test('a name stands for the server that runs here, whatever order the service lists them in', () => {
  for (const order of [(cards: ProtectedCard[]) => cards, (cards: ProtectedCard[]) => [...cards].reverse()]) {
    expect(pick(order([card('here', 'project'), card('elsewhere', 'off-here'), card('spare', 'unused')]))).toBe('here');
    expect(pick(order([card('everywhere', 'global'), card('spare', 'unused')]))).toBe('everywhere');
    expect(pick(order([card('off', 'off-here'), card('spare', 'unused')]))).toBe('configured');
    expect(pick(order([card('off', 'off-here'), card('spare', 'unused')]), [])).toBe('off');
  }
});

test('a server only another project has is found there, and one from its repository is left out', () => {
  // Given
  const own = (scope: 'local' | 'project' | 'user') => [{ ...configured, scope }];
  // When
  const accounts = configuredMcpAccounts([], [{ directory: '/repository', servers: own('project') }, { directory: '/one', servers: own('local') }, { directory: '/two', servers: own('local') }], []);
  // Then
  expect(accounts.get('aws')).toMatchObject([{ directory: '/one', places: [{ directory: '/one', scope: 'local' }, { directory: '/two', scope: 'local' }] }]);
  expect(configuredMcpAccounts(own('user'), [{ directory: '/one', servers: own('user') }], own('user')).get('aws'))
    .toMatchObject([{ directory: null, places: [{ directory: null, scope: 'user' }] }]);
});

test('the server for every project is listed beside the one the open project has instead', () => {
  // Given
  const own = (url: string, scope: 'local' | 'user') => [{ ...configured, url, scope }];
  const { url } = configured;
  // When
  const [here, ...others] = configuredMcpAccounts(own(accountUrl(url, [url]), 'local'), [], own(url, 'user')).get('aws') ?? [];
  // Then
  expect(here).toMatchObject({ directory: null, places: [{ scope: 'local' }] });
  expect(others).toMatchObject([{ directory: GLOBAL_TARGET, server: { url }, places: [{ scope: 'user' }] }]);
});

test('two addresses under one name are two accounts, the open project\'s first, and a new one gets an address of its own', () => {
  // Given
  const { url } = configured;
  const second = accountUrl(url, [url]);
  const own = (address: string) => [{ ...configured, url: address, scope: 'local' as const }];
  // When
  const accounts = configuredMcpAccounts(own(second), [{ directory: '/other', servers: own(url) }], []);
  // Then
  expect(accounts.get('aws')?.map(({ server, directory }) => [server.type === 'remote' && server.url, directory])).toEqual([[second, null], [url, '/other']]);
  expect(new Set([url, second, accountUrl(url, [url, second]), accountUrl(url, [])]).size).toBe(3);
  expect(new URL(second).pathname + new URL(second).search).toBe(new URL(url).pathname);
});
