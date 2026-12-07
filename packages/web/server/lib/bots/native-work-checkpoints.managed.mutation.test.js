import fs from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanups } from '../agent-server/bot-service-main.test-support.js';
import { checkoutMutation } from '../agent-server/bot-service-native-checkout.test-support.js';
import { executeBotTool } from '../agent-tool/bot-execution.js';
import { createBotWorkCheckpointAdmission } from './work-checkpoint-permissions.js';
import { botWorkPermissions } from './work-session-creation.js';
import { createBotWorkSpacePlacement } from './work-space-placement.js';
import { splitCheckpointHostFixture } from './native-work-checkpoints.split-host.test-support.js';
import { managedCheckpointTools } from './native-work-checkpoints.managed.test-support.js';
import { removeTestHosts } from '../spaces/code-in-bait.js';

afterEach(() => { vi.unstubAllEnvs(); removeTestHosts(); });

async function disposableMutation(mutation) {
  const directory = await fs.mkdtemp('/tmp/opencode/checkpoint-profile-mutation-');
  cleanups.push(() => fs.rm(directory, { recursive: true, force: true }));
  return checkoutMutation(directory, mutation);
}

it('makes missing-support tool visibility fail when availability checks are removed from a disposable admission owner', async () => {
  const f = await splitCheckpointHostFixture();
  const managed = await managedCheckpointTools(f);
  delete f.currentHost.journey.snapshotNativeCheckpoint;
  const options = { ...f.workOptions, checkpoint: f.host.checkpointNativeWork,
    checkpointAvailable: () => Boolean(f.currentHost.journey.snapshotNativeCheckpoint),
    spacePlacement: createBotWorkSpacePlacement({
      dataDir: f.dataDir, getSpacesHost: f.getSpacesHost, nativeCheckouts: f.host.splitMain.nativeCheckouts,
    }) };
  const assertUnavailable = async (factory) => {
    const admitted = await factory({ options, read: f.work.read, isCreating: () => false })(f.binding);
    expect(managed.visible(botWorkPermissions(false, true, admitted ? 'checkpoint' : undefined))).toEqual([]);
  };
  const source = await fs.readFile(new URL('./work-checkpoint-permissions.ts', import.meta.url), 'utf8');
  const mutated = await disposableMutation({ module: '../bots/work-checkpoint-permissions.ts',
    from: source, to: source.replaceAll('options.checkpointAvailable?.()', 'true') });

  await assertUnavailable(createBotWorkCheckpointAdmission);
  await expect(assertUnavailable(mutated.createBotWorkCheckpointAdmission)).rejects.toThrow('openchamber_checkpoint');
  await assertUnavailable(createBotWorkCheckpointAdmission);
});

it('makes extra-field refusal fail when a disposable callback drops model fields before parsing', async () => {
  const f = await splitCheckpointHostFixture();
  const mutated = await disposableMutation({ module: '../agent-tool/bot-execution.ts',
    from: 'input: payload.input,', to: 'input: { phase: payload.input.phase },' });
  const assertRefused = async (execute, callID) => {
    const pending = Promise.withResolvers();
    f.state.onWorkPending = () => pending.resolve();
    const controller = new AbortController();
    const attempt = execute({
      tool: 'openchamber_checkpoint', sessionID: f.root.sessionId, callID,
      input: { phase: 'regression', title: 'Unsupported field' },
    }, { signal: controller.signal }, { executeBotAction: (request, options) => f.child.handleTool(request, options) });
    try {
      const observed = await Promise.race([
        attempt.then((result) => ({ result })), pending.promise.then(() => ({ pending: true })),
      ]);
      expect(observed).toMatchObject({ result: { ok: false } });
    } finally {
      controller.abort();
      await attempt;
    }
  };

  await assertRefused(executeBotTool, 'original');
  await expect(assertRefused(mutated.executeBotTool, 'mutation')).rejects.toThrow();
  await assertRefused(executeBotTool, 'restored');
  expect(f.counters).toMatchObject({ snapshots: 0, ordinary: 0, proofs: 0 });
});
