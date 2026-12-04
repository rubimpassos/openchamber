import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { nativeArtifactRenderSchema, captureNativeArtifact } from './native-artifacts-contract.js';
import type { NativeArtifactOrigin, NativeArtifactRender } from './native-artifacts-contract.js';
import { createNativeArtifacts } from './native-artifacts.js';
import type { NativeArtifactAdmission, NativeArtifactCurrent } from './native-artifacts.js';

export const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
type ArtifactState = { current: NativeArtifactCurrent };

export async function nativeArtifactFixture() {
  const root = await fs.mkdtemp('/tmp/opencode/native-artifacts-');
  const render = nativeArtifactRenderSchema.parse({
    binding: {
      kind: 'native-work', projectId: 'project', botId: 'bot', sessionId: 'ses_native',
      directory: '/spaces/abcdef123456/project', spaceId: 'abcdef123456', producingScope: 'a'.repeat(64),
      source: { kind: 'native-bot-checkout', projectDirectory: '/registered/project',
        projectId: 'project', botId: 'bot', sessionId: 'ses_native' },
    },
    origin: { sessionId: 'ses_native', messageId: 'msg_render', callId: 'call_render' },
    body: { format: 'html', content: '<p>Calculator result: 42</p>' },
    kind: 'evidence', requirement: 'result', title: 'Calculator result', interaction: 'none', createdAt: 100,
  });
  const state: ArtifactState = {
    current: { binding: render.binding, bot: { id: 'bot', enabled: true, projects: { project: 'pr' },
      artifacts: [{ id: 'result', label: 'Calculator result' }] } },
  };
  const sourceDirectory = path.join(root, 'native-messages');
  const fileFor = (origin: NativeArtifactOrigin) =>
    path.join(sourceDirectory, `${hash(JSON.stringify([origin.sessionId, origin.messageId, origin.callId]))}.json`);
  const record = async (value: NativeArtifactRender) => {
    await fs.mkdir(sourceDirectory, { recursive: true });
    await fs.writeFile(fileFor(value.origin), JSON.stringify(value));
  };
  await record(render);
  const admission: NativeArtifactAdmission = {
    withCurrent: async (_sessionId, operation) => operation(state.current),
    readVerifiedRender: async (origin) => nativeArtifactRenderSchema.parse(JSON.parse(await fs.readFile(fileFor(origin), 'utf8'))),
  };
  const owner = createNativeArtifacts({ dataDir: root, admission });
  return { root, render, state, admission, record, owner, sourceDirectory, captured: captureNativeArtifact(render) };
}
