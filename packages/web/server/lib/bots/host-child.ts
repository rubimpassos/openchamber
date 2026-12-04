import { createBotIsolatedToolInbox, registerBotIsolatedToolRoutes } from './isolated-tools.js';
import type { Application } from '../shared/http-contracts.js';
import { createBotArtifactExecution } from './artifacts-execution.js';
import { createNativeArtifactChildCapture } from './native-artifacts-child.js';
import { registerNativeArtifactSpaceRoutes } from './native-artifacts-space.js';
import { botWorkArtifactOriginToolRequestSchema, botWorkCheckpointToolRequestSchema, botWorkSpaceDelegationRequestSchema, createBotWorkSpaceInbox, registerBotWorkSpaceInboxRoutes } from './work-space-inbox.js';
import { z } from 'zod';
import { isBotWorkMetadata } from '../session-lead/bot-guidance.js';
import { OpenChamberControlError } from '../openchamber-control/error.js';
import type { AdmitBotControl } from '../openchamber-control/bot-control.js';

type ChildOptions = {
  readonly readArtifactPage?: Parameters<typeof createBotArtifactExecution>[0]['readPage'];
  readonly dataDir: string;
  readonly readSession: Parameters<typeof createBotArtifactExecution>[0]['readSession'];
  readonly updateMetadata: Parameters<typeof createBotArtifactExecution>[0]['updateMetadata'];
};

export function createBotChildServer({ dataDir, updateMetadata, readSession, readArtifactPage }: ChildOptions) {
  let artifactOptions: Parameters<typeof createBotArtifactExecution>[0] = { dataDir, privatePlacement: 'space', updateMetadata, readSession };
  if (readArtifactPage) artifactOptions = { ...artifactOptions, readPage: readArtifactPage };
  const artifacts = createBotArtifactExecution(artifactOptions);
  const inbox = createBotIsolatedToolInbox({ dataDir, onPending: async ({ sessionId, requestId }) => {
    await updateMetadata(sessionId, { openchamber: { botToolPending: requestId } });
  } });
  const work = createBotWorkSpaceInbox({ dataDir, onPending: async ({ sessionId, requestId }) => {
    await updateMetadata(sessionId, { openchamber: { botWorkPending: requestId } });
  } });
  const nativeArtifacts = createNativeArtifactChildCapture({ dataDir, readSession, updateMetadata,
    requestOrigin: (origin, signal) => work.request({
      sessionId: origin.sessionId, callId: origin.callId, parameters: { action: 'work.artifact-origin', messageId: origin.messageId },
    }, { signal }),
  });
  const isWork = async (sessionId: string) => isBotWorkMetadata((await readSession(sessionId)).metadata);
  const admitControl: AdmitBotControl = async ({ action, input, callerSessionId, contextSessionId }) => {
    if (action !== 'render.page' || !callerSessionId || !await isWork(callerSessionId)) return null;
    if (callerSessionId !== contextSessionId || input.share !== undefined || input.file !== undefined || input.answerLater === true) {
      throw new OpenChamberControlError('This Bot work can only render a live page in its own chat.', 403);
    }
    return { input, directory: (await readSession(callerSessionId)).location.directory, nativePage: true };
  };
  return {
    artifacts,
    nativeArtifacts,
    isWork,
    admitControl,
    stop: async () => { await nativeArtifacts.stop(); await artifacts.capture.flush(); },
    async handleTool(raw: unknown, options?: Parameters<typeof inbox.request>[1]) {
      const { action } = z.object({ action: z.string() }).parse(raw);
      if (action === 'work.artifact-origin') {
        const request = botWorkArtifactOriginToolRequestSchema.parse(raw);
        if (!await isWork(request.sessionId)) throw new OpenChamberControlError('The Bot work root is required.', 403);
        return work.request({ sessionId: request.sessionId, callId: request.callId,
          parameters: { action, messageId: request.input.messageId } }, options);
      }
      if (action !== 'work.checkpoint') return inbox.request(raw, options);
      const request = botWorkCheckpointToolRequestSchema.parse(raw);
      if (!await isWork(request.sessionId)) throw new OpenChamberControlError('The Bot work root is required.', 403);
      return work.request({ sessionId: request.sessionId, callId: request.callId,
        parameters: { action, phase: request.input.phase } }, options);
    },
    async delegate(raw: unknown, signal?: AbortSignal) {
      const request = botWorkSpaceDelegationRequestSchema.parse(raw);
      if (!await isWork(request.sessionId)) throw new OpenChamberControlError('The Bot work root is required.', 403);
      return work.request(request, { signal });
    },
    registerRoutes: (app: Application) => {
      registerBotIsolatedToolRoutes(app, { inbox, isInsideSpace: () => true });
      registerBotWorkSpaceInboxRoutes(app, { inbox: work, isInsideSpace: () => true });
      artifacts.registerRoutes(app, 'space');
      registerNativeArtifactSpaceRoutes(app, { service: nativeArtifacts, isInsideSpace: () => true });
      app.use('/api/projects/:projectId/bots', (_req, res) => res.status(501).json({ code: 'BOT_HOST_REQUIRED' }));
    },
  };
}
