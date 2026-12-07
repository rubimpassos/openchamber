import { expect, it } from 'vitest';
import { fixture } from './split-owner.test-support.js';
import { describeBotPurpose, KNOWLEDGE_ENTRY_KEYS } from '../session-knowledge/runtime.js';

it('rechecks the exact acknowledged main inside one held owner without purpose writes', async () => {
  const f = await fixture();
  const purpose = f.instructions.get(KNOWLEDGE_ENTRY_KEYS.botPurpose);
  f.bot.name = 'Renamed for the next prompt';
  f.controls.knowledge = false;

  const result = await f.owner.withMainAdmission(f.main.sessionId, async (recheck) => {
    expect(await recheck(f.main.sessionId)).toEqual(f.main);
    expect(await recheck(f.main.sessionId)).toEqual(f.main);
    return 'admitted';
  });

  expect(result).toBe('admitted');
  expect(f.calls.map(({ operation }) => operation)).toEqual(['main-read', 'main-read', 'main-read']);
  expect(f.instructions.get(KNOWLEDGE_ENTRY_KEYS.botPurpose)).toBe(purpose);
  expect(f.created).toHaveLength(1);
});

it('refuses an unknown main without invoking the private callback and preserves the public null result', async () => {
  const f = await fixture();
  const invoked = [];
  await expect(f.owner.withMainAdmission('ses_unknown', async () => invoked.push(true))).rejects.toMatchObject({
    code: 'BOT_MAIN_CAPTURE_MISMATCH',
  });
  expect(await f.owner.admitMainSession('ses_unknown')).toBeNull();
  expect(invoked).toEqual([]);
  expect(f.calls).toEqual([]);
});

it('binds rechecks to the held main and refuses a different ID before another native read', async () => {
  const f = await fixture();
  await f.owner.withMainAdmission(f.main.sessionId, async (recheck) => {
    await expect(recheck('ses_other')).rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
  });
  expect(f.calls.map(({ operation }) => operation)).toEqual(['main-read']);
});

it.each(['returned', 'thrown'])('closes a retained recheck after its callback has %s', async (completion) => {
  const f = await fixture();
  let retained;
  const failure = new Error('Controlled callback failure');
  const pending = f.owner.withMainAdmission(f.main.sessionId, async (recheck) => {
    retained = recheck;
    if (completion === 'thrown') throw failure;
    return null;
  });
  if (completion === 'thrown') await expect(pending).rejects.toBe(failure);
  else expect(await pending).toBeNull();
  const before = f.calls.length;
  await expect(retained(f.main.sessionId)).rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
  expect(f.calls).toHaveLength(before);
});

it.each(['revoked', 'disabled', 'unregistered', 'archived', 'wrong native root', 'changed reply'])(
  'refuses %s main admission before the private callback',
  async (change) => {
    const f = await fixture();
    switch (change) {
      case 'revoked': delete f.bot.projects[f.project.id]; break;
      case 'disabled': f.bot.enabled = false; break;
      case 'unregistered': f.projects.splice(0); break;
      case 'archived': f.sessions.get(f.main.sessionId).time = { archived: 1 }; break;
      case 'wrong native root': f.sessions.get(f.main.sessionId).parentID = 'ses_other'; break;
      case 'changed reply': {
        const reply = f.controls.reply;
        f.controls.reply = async (operation, input) => {
          const result = await reply(operation, input);
          return operation === 'main-read' ? { ...result, session: { ...result.session, createdAt: 999 } } : result;
        };
        break;
      }
      default: throw new Error('Unexpected admission change');
    }
    const invoked = [];
    await expect(f.owner.withMainAdmission(f.main.sessionId, async () => invoked.push(true))).rejects.toBeInstanceOf(Error);
    expect(invoked).toEqual([]);
    expect(f.created).toHaveLength(1);
  },
);

it('revalidates a revoked grant on the bound recheck after the callback waits', async () => {
  const f = await fixture();
  await f.owner.withMainAdmission(f.main.sessionId, async (recheck) => {
    delete f.bot.projects[f.project.id];
    await expect(recheck(f.main.sessionId)).rejects.toMatchObject({ code: 'BOT_PROJECT_ACCESS_REQUIRED' });
  });
});

it('preserves public refresh opt-out and refreshes current purpose on the next public inference admission', async () => {
  const f = await fixture();
  const prior = f.instructions.get(KNOWLEDGE_ENTRY_KEYS.botPurpose);
  f.bot.name = 'Updated guide';
  f.bot.mission = 'Explain current tasks.';
  f.controls.knowledge = false;
  expect(await f.owner.admitMainSession(f.main.sessionId, { refreshPurpose: false })).toEqual(f.main);
  expect(f.instructions.get(KNOWLEDGE_ENTRY_KEYS.botPurpose)).toBe(prior);
  await expect(f.owner.admitMainSession(f.main.sessionId)).rejects.toBeInstanceOf(Error);
  f.controls.knowledge = true;
  expect(await f.owner.admitMainSession(f.main.sessionId)).toEqual(f.main);
  expect(f.instructions.get(KNOWLEDGE_ENTRY_KEYS.botPurpose)).toBe(describeBotPurpose(f.bot));
  expect(f.created).toHaveLength(1);
});

it('tracks the private callback through shutdown and refuses its recheck after Stop', async () => {
  const f = await fixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let retained;
  const pending = f.owner.withMainAdmission(f.main.sessionId, async (recheck) => {
    retained = recheck;
    entered.resolve();
    await release.promise;
    return 'finished';
  });
  const outcome = pending.then((value) => ({ value }), (error) => ({ error }));
  await entered.promise;
  let drained = false;
  const stopping = f.owner.stop().then(() => { drained = true; });
  await new Promise((resolve) => setImmediate(resolve));
  expect(drained).toBe(false);
  await expect(retained(f.main.sessionId)).rejects.toMatchObject({ name: 'AbortError' });
  await expect(f.owner.withMainAdmission(f.main.sessionId, async () => {})).rejects.toMatchObject({ name: 'AbortError' });
  release.resolve();
  await stopping;
  expect(await outcome).toMatchObject({ value: 'finished' });
});

it('refuses an in-flight recheck whose callback released ownership during the native read', async () => {
  const f = await fixture();
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const checking = Promise.withResolvers();
  await f.owner.withMainAdmission(f.main.sessionId, async (recheck) => {
    f.control.beforeRequest = async (operation) => {
      if (operation !== 'main-read') return;
      entered.resolve();
      await release.promise;
    };
    void recheck(f.main.sessionId).then(checking.resolve, checking.reject);
    await entered.promise;
  });
  release.resolve();
  await expect(checking.promise).rejects.toMatchObject({ code: 'BOT_MAIN_CAPTURE_MISMATCH' });
});

it('composes directly with captured split work admission in main then work lock order', async () => {
  const f = await fixture();
  const { outcome } = await f.start();
  await f.owner.recover();
  await f.owner.drain();
  const { value, error } = await outcome;
  expect(error).toBeUndefined();
  await f.results.stop();
  const port = f.work.splitQueueAdmission(f.owner.withMainAdmission);
  const target = await port.withGoalAdmission(value.sessionId, async (scope) => scope.target);
  expect(target).toMatchObject({ sessionId: value.sessionId, capture: {
    botId: f.bot.id, projectId: f.project.id, rootSessionId: value.sessionId,
    spaceId: f.space.id, directory: f.space.directory, providerID: 'catalog',
  } });
});
