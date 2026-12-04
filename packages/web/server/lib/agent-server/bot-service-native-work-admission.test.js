import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { followUpFixture } from './bot-service-native-work-admission.test-support.js';
import { createAgentBotNativeWorkAdmission } from './bot-service-native-work-admission.js';
import { checkedBotServiceReply } from './bot-service-codec.js';
import { BOT_SERVICE_ROUTE } from './bot-service-contract.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

it('admits acknowledged owner work after agent restart and restores exactly its creation permissions without dispatch', async () => {
  const f = await followUpFixture();
  const session = f.sessions.get(f.target.sessionId);
  const expected = structuredClone(session.permissions);
  const metadata = structuredClone(session.metadata);
  const created = f.created.length;
  session.permissions = [];
  await f.restart();

  const result = await f.adapter.admit(f.target);

  expect(result).toEqual({ ...f.target, projectId: f.project.id });
  expect(session.permissions).toEqual(expected);
  expect(session.metadata).toEqual(metadata);
  expect(f.created).toHaveLength(created);
  expect(f.state.prompts).toHaveLength(1);
  expect(f.syntheticAttempts).toEqual([]);
});

it.each([
  ['disabled Bot', (f) => { f.bot.enabled = false; }, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['isolated Bot', (f) => { f.bot.isolated = true; }, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['revoked work grant', (f) => { delete f.bot.projects.work; }, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['revoked setup grant', (f) => { delete f.bot.projects.selected; }, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['duplicate work registration', (f) => { f.projects.push(f.project); }, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['duplicate setup registration', (f) => { f.projects.push(f.projects[0]); }, 'BOT_PROJECT_ACCESS_REQUIRED'],
  ['changed work path', (f) => { f.project.path = '/different/project'; }, 'BOT_WORK_SCOPE_MISMATCH'],
  ['Space work', (f) => { f.state.spaces.add(f.target.sessionId); }, 'BOT_WORK_SCOPE_MISMATCH'],
  ['Space main', (f) => { f.state.spaces.add(f.main.sessionId); }, 'BOT_WORK_SCOPE_MISMATCH'],
])('refuses %s under current owner admission before RPC', async (_name, change, code) => {
  const f = await followUpFixture();
  const session = f.sessions.get(f.target.sessionId);
  session.permissions = [];
  change(f);
  const before = f.requests.length;

  await expect(f.adapter.admit(f.target)).rejects.toMatchObject({ code });

  expect(f.requests).toHaveLength(before);
  expect(session.permissions).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it.each([
  ['native replacement', (_f, session) => { session.metadata.openchamber.lead.at += 1; }],
  ['parented root', (_f, session) => { session.parentID = 'ses_otherroot1234'; }],
  ['operator link', (_f, session) => { session.metadata.openchamber.kind = 'operator-child'; }],
  ['wrong native directory', (_f, session) => { session.location.directory = '/different/project'; }],
  ['wrong native Bot', (_f, session) => { session.metadata.openchamber.automation.botId = 'another'; }],
  ['wrong native main', (_f, session) => { session.metadata.openchamber.automation.mainSessionId = 'ses_othermain1234'; }],
  ['wrong native project', (_f, session) => { session.metadata.openchamber.automation.projectId = 'another'; }],
  ['archived work', (_f, session) => { session.time = { archived: 1 }; }],
])('refuses %s at the agent without changing permissions or sending a prompt', async (_name, change) => {
  const f = await followUpFixture();
  const session = f.sessions.get(f.target.sessionId);
  session.permissions = [];
  change(f, session);

  await expect(f.adapter.admit(f.target)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });

  expect(session.permissions).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it('refuses a work project removed from the agent registry', async () => {
  const f = await followUpFixture();
  f.settings.projects = [f.projects[0]];
  const session = f.sessions.get(f.target.sessionId);
  session.permissions = [];

  await expect(f.adapter.admit(f.target)).rejects.toMatchObject({ code: 'agent_project_unregistered' });

  expect(session.permissions).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it('refuses a replaced owner main before the admission RPC', async () => {
  const f = await followUpFixture();
  f.sessions.get(f.main.sessionId).time = { archived: 1 };
  await f.owner.ensure(f.bot.id);
  await f.owner.drain();
  const before = f.requests.length;

  await expect(f.adapter.admit(f.target)).rejects.toMatchObject({ code: 'BOT_WORK_RECEIPT_REQUIRED' });

  expect(f.requests).toHaveLength(before);
  expect(f.state.prompts).toHaveLength(1);
});

it('refuses a changed owner setup registration even when the agent registry is stale', async () => {
  const f = await followUpFixture();
  f.projects[0] = { ...f.projects[0], path: '/different/setup' };
  const session = f.sessions.get(f.target.sessionId);
  session.permissions = [];

  await expect(f.adapter.admit(f.target)).rejects.toMatchObject({ code: 'BOT_WORK_SCOPE_MISMATCH' });

  expect(session.permissions).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it('refuses an archived main on the real agent', async () => {
  const f = await followUpFixture();
  f.sessions.get(f.main.sessionId).time = { archived: 1 };
  const session = f.sessions.get(f.target.sessionId);
  session.permissions = [];

  await expect(f.adapter.admit(f.target)).rejects.toMatchObject({ code: 'BOT_MAIN_SESSION_ARCHIVED' });

  expect(session.permissions).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it.each([
  ['main capture', (wire) => { wire.main.capture.title = 'Replaced'; }],
  ['project', (wire) => { wire.projectId = 'selected'; }],
  ['registration', (wire) => { wire.projectRegistration = '0'.repeat(64); }],
  ['setup registration', (wire) => { wire.setupProjectRegistration = '0'.repeat(64); }],
  ['directory', (wire) => { wire.directory = '/different/project'; }],
])('refuses changed %s against its persisted execution receipt', async (_name, change) => {
  const f = await followUpFixture();
  const wire = structuredClone(f.wire);
  const session = f.sessions.get(f.target.sessionId);
  session.permissions = [];
  change(wire);

  expect(await f.send('native-work-admit', wire)).toMatchObject({
    status: 409, body: { code: 'BOT_WORK_SCOPE_MISMATCH' },
  });

  expect(session.permissions).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it('refuses missing agent receipts even for acknowledged owner work', async () => {
  const f = await followUpFixture();
  const session = f.sessions.get(f.target.sessionId);
  session.permissions = [];
  const key = digestMutationInput({ sessionId: f.target.sessionId });
  await fs.rm(path.join(f.deps.dataDir, 'bots/agent-native-work-executions', `${key}.json`));

  await expect(f.adapter.admit(f.target)).rejects.toMatchObject({ code: 'BOT_WORK_RECEIPT_REQUIRED' });

  expect(session.permissions).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it.each([{ acknowledge: false }, { dropPrompt: true }])('refuses unacknowledged work %j at both private boundaries', async (options) => {
  const f = await followUpFixture(options);
  const session = f.sessions.get(f.target.sessionId);
  session.permissions = [];

  await expect(f.adapter.admit(f.target)).rejects.toMatchObject({ code: 'BOT_WORK_RECEIPT_REQUIRED' });
  expect(await f.send('native-work-admit', f.wire)).toMatchObject({
    status: 409, body: { code: 'BOT_WORK_RECEIPT_REQUIRED' },
  });

  expect(session.permissions).toEqual([]);
  expect(f.state.prompts).toHaveLength(1);
});

it('requires agent authentication and mandatory owner admission', async () => {
  const f = await followUpFixture();
  expect(() => createAgentBotNativeWorkAdmission(f.upstream, {})).toThrow('current owner');

  const response = await fetch(`${f.server.origin}${BOT_SERVICE_ROUTE}/native-work-admit`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(f.wire),
  });

  expect(response.status).toBe(401);
  expect(f.state.prompts).toHaveLength(1);
});

it('rejects unrelated admission replies', async () => {
  const f = await followUpFixture();

  expect(() => checkedBotServiceReply('native-work-admit', f.wire, { ...f.target, projectId: 'other' }))
    .toThrow('BOT_EXECUTION_UNRELATED_REPLY');
});

it.each([{ permissions: [] }, { prompt: 'Another turn' }, { metadata: {} }])(
  'rejects authority or prompt input %j', async (extra) => {
    const f = await followUpFixture();

    expect(await f.send('native-work-admit', { ...f.wire, ...extra })).toMatchObject({ status: 400 });

    expect(f.state.prompts).toHaveLength(1);
  },
);
