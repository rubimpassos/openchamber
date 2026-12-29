import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { MACHINE_BRIDGE_ROUTE } from './bridge-contract.js';
import { createOwnerMachineBridge } from './bridge-owner.js';
import { createDelegations } from './delegations.js';
import { NodeError } from './errors.js';

const NODE = '14451656462e';
const closers = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

const work = (id, request) => ({ revision: 'a:1', work: { id, request } });
const create = { kind: 'request', nodeId: NODE, method: 'POST', path: '/api/openchamber/control', body: JSON.stringify({ action: 'session.create', input: {} }), timeoutMs: 60_000 };
const FIRST = '6f2f0c53-7a0f-4b51-9f0e-1c7f0a5a9f10';
const SECOND = '0b1f2a64-55ef-4a55-8f0e-3a0b8a6b7c11';

/** A front door against a scripted agent server: `pages` answers the polls in order, then a poll stays open. */
const setup = async ({ pages = [], onPost = () => 204, perform = async () => ({ status: 200, body: Readable.from([Buffer.from('{}')]) }), records } = {}) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'openchamber-bridge-owner-'));
  closers.push(() => fs.rm(directory, { recursive: true, force: true }));
  if (records !== undefined) await fs.writeFile(path.join(directory, 'delegations.json'), records);
  const logger = { warn: vi.fn() };
  const delegations = createDelegations({ directory, logger });
  const posts = [];
  const polls = [];
  const waits = [];
  const idle = Promise.withResolvers();
  const answer = (statusCode, body = '') => Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { statusCode, headers: {} });
  const upstream = {
    request: async ({ method, path: route, body, signal }) => {
      const name = route.slice(MACHINE_BRIDGE_ROUTE.length);
      if (method === 'POST') {
        posts.push({ name, body });
        const outcome = await onPost(name, body, posts);
        if (outcome instanceof Error) throw outcome;
        return answer(outcome);
      }
      polls.push(new URLSearchParams(name.split('?')[1]).get('known'));
      const page = await pages.shift();
      if (page === undefined) {
        idle.resolve();
        return new Promise((_, reject) => { signal.addEventListener('abort', () => reject(new Error('closed')), { once: true }); });
      }
      if (page instanceof Error) throw page;
      return page === null ? answer(204) : answer(200, JSON.stringify(page));
    },
  };
  const request = vi.fn(perform);
  const node = { id: NODE, name: 'island', serverId: 'machine-1', auto: true, agents: true, last: null, routes: [{ kind: 'direct', url: 'http://10.0.0.7:3000' }] };
  const bridge = createOwnerMachineBridge({
    upstream, logger, delegations,
    host: { known: async () => [node], want: () => undefined, request, liveOf: () => ({ reach: 'online', route: 'direct', status: null, projects: null, checkedAt: 1 }) },
    hubId: async () => 'hub', askStatus: async () => null, holderOf: () => null, findHolder: async () => null, reread: () => undefined,
    wait: async (ms) => { waits.push(ms); },
  });
  closers.push(() => bridge.close());
  bridge.start();
  const named = (prefix) => posts.filter(({ name }) => name.startsWith(prefix));
  return { named, polls, waits, request, logger, idle: idle.promise, directory };
};

