import fs from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { auditFixture, readGoalAttempts } from './work-goal-audit-host.test-support.js';
import { mutationModule } from './native-work-correction.test-support.js';
import { buildContinuationPrompt } from '../session-goal/continuation.js';
import { botInputDigest } from './effect-owner.js';

const remaining = '{"all_done":false,"remaining":true,"needs_user":false}';
const copies = [];
afterEach(async () => {
  await Promise.all(copies.splice(0).map((copy) => fs.rm(copy, { recursive: true, force: true })));
});

async function acknowledge(createLifecycle) {
  const f = await auditFixture({ answer: remaining, createLifecycle });
  f.report.content[0].text = 'The calculator sums positive numbers. Verification of zero remains.';
  let beforeSend = [];
  f.state.beforePrompt = async () => { beforeSend = await readGoalAttempts(f.dataDir, f.targetSessionId); };

  f.emit();
  await f.flush();

  const metadata = await f.reopen().readSessionMetadata(f.targetSessionId);
  const target = (await f.owner.read(f.targetSessionId)).target;
  const attemptId = botInputDigest({ target, registration: f.active.registration, turn: 1, tail: f.report.id });
  const id = `msg_${attemptId}`;
  expect(beforeSend.filter(({ attempt }) => attempt.kind === 'continuation')).toMatchObject([{
    state: 'pending', attempt: { attemptId, goal: f.active.registration, kind: 'continuation', reservedTurn: 1,
      providerID: 'granted', modelID: 'flash' },
  }]);
  expect(f.state.prompts).toEqual([{
    id, sessionID: f.targetSessionId, directory: encodeURIComponent(f.directory),
    text: buildContinuationPrompt({ ...metadata.openchamber.goal, objective: f.objective }),
  }]);
  expect(metadata.openchamber.goal).toMatchObject({ status: 'active', turnsUsed: 1, tokensUsed: 12 });
  expect((await readGoalAttempts(f.dataDir, f.targetSessionId)).filter(({ attempt }) => attempt.kind === 'continuation'))
    .toMatchObject([{ state: 'settled', outcome: { kind: 'submitted', receipt: { id } } }]);
  expect(f.state.generations).toHaveLength(1);
  expect(globalThis.fetch).not.toHaveBeenCalled();
  return f;
}

it('reserves remaining work, submits one stable native prompt and retains its exact acknowledgement', async () => {
  await acknowledge();
});

const revoked = ['project', 'model', 'space', 'archived'];
it.each(revoked)('refunds only the unsent reservation when %s access is revoked after the final tail read',
  async (access) => {
    const f = await auditFixture({ answer: remaining });
    const bot = f.state.bot;
    let reads = 0;
    f.state.beforeMessages = async () => {
      if (++reads !== 2) return;
      switch (access) {
        case 'project': f.state.bot = { ...bot, projects: {} }; break;
        case 'model': f.state.modelEnabled = false; break;
        case 'space': f.state.spaceGranted = false; break;
        case 'archived': f.state.archived = true; break;
        default: throw new Error(`Unexpected access ${access}`);
      }
    };

    f.emit();
    await f.flush();

    f.state.bot = bot;
    f.state.modelEnabled = true;
    f.state.spaceGranted = true;
    f.state.archived = false;
    expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal)
      .toMatchObject({ status: 'active', turnsUsed: 0, tokensUsed: 12 });
    expect(f.state.prompts).toEqual([]);
    f.emit();
    await f.flush();
    expect(f.state.prompts).toEqual([]);
    expect(f.state.generations).toHaveLength(1);
  });

async function refuseClaimed(createLifecycle, change = 'grant') {
  const f = await auditFixture({ answer: remaining, createLifecycle });
  let reserved = false;
  let modelReads = 0;
  const rename = fs.rename;
  vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    await rename(from, to);
    if (String(to).includes('/bots/work-goal-lifecycle/')) {
      const record = JSON.parse(await fs.readFile(to, 'utf8'));
      reserved ||= record.runtime?.goal.turnsUsed === 1;
    }
  });
  f.state.beforeModelRead = async () => {
    if (!reserved || ++modelReads !== 2) return;
    switch (change) {
      case 'grant': f.state.modelEnabled = false; break;
      case 'selection': f.state.sessions.get(f.targetSessionId).model = { providerID: 'granted', id: 'other' }; break;
      case 'interruption': f.emit(f.event('session.execution.interrupted')); break;
      case 'preflight-interruption':
      case 'preflight-stop':
      case 'preflight-stale': {
        let checks = 0;
        f.state.beforePlacementCheck = async () => {
          if (++checks !== 2) return;
          if (change === 'preflight-stop') f.host.stop();
          else f.emit(f.event(change === 'preflight-stale' ? 'session.execution.started' : 'session.execution.interrupted'));
        };
        break;
      }
      default: throw new Error(`Unexpected change ${change}`);
    }
  };

  f.emit();
  await f.flush();

  expect(f.state.prompts).toEqual([]);
  expect((await f.reopen().readSessionMetadata(f.targetSessionId)).openchamber.goal)
    .toMatchObject({ turnsUsed: change === 'preflight-stop' ? 1 : 0,
      status: change === 'interruption' || change === 'preflight-interruption' ? 'paused' : 'active' });
  expect((await readGoalAttempts(f.dataDir, f.targetSessionId)).filter(({ attempt }) => attempt.kind === 'continuation'))
    .toMatchObject([{ state: 'settled', outcome: { kind: 'known-unsent' } }]);
}

const finalChanges = ['grant', 'selection', 'interruption', 'preflight-interruption', 'preflight-stop', 'preflight-stale'];
it.each(finalChanges)('refuses a changed %s after the durable claim and refunds known non-dispatch', async (change) => {
  await refuseClaimed(undefined, change);
});

const mutations = [
  { name: 'durable native acknowledgement', from: "await owner.authority.settle(target, { attempt, outcome: { kind: 'submitted', receipt: { id: sent.id } } });", to: '', probe: acknowledge },
  { name: 'claim before SDK send', from: 'const claim = await owner.authority.claim(target, prepared.attempt);', to: "const claim = { kind: 'claimed' } as const;", probe: acknowledge },
  { name: 'fresh model grant', from: 'await owner.assertAttempt(scope, record, attempt);', to: '', probe: refuseClaimed },
  { name: 'captured preflight freshness', from: 'if (!isCurrent()) refuseWorkGoal();', to: '',
    probe: (factory) => refuseClaimed(factory, 'preflight-stale') },
];
it.each(mutations)('the $name probe fails on a disposable defective copy and passes with the owner', async (mutation) => {
  const copy = await fs.mkdtemp('/tmp/opencode/bot-goal-continuation-');
  copies.push(copy);
  const binding = path.join(copy, 'binding');
  const lifecycle = path.join(copy, 'lifecycle');
  await Promise.all([fs.mkdir(binding), fs.mkdir(lifecycle)]);
  await mutationModule(binding, { module: './work-goal-runtime-binding.ts', ...mutation });
  const changed = await mutationModule(lifecycle, {
    module: './work-goal-lifecycle.ts', name: mutation.name,
    from: "'./work-goal-runtime-binding.js'", to: JSON.stringify(pathToFileURL(path.join(binding, 'correction-mutant.mjs')).href),
  });

  await expect(mutation.probe(changed.createBotWorkGoalLifecycle)).rejects.toMatchObject({ name: 'AssertionError' });
  vi.restoreAllMocks();
  await mutation.probe();
});
