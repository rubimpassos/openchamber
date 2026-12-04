import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, expect, it } from 'vitest';
import { createBotWorkSpacePlacement } from './work-space-placement.js';

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

async function setup() {
  const dataDir = await fs.mkdtemp('/tmp/opencode/bot-work-placement-');
  roots.push(dataDir);
  const request = {
    rootSessionId: 'ses_work', botId: 'bot', projectId: 'project', hostDirectory: '/host/project',
    name: 'Bot work', source: { kind: 'project', directory: '/host/project' },
    selection: { providerID: 'chosen' },
    space: { grants: [{ kind: 'login', provider: 'chosen' }, { kind: 'custom', provider: 'other' }] },
  };
  const space = {
    id: 'abcdef123456', directory: '/spaces/abcdef123456/project', projectDirectory: '/host/project',
    state: 'running', purpose: 'general', access: 'granted', accessFailures: [],
    damaged: false, damage: null, failure: null, grants: [{ kind: 'login', provider: 'chosen' }],
  };
  const state = {
    available: true, allocations: 0, selected: null, transfer: null, violations: [], spaces: [space],
    afterAllocated: async () => {}, received: [],
  };
  const host = {
    journey: {
      createBotSpace: async (value, transfer) => {
        state.allocations++;
        state.selected = value;
        state.transfer = transfer;
        await transfer.onAllocated({ id: space.id, directory: space.directory });
        await state.afterAllocated();
        return space;
      },
      listSpaces: async () => state.spaces,
    },
    manager: { verify: async () => state.violations },
    dispatcher: { requestInside: async (spaceId, value) => {
      state.received.push({ spaceId, ...value });
      const response = Readable.from([Buffer.from(JSON.stringify({ spaceId, path: value.path }))]);
      response.statusCode = 200;
      response.complete = true;
      return response;
    } },
  };
  const build = () => createBotWorkSpacePlacement({ dataDir, getSpacesHost: () => state.available ? host : null });
  return { dataDir, request, space, state, build };
}

it('captures placement before provisioning and reuses the same root after restart', async () => {
  const f = await setup();
  let allocated;
  f.state.afterAllocated = async () => { allocated = await f.build().reuse(f.request); };

  const first = await f.build().ensure(f.request);
  const reused = await f.build().ensure(f.request);

  expect(allocated).toMatchObject({ state: 'pending', binding: {
    rootSessionId: 'ses_work', botId: 'bot', projectId: 'project', hostDirectory: '/host/project',
    capture: { spaceId: f.space.id, directory: f.space.directory },
  } });
  expect(first.state).toBe('ready');
  expect(reused).toMatchObject({ state: 'ready', binding: first.binding });
  expect(f.state.allocations).toBe(1);
  expect(f.state.selected).toMatchObject({
    projectDirectory: '/host/project', start: 'clean', setupCommands: [],
    network: { mode: 'allowlist', domains: [] }, grants: [{ kind: 'login', provider: 'chosen' }],
  });
  expect(f.state.transfer.source).toEqual({ kind: 'project', directory: '/host/project' });
});

it('keeps captured placement when the Bot Space configuration changes', async () => {
  const f = await setup();
  const first = await f.build().ensure(f.request);

  const reused = await f.build().ensure({ ...f.request, space: { placeId: 'another-place', grants: [] } });

  expect(reused).toMatchObject({ state: 'ready', binding: first.binding });
  expect(f.state.allocations).toBe(1);
});

it('routes reuse through the captured Space and rechecks access before using an earlier fetch', async () => {
  const f = await setup();
  await f.build().ensure(f.request);
  const reused = await f.build().reuse(f.request);
  expect(reused.state).toBe('ready');
  if (reused.state !== 'ready') throw new Error('Expected ready placement');

  const response = await reused.fetchImpl('http://space.invalid/api/session?limit=1', {
    headers: { authorization: 'fixture', cookie: 'fixture', 'x-opencode-directory': encodeURIComponent(f.space.directory) },
  });
  expect(await response.json()).toEqual({ spaceId: f.space.id, path: '/api/session?limit=1' });
  expect(f.state.received[0].headers).toEqual({ 'x-opencode-directory': encodeURIComponent(f.space.directory) });
  f.space.access = 'needs_access';
  await expect(reused.fetchImpl('http://space.invalid/api/session')).rejects.toMatchObject({ code: 'BOT_WORK_SPACE_UNAVAILABLE' });
  expect(f.state.received).toHaveLength(1);
});

it.each([
  ['botId', 'other-bot'], ['projectId', 'other-project'], ['hostDirectory', '/other/project'],
])('refuses a captured root claimed with a different %s', async (field, value) => {
  const f = await setup();
  await f.build().ensure(f.request);

  await expect(f.build().reuse({ ...f.request, [field]: value })).rejects.toMatchObject({ code: 'BOT_WORK_SPACE_SCOPE_MISMATCH' });
  await expect(f.build().ensure({ ...f.request, [field]: value })).rejects.toMatchObject({ code: 'BOT_WORK_SPACE_SCOPE_MISMATCH' });
  expect(f.state.allocations).toBe(1);
});