describe('the front door at work for the agents behind it', () => {
  it('sends an answer again until the agent server takes it', async () => {
    let failures = 2;
    const { named, idle } = await setup({ pages: [work(FIRST, create)], onPost: (name) => (name.startsWith('/answer') && failures-- > 0 ? new Error('reset') : 204) });
    await idle;
    await vi.waitFor(() => expect(named(`/answer/${FIRST}?status=200`)).toHaveLength(3));
  });

  it('keeps its running work when a poll breaks, and says so when it connects again', async () => {
    const release = Promise.withResolvers();
    const { named, idle } = await setup({ pages: [work(FIRST, create), new Error('reset')], perform: () => release.promise });
    await idle;
    const connects = named('/connect').map(({ body }) => JSON.parse(body));
    expect(connects.map(({ working }) => working)).toEqual([[], [FIRST]]);
    expect(connects[1].instance).toBe(connects[0].instance);
    release.resolve({ status: 200, body: Readable.from([Buffer.from('{}')]) });
    await vi.waitFor(() => expect(named('/answer')).toHaveLength(1));
  });

  it('goes on when its copy of the records cannot be saved', async () => {
    const mended = Promise.withResolvers();
    const { named, polls, waits, idle, directory, logger } = await setup({
      pages: [{ ...work(FIRST, create), delegations: [] }, { revision: 'a:1', work: null, delegations: [] }, mended.promise],
      onPost: async (name) => {
        // A directory in the file's place: every write of the copy fails from here on.
        if (name === '/connect') await fs.mkdir(path.join(directory, 'delegations.json'));
        return 204;
      },
    });
    await vi.waitFor(() => expect(polls).toHaveLength(3));
    await vi.waitFor(() => expect(named('/answer')).toHaveLength(1));
    expect(logger.warn.mock.calls.filter(([message]) => message.includes('could not be copied'))).toHaveLength(1);

    // The records come again until they are saved.
    await fs.rmdir(path.join(directory, 'delegations.json'));
    mended.resolve({ revision: 'a:1', work: null, delegations: [] });
    await idle;
    expect(polls).toEqual(['', '', '', 'a:1']);
    expect(waits).toEqual([1000]);
    expect(named('/connect')).toHaveLength(1);
    expect(JSON.parse(await fs.readFile(path.join(directory, 'delegations.json'), 'utf8')).delegations).toEqual([]);
  });

  it('runs a request once however often the agent server repeats it', async () => {
    const release = Promise.withResolvers();
    const { idle, request } = await setup({ pages: [work(FIRST, create), work(FIRST, create), work(FIRST, create)], perform: () => release.promise });
    await idle;
    await vi.waitFor(() => expect(request).toHaveBeenCalled());
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('tells the agent server that a machine is away without its address', async () => {
    const { named, idle, logger } = await setup({
      pages: [work(FIRST, create), work(SECOND, { ...create, path: '/api/fs/read', method: 'GET', body: null })],
      perform: async () => { throw new NodeError('node_unreachable', 'The machine could not be reached: connect ECONNREFUSED 10.0.0.7:3000'); },
    });
    await idle;
    await vi.waitFor(() => expect(named('/failure')).toHaveLength(2));
    const failures = Object.fromEntries(named('/failure').map(({ name, body }) => [name, JSON.parse(body)]));
    expect(failures[`/failure/${FIRST}`]).toEqual({ code: 'node_unreachable', message: expect.not.stringContaining('10.0.0.7') });
    expect(failures[`/failure/${SECOND}`]).toMatchObject({ code: 'node_refused' });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('10.0.0.7'));
  });

  it('pauses when the agent server does not hold a poll it has nothing for', async () => {
    const { waits, idle } = await setup({ pages: [null, null, { revision: '', work: null }] });
    await idle;
    expect(waits).toEqual([1000, 1000, 1000]);
  });

  it('replaces an unreadable copy with the records of the agent server', async () => {
    const record = { sessionId: 'ses_child', nodeId: NODE, parentSessionId: 'ses_parent', recipient: { kind: 'session', sessionId: 'ses_parent' }, createdAt: new Date().toISOString(), closedAt: null };
    const { named, idle, directory } = await setup({ records: '{"version":1,"deleg', pages: [{ revision: 'a:1', work: null, delegations: [record] }] });
    await idle;
    expect(JSON.parse(named('/connect')[0].body).delegations).toBe(null);
    expect(JSON.parse(await fs.readFile(path.join(directory, 'delegations.json'), 'utf8')).delegations).toEqual([record]);
  });

  it('leaves an unreadable copy alone and names it when the agent server has no records either', async () => {
    const { logger, directory } = await setup({ records: '{"version":1,"deleg', onPost: (_name, _body, posts) => (posts.length === 1 ? 409 : new Promise(() => undefined)) });
    await vi.waitFor(() => expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('the agent server has none')));
    expect(await fs.readFile(path.join(directory, 'delegations.json'), 'utf8')).toBe('{"version":1,"deleg');
  });
});
