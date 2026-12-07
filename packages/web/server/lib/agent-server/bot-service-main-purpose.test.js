import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { fixture } from './bot-service-main.test-support.js';
import { KNOWLEDGE_ENTRY_KEYS, describeBotPurpose } from '../session-knowledge/runtime.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';

const purposeOf = (bot) => ({ name: bot.name, mission: bot.mission });
const receiptFile = (f, main) => path.join(f.deps.dataDir, 'bots/agent-main-executions',
  `${digestMutationInput({ sessionId: main.sessionId })}.json`);
const writtenPurpose = (f, main) =>
  f.instructionTargets.get(JSON.stringify([main.sessionId, main.directory, KNOWLEDGE_ENTRY_KEYS.botPurpose]));

it('writes current configured purpose into the acknowledged main and preserves it through ordinary sync and reconstruction', async () => {
  const f = await fixture();
  f.bot.name = 'Catalog helper';
  f.bot.mission = 'Summarize the controlled catalog entries.';
  const capture = structuredClone(f.request);
  const main = await f.main.ensure(f.bot.id);

  expect(writtenPurpose(f, main)).toBe(describeBotPurpose(purposeOf(f.bot)));
  expect(await f.deps.sessionKnowledgeRuntime.sync(main.sessionId, main.directory)).toBe(true);
  expect(writtenPurpose(f, main)).toBe(describeBotPurpose(purposeOf(f.bot)));
  const before = JSON.parse(await fs.readFile(receiptFile(f, main), 'utf8'));
  f.bot.name = 'Catalog guide';
  f.bot.mission = 'Explain the controlled catalog labels.';

  expect(await f.main.sync(f.bot.id)).toEqual(main);
  await f.restart();
  expect(await f.deps.sessionKnowledgeRuntime.sync(main.sessionId, main.directory)).toBe(true);
  expect(writtenPurpose(f, main)).toBe(describeBotPurpose(purposeOf(f.bot)));
  const after = JSON.parse(await fs.readFile(receiptFile(f, main), 'utf8'));
  expect(after.request).toEqual(capture);
  expect(after.request).toEqual(before.request);
  expect(f.created.map(({ id }) => id)).toEqual([main.sessionId]);
});

it.each(['unknown receipt', 'wrong directory', 'changed native identity', 'unregistered project', 'archived'])(
  'never projects configured purpose from %s',
  async (condition) => {
    const f = await fixture();
    const main = await f.main.ensure(f.bot.id);
    let id = main.sessionId;
    let directory = main.directory;
    switch (condition) {
      case 'unknown receipt':
        id = 'ses_fabricated';
        f.sessions.set(id, { ...f.sessions.get(main.sessionId), id });
        break;
      case 'wrong directory': directory = f.project.path; break;
      case 'changed native identity': f.sessions.get(id).metadata.openchamber.automation.botId = 'other'; break;
      case 'unregistered project': f.controls.registered = false; break;
      case 'archived': f.sessions.get(id).time = { archived: 19 }; break;
      default: throw new Error(`Unexpected fixture ${condition}`);
    }

    if (condition === 'changed native identity' || condition === 'unregistered project' || condition === 'wrong directory') {
      await expect(f.execution.readMainPurpose(id, directory)).rejects.toHaveProperty('code');
    } else expect(await f.execution.readMainPurpose(id, directory)).toBeNull();
  },
);

it('refreshes a saved receipt without purpose through the current private sync', async () => {
  const f = await fixture();
  const main = await f.main.ensure(f.bot.id);
  const file = receiptFile(f, main);
  const { purpose: _purpose, ...legacy } = JSON.parse(await fs.readFile(file, 'utf8'));
  await fs.writeFile(file, JSON.stringify(legacy));
  await f.restart();
  f.bot.mission = 'Describe the controlled legacy catalog.';

  expect(await f.main.sync(f.bot.id)).toEqual(main);
  expect(writtenPurpose(f, main)).toBe(describeBotPurpose(purposeOf(f.bot)));
  expect(JSON.parse(await fs.readFile(file, 'utf8')).request).toEqual(legacy.request);
});

it('preserves the acknowledged purpose when its replacement cannot be persisted', async () => {
  const f = await fixture();
  const main = await f.main.ensure(f.bot.id);
  const file = receiptFile(f, main);
  const before = await fs.readFile(file, 'utf8');
  const original = purposeOf(f.bot);
  f.bot.mission = 'Explain a different controlled catalog.';
  const writeFile = fs.writeFile;
  const write = vi.spyOn(fs, 'writeFile').mockImplementation(async (target, bytes, options) => {
    if (typeof target === 'string' && target.startsWith(`${file}.`) && target.endsWith('.tmp')) {
      throw Object.assign(new Error('Controlled receipt write failure'), { code: 'ENOSPC' });
    }
    return writeFile(target, bytes, options);
  });
  try { await expect(f.main.sync(f.bot.id)).rejects.toHaveProperty('code'); }
  finally { write.mockRestore(); }

  expect(await fs.readFile(file, 'utf8')).toBe(before);
  expect(writtenPurpose(f, main)).toBe(describeBotPurpose(original));
});

it.each(['main-ensure', 'main-adopt', 'main-sync'])('bounds the separate current purpose on private %s', async (operation) => {
  const f = await fixture();
  for (const purpose of [
    { name: '', mission: 'Help' },
    { name: 'Bot', mission: 'x'.repeat(20_001) },
    { name: 'Bot', mission: 'Help', permissions: [] },
  ]) expect(await f.send(operation, { ...f.request, purpose })).toMatchObject({ status: 400 });
  expect(f.created).toEqual([]);
});
