import { expect, test } from 'bun:test';
import type { ProtectedCard } from '@/components/sections/mcp/protectedMcpCards';
import { installedMcpServers } from './installedMcp';

const card = (id: string, use: ProtectedCard['use']): ProtectedCard => ({
  connection: { id, name: 'aws', revision: 1, enabled: true, transport: 'http', credential: 'none', target: { kind: 'url', label: 'https://aws.test/mcp' } },
  name: 'aws', use, global: use !== 'unused', project: use === 'project',
});
const configured = { name: 'aws', type: 'remote' as const, url: 'https://aws.test/mcp' };
const pick = (cards: ProtectedCard[], servers = [configured]) => {
  const found = installedMcpServers(cards, servers).get('aws');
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