it.each([
  { selection: { providerID: 'other' } },
  { source: { kind: 'project', directory: '/other/project' } },
])('refuses changing an existing capture through ensure %j', async (patch) => {
  const f = await setup();
  await f.build().ensure(f.request);

  await expect(f.build().ensure({ ...f.request, ...patch })).rejects.toMatchObject({ code: 'BOT_WORK_SPACE_SCOPE_MISMATCH' });
  expect((await f.build().reuse(f.request)).state).toBe('ready');
  expect(f.state.allocations).toBe(1);
});

it.each([
  { projectDirectory: '/other/project' }, { directory: '/spaces/abcdef123456/other' },
  { purpose: 'pr-fix-loop-approval' }, { state: 'exited' }, { access: 'unknown' },
  { damaged: true }, { accessFailures: [{ code: 'failed' }] }, { grants: [] },
])('withholds reuse for unavailable or changed Space state %j', async (patch) => {
  const f = await setup();
  await f.build().ensure(f.request);
  Object.assign(f.space, patch);

  const result = await f.build().reuse(f.request);

  expect(result.state).toBe('unavailable');
  expect(result).not.toHaveProperty('fetchImpl');
  expect(f.state.allocations).toBe(1);
});

it('withholds an unverified allocation and never replaces it after restart', async () => {
  const f = await setup();
  f.state.violations = [{ check: 'gatekeeper_missing', message: 'Missing gatekeeper' }];

  const result = await f.build().ensure(f.request);
  f.state.violations = [];
  const reused = await f.build().ensure(f.request);

  expect(result).toMatchObject({ state: 'unavailable', code: 'BOT_WORK_SPACE_UNVERIFIED' });
  expect(reused).toMatchObject({ state: 'unavailable', binding: { capture: { spaceId: f.space.id } } });
  expect(f.state.allocations).toBe(1);
});

it('keeps a partial allocation unavailable without allocating a replacement', async () => {
  const f = await setup();
  f.state.afterAllocated = async () => { throw new Error('Controlled allocation failure'); };

  await expect(f.build().ensure(f.request)).rejects.toThrow('Controlled allocation failure');
  const reused = await f.build().ensure(f.request);

  expect(reused).toMatchObject({ state: 'unavailable', binding: { capture: {
    spaceId: f.space.id, directory: f.space.directory,
  } } });
  expect(f.state.allocations).toBe(1);
});

it('preserves a pending capture across interrupted-owner recovery', async () => {
  const f = await setup();
  const crashDir = await fs.mkdtemp('/tmp/opencode/bot-work-placement-crash-');
  roots.push(crashDir);
  f.state.afterAllocated = async () => {
    await fs.cp(path.join(f.dataDir, 'bots'), path.join(crashDir, 'bots'), {
      recursive: true, filter: (file) => !file.endsWith('.lock'),
    });
  };
  await f.build().ensure(f.request);
  const restarted = createBotWorkSpacePlacement({ dataDir: crashDir, getSpacesHost: () => {
    throw new Error('Pending allocation must not probe a runtime');
  } });

  const result = await restarted.ensure(f.request);

  expect(result).toMatchObject({ state: 'pending', binding: { capture: { spaceId: f.space.id } } });
  expect(result).not.toHaveProperty('fetchImpl');
  expect(f.state.allocations).toBe(1);
});

it('refuses missing explicit provider access before any allocation', async () => {
  const f = await setup();

  await expect(f.build().ensure({ ...f.request, selection: { providerID: 'unconfigured' } }))
    .rejects.toMatchObject({ code: 'BOT_ISOLATED_MODEL_GRANT_REQUIRED' });
  expect(await f.build().reuse(f.request)).toMatchObject({ state: 'unavailable', binding: null });
  expect(f.state.allocations).toBe(0);
});

it('refuses an owner source for another project before allocation', async () => {
  const f = await setup();

  await expect(f.build().ensure({ ...f.request, source: { kind: 'project', directory: '/other/project' } }))
    .rejects.toMatchObject({ code: 'BOT_WORK_SPACE_SCOPE_MISMATCH' });
  expect(f.state.allocations).toBe(0);
});

it('keeps missing and disabled placement unavailable without a host fallback', async () => {
  const f = await setup();
  expect(await f.build().reuse(f.request)).toMatchObject({ state: 'unavailable', code: 'BOT_WORK_SPACE_BINDING_REQUIRED' });
  f.state.available = false;

  expect(await f.build().ensure(f.request)).toMatchObject({ state: 'unavailable', code: 'BOT_ISOLATION_UNAVAILABLE' });
  expect(f.state.allocations).toBe(0);
});

it('withholds a new correction root without a native owner instead of copying the project', async () => {
  const f = await setup();

  expect(await f.build().ensure({ ...f.request, access: 'pr' })).toMatchObject({
    state: 'unavailable', code: 'BOT_NATIVE_CHECKOUT_UNAVAILABLE', binding: null,
  });
  expect(f.state.allocations).toBe(0);
});
