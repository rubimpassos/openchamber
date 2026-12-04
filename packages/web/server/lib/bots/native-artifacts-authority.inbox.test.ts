import { expect, it } from 'vitest';
import { createBotWorkSessions } from './work-sessions.js';
import {
  nativeArtifactAdmissionReceipt, nativeArtifactAdmissionReceiptSchema,
} from './native-artifacts-contract.js';
import { inboxHarness, SPACE_ID } from './native-artifacts-authority.inbox.test-support.js';

const sourceReads = (fixture: Awaited<ReturnType<typeof inboxHarness>>['fixture']) =>
  fixture.sdkReads.filter((entry) => entry.includes('/message/'));

type InboxHarness = Awaited<ReturnType<typeof inboxHarness>>;
const admittedReceipt = async (harness: InboxHarness, callId: string) =>
  nativeArtifactAdmissionReceiptSchema.parse(await harness.callOrigin(callId));
const settledReceipt = async (harness: InboxHarness) =>
  nativeArtifactAdmissionReceipt(await harness.fixture.authority.admit(harness.fixture.origin));

const admissionCall = 'call_calculator';

it('admits one exact origin through the real host pull and settles the exact retained receipt', async () => {
  const harness = await inboxHarness();
  try {
    const receipt = await admittedReceipt(harness, admissionCall);
    expect(receipt.binding).toMatchObject({ kind: 'native-work', sessionId: harness.rootSessionId, botId: 'calculator',
      projectId: 'project', directory: '/spaces/abcdef123456/workspace', spaceId: SPACE_ID,
      source: { kind: 'native-bot-checkout', projectId: 'project', botId: 'calculator' } });
    expect(receipt.metadata).toMatchObject({ source: { sessionId: harness.rootSessionId, messageId: 'msg_calculator', callId: admissionCall },
      requirement: 'result', kind: 'evidence', title: 'Calculator result', interaction: 'awaitAnswer' });
    expect(receipt).toEqual(await settledReceipt(harness));
    expect(harness.fixture.sdkReads).toEqual(expect.arrayContaining([
      `/api/session/${harness.rootSessionId}`, `/api/session/${harness.rootSessionId}/message/msg_calculator`]));
  } finally { await harness.close(); }
});

it('replays the retained receipt to an identical retry without re-reading the source', async () => {
  const harness = await inboxHarness();
  try {
    const first = await admittedReceipt(harness, admissionCall);
    const readsAfterAdmission = sourceReads(harness.fixture).length;
    const second = await admittedReceipt(harness, admissionCall);
    expect(second).toEqual(first);
    expect(sourceReads(harness.fixture)).toHaveLength(readsAfterAdmission);
  } finally { await harness.close(); }
});

it('re-admits idempotently and settles the retained receipt after a lost settlement', async () => {
  const harness = await inboxHarness();
  try {
    harness.state.failNextSettle = true;
    const pending = harness.callOrigin(admissionCall);
    await harness.state.attempt.promise;
    const readsAfterExecution = sourceReads(harness.fixture).length;
    harness.state.attempt = Promise.withResolvers<void>();
    const retry = harness.callOrigin(admissionCall);
    const [first, second] = await Promise.all([
      pending.then((receipt) => nativeArtifactAdmissionReceiptSchema.parse(receipt)),
      retry.then((receipt) => nativeArtifactAdmissionReceiptSchema.parse(receipt)),
    ]);
    expect(second).toEqual(first);
    expect(sourceReads(harness.fixture)).toHaveLength(readsAfterExecution);
    expect(harness.state.settleAttempts).toBe(2);
  } finally { await harness.close(); }
});

it('refuses origin admission with its coded unavailability when the host owner is absent', async () => {
  const harness = await inboxHarness();
  try {
    harness.pullWith(createBotWorkSessions({ ...harness.fixture.workOptions, admitArtifactOrigin: undefined }));
    await expect(harness.callOrigin(admissionCall)).rejects.toMatchObject({ code: 'BOT_NATIVE_ARTIFACT_ORIGIN_UNAVAILABLE' });
  } finally { await harness.close(); }
});

it('refuses a non-work caller before the request reaches the work inbox', async () => {
  const harness = await inboxHarness();
  try {
    const auxiliary = await harness.fixture.auxiliary();
    await expect(harness.callOrigin('call_auxiliary_origin', harness.fixture.origin.messageId, auxiliary))
      .rejects.toMatchObject({ message: 'The Bot work root is required.' });
    expect(harness.state.settleAttempts).toBe(0);
  } finally { await harness.close(); }
});

it('refuses an origin whose exact source is absent and admits the exact one afterwards', async () => {
  const harness = await inboxHarness();
  try {
    await expect(harness.callOrigin('call_missing_source', 'msg_absent')).rejects.toMatchObject({
      code: expect.stringMatching(/^BOT_/) });
    const readsAfterRefusal = harness.fixture.sdkReads.length;
    const receipt = await admittedReceipt(harness, admissionCall);
    expect(receipt.metadata.source).toEqual({ sessionId: harness.rootSessionId, messageId: 'msg_calculator', callId: admissionCall });
    expect(harness.fixture.sdkReads.slice(readsAfterRefusal))
      .toContain(`/api/session/${harness.rootSessionId}/message/msg_calculator`);
  } finally { await harness.close(); }
});
