import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkoutFixture, checkoutMutation } from './bot-service-native-checkout.test-support.js';
import { createAgentBotNativeCheckouts } from './bot-service-native-checkout.js';
import { checkedBotServiceReply } from './bot-service-codec.js';
import { createNativeBotTransferSourceResolver } from '../bots/native-transfer-source.js';
import { botGit } from '../bots/production-git.js';
import { assertBotServiceReply, botBoundaryError, BOT_SERVICE_ROUTE } from './bot-service-contract.js';

describe('private native checkout allocation and resolution', () => {
  it.each(['pr', 'merge'])('reuses one native owner across concurrent calls and restart with %s admission', async (access) => {
    const f = await checkoutFixture();
    f.bot.projects[f.project.id] = access;
    await botGit(f.directory, ['checkout', '-b', 'primary']);
    await fs.writeFile(path.join(f.directory, 'primary-commit'), 'primary committed data\n');
    await botGit(f.directory, ['add', '.']);
    await botGit(f.directory, ['commit', '-m', 'Primary local work']);
    await fs.writeFile(path.join(f.directory, 'file.txt'), 'staged\n');
    await botGit(f.directory, ['add', 'file.txt']);
    await fs.writeFile(path.join(f.directory, 'file.txt'), 'unstaged\n');
    await fs.writeFile(path.join(f.directory, 'untracked'), 'untracked\n');
    const before = await f.primary();
    expect(await f.port.resolve(f.request)).toBeNull();

    const [created, replay] = await Promise.all([f.port.create(f.request), f.port.create(f.request)]);
    await f.restart();

    expect(created).toEqual(replay);
    expect(created.source).toEqual(f.source);
    expect(Object.keys(created).sort()).toEqual(['directory', 'source']);
    expect(created.directory).not.toBe(f.directory);
    expect(await f.build().resolve(f.request)).toEqual(created);
    expect(await f.build().create(f.request)).toEqual(created);
    expect(await fs.readFile(path.join(created.directory, 'file.txt'), 'utf8')).toBe('base\n');
    expect((await botGit(created.directory, ['rev-parse', 'HEAD'])).trim()).toBe(f.base);
    expect((await botGit(created.directory, ['status', '--porcelain=v1'])).trim()).toBe('');
    const resolveSource = createNativeBotTransferSourceResolver({ dataDir: f.deps.dataDir, readSettings: f.deps.readSettings });
    expect(await resolveSource(created.source)).toBe(created.directory);
    expect(await f.primary()).toEqual(before);
    expect(await fs.readFile(path.join(f.directory, 'untracked'), 'utf8')).toBe('untracked\n');
    expect(await fs.readFile(path.join(f.directory, 'primary-commit'), 'utf8')).toBe('primary committed data\n');
    expect(f.requests.every(({ input }) => JSON.stringify(input) === JSON.stringify(f.wire))).toBe(true);
    expect(f.created).toEqual([]);
    expect(f.clientDirectories).toEqual([]);
  });

  it.each(['read', 'absent', 'disabled', 'owner', 'project', 'registration'])(
    'rechecks current %s admission before either RPC, including replay', async (change) => {
      const f = await checkoutFixture();
      await f.port.create(f.request);
      const sent = f.requests.length;
      let code = 'BOT_PROJECT_ACCESS_REQUIRED';
      switch (change) {
        case 'read': f.bot.projects[f.project.id] = 'read'; break;
        case 'absent': delete f.bot.projects[f.project.id]; break;
        case 'disabled': f.bot.enabled = false; break;
        case 'owner': f.current.request.owner.botId = 'another-bot'; code = 'BOT_WORK_SCOPE_MISMATCH'; break;
        case 'project': f.current.request.project.id = 'another-project'; code = 'BOT_WORK_SCOPE_MISMATCH'; break;
        case 'registration': f.current.registered = false; break;
      }

      await expect(f.port.create(f.request)).rejects.toMatchObject({ code });
      await expect(f.port.resolve(f.request)).rejects.toMatchObject({ code });

      expect(f.requests).toHaveLength(sent);
    });

  it('refuses an omitted current-admission dependency before any RPC', async () => {
    const f = await checkoutFixture();
    expect(() => createAgentBotNativeCheckouts(f.upstream, {})).toThrow(TypeError);
    expect(f.requests).toEqual([]);
  });

  it('resolves the same owner after a lost successful allocation reply', async () => {
    const f = await checkoutFixture();
    f.controls.afterExecution = async () => { throw botBoundaryError('BOT_EXECUTION_FAILED', 503); };
    await expect(f.port.create(f.request)).rejects.toMatchObject({ code: 'BOT_EXECUTION_FAILED', status: 503 });
    f.controls.afterExecution = null;

    const resolved = await f.port.resolve(f.request);

    expect(resolved).toMatchObject({ source: f.source });
    expect(await f.port.create(f.request)).toEqual(resolved);
  });

  it.each(['missing', 'duplicate', 'mismatch'])('refuses %s agent project registration on both operations', async (change) => {
    const f = await checkoutFixture();
    await f.port.create(f.request);
    switch (change) {
      case 'missing': f.controls.registered = false; break;
      case 'duplicate': f.deps.listProjects = async () => [f.project, f.project]; break;
      case 'mismatch':
        f.deps.listProjects = async () => [f.project];
        f.deps.readSettings = async () => ({ projects: [{ ...f.project, id: 'other' }] });
        break;
    }

    await expect(f.port.create(f.request)).rejects.toMatchObject({ code: 'agent_project_unregistered', status: 403 });
    await expect(f.port.resolve(f.request)).rejects.toMatchObject({ code: 'agent_project_unregistered', status: 403 });
  });

  it.each(['bot', 'project'])('refuses rebinding the native session to another %s at the agent', async (change) => {
    const f = await checkoutFixture();
    const created = await f.port.create(f.request);
    const other = { ...f.project, id: 'other' };
    const wire = change === 'bot' ? { ...f.wire, owner: { ...f.wire.owner, botId: 'other' } }
      : { ...f.wire, projectId: other.id };
    if (change === 'project') {
      f.deps.readSettings = async () => ({ projects: [other] });
    }

    for (const operation of ['native-checkout-create', 'native-checkout-resolve']) {
      expect(await f.send(operation, wire)).toMatchObject({ status: 409, body: { code: 'BOT_WORKTREE_OWNERSHIP' } });
    }
    f.deps.readSettings = async () => ({ projects: [f.project] });
    expect(await f.port.resolve(f.request)).toEqual(created);
  });

  it('refuses missing or unfinished owned checkouts rather than returning an authoritative empty binding', async () => {
    const f = await checkoutFixture();
    const created = await f.port.create(f.request);
    const recordFile = `${created.directory}.json`;
    const saved = await fs.readFile(recordFile, 'utf8');
    const record = JSON.parse(saved);
    await fs.writeFile(recordFile, JSON.stringify({ ...record, state: 'preparing' }));

    await expect(f.port.create(f.request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });
    await expect(f.port.resolve(f.request)).rejects.toMatchObject({ code: 'BOT_WORKTREE_CREATE_UNSETTLED' });

    await fs.writeFile(recordFile, saved);
    await fs.rename(created.directory, `${created.directory}-retained`);
    await expect(f.port.resolve(f.request)).rejects.toMatchObject({ code: 'BOT_EXECUTION_FAILED' });
  });

  it('requires normal agent authentication', async () => {
    const f = await checkoutFixture();
    const response = await fetch(`${f.server.origin}${BOT_SERVICE_ROUTE}/native-checkout-create`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(f.wire),
    });
    expect(response.status).toBe(401);
    expect(f.requests).toEqual([]);
  });

  it.each([
    { directory: '/untrusted' }, { project: { id: 'selected', path: '/untrusted' } },
    { branch: 'main' }, { key: 'item:worktree' }, { itemId: 'item' }, { tool: 'shell' },
    { projectId: 'p'.repeat(257) },
    { owner: { kind: 'native-session', botId: 'bot', sessionId: 'ses_work', itemId: 'item' } },
    { owner: { kind: 'native-session', botId: 'bot', sessionId: 'not-a-native-id' } },
  ])('refuses extra authority or invalid addresses %j before execution', async (change) => {
    const f = await checkoutFixture();
    for (const operation of ['native-checkout-create', 'native-checkout-resolve']) {
      expect(await f.send(operation, { ...f.wire, ...change })).toMatchObject({ status: 400 });
    }
    expect(f.requests).toEqual([]);
  });

  it.each(['projectId', 'botId', 'sessionId'])('rejects a reply with unrelated %s despite a matching request envelope', async (field) => {
    const f = await checkoutFixture();
    const created = await f.port.create(f.request);
    f.controls.reply = async () => ({ ...created, source: { ...created.source, [field]: field === 'sessionId' ? 'ses_other' : 'other' } });

    await expect(f.port.create(f.request)).rejects.toMatchObject({ code: 'BOT_EXECUTION_UNRELATED_REPLY' });
    await expect(f.port.resolve(f.request)).rejects.toMatchObject({ code: 'BOT_EXECUTION_UNRELATED_REPLY' });
  });

  it('rejects a different registered parent address and an unrelated association envelope', async () => {
    const f = await checkoutFixture();
    const created = await f.port.create(f.request);
    f.controls.reply = async () => ({ ...created, source: { ...created.source, projectDirectory: f.root } });
    await expect(f.port.resolve(f.request)).rejects.toMatchObject({ code: 'BOT_EXECUTION_UNRELATED_REPLY' });
    const port = createAgentBotNativeCheckouts({ request: async () => {
      const { Readable } = await import('node:stream');
      return Object.assign(Readable.from([JSON.stringify({ association: {
        operation: 'native-checkout-resolve', digest: '0'.repeat(64),
      }, result: created })]), { statusCode: 200 });
    } }, f.admission);
    await expect(port.resolve(f.request)).rejects.toMatchObject({ code: 'BOT_EXECUTION_INVALID_RESPONSE' });
    expect(() => checkedBotServiceReply('native-checkout-create', f.wire, null)).toThrow('BOT_EXECUTION_INVALID_RESPONSE');
  });

  it.each(['create', 'resolve'])('sensitivity: %s refusal fails when current admission is removed in a disposable adapter', async (method) => {
    const f = await checkoutFixture();
    await f.port.create(f.request);
    f.bot.projects[f.project.id] = 'read';
    const probe = async (port) => expect(port[method](f.request)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
    await probe(f.port);
    const mutated = await checkoutMutation(f.root, { from: 'await admission.assertCurrent(request);', to: '' });

    await expect(probe(f.build(mutated.createAgentBotNativeCheckouts))).rejects.toThrow('promise resolved');

    await probe(f.port);
  });

  it('sensitivity: parent-address refusal fails without the owner reply check', async () => {
    const f = await checkoutFixture();
    const created = await f.port.create(f.request);
    f.controls.reply = async () => ({ ...created, source: { ...created.source, projectDirectory: f.root } });
    const probe = async (port) => expect(port.resolve(f.request)).rejects.toMatchObject({ code: 'BOT_EXECUTION_UNRELATED_REPLY' });
    await probe(f.port);
    const mutated = await checkoutMutation(f.root, {
      from: 'result.source.projectDirectory !== request.project.path', to: 'false',
    });
    await expect(probe(f.build(mutated.createAgentBotNativeCheckouts))).rejects.toThrow('promise resolved');
    await probe(f.port);
  });

  it('sensitivity: exact registry-ID refusal fails without the agent registration check', async () => {
    const f = await checkoutFixture();
    await f.port.create(f.request);
    f.deps.listProjects = async () => [f.project];
    f.deps.readSettings = async () => ({ projects: [{ ...f.project, id: 'other' }] });
    const probe = async () => expect(f.port.resolve(f.request)).rejects.toMatchObject({ code: 'agent_project_unregistered' });
    await probe();
    const mutated = await checkoutMutation(f.root, { module: '../bots/agent-execution-native-checkout.ts',
      from: 'if (registered.id !== input.projectId)', to: 'if (false)' });
    const handlers = mutated.createBotNativeCheckoutExecutionHandlers(f.deps);
    f.controls.reply = (operation, input) => handlers[operation](input);
    await expect(probe()).rejects.toThrow('promise resolved');
    f.controls.reply = null;
    await probe();
  });

  it('sensitivity: native reply association refusal fails without its semantic check', async () => {
    const f = await checkoutFixture();
    const created = await f.port.create(f.request);
    const reply = { ...created, source: { ...created.source, sessionId: 'ses_other' } };
    const probe = (check) => expect(() => check('native-checkout-resolve', f.wire, reply)).toThrow('BOT_EXECUTION_UNRELATED_REPLY');
    probe(assertBotServiceReply);
    const mutated = await checkoutMutation(f.root, { module: './bot-service-reply-contract.ts',
      from: 'result.source.projectId !== input.projectId || result.source.botId !== input.owner.botId\n        || result.source.sessionId !== input.owner.sessionId',
      to: 'false' });
    expect(() => probe(mutated.assertBotServiceReply)).toThrow('to throw an error');
    probe(assertBotServiceReply);
  });
});
