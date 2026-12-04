import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { OpenCode } from '@opencode/client';
import { z } from 'zod';
import { createProjectConfigRuntime } from '../projects/project-config.js';
import { spaceWindowUrl } from '../spaces/layout.js';
import { providerIdSchema } from '../spaces/space-records.js';
import type { InsideRequest, InsideResponse } from '../spaces/dispatcher.js';import { createBotsConfig, botDefinitionSchema } from './config.js';
import type { BotDefinition } from './config.js';
import { createBotWorkSessions } from './work-sessions.js';
import { createBotWorkSpacePlacement } from './work-space-placement.js';
import type { BotWorkSpacePlacementOptions } from './work-space-placement.js';
import type { NativeCheckoutRequest } from './production-worktree-contracts.js';
import { createNativeArtifactOriginAuthority } from './native-artifacts-authority.js';
import { nativeArtifactAdmissionReceipt } from './native-artifacts-contract.js';
import type { IsolatedSpacesHost } from './isolated-stages.types.js';

type JourneySpace = Awaited<ReturnType<IsolatedSpacesHost['journey']['listSpaces']>>[number];
type WorkSessionsOptions = Parameters<typeof createBotWorkSessions>[0];

/** Wire records the controlled Space peer stores and the test mutates between reads. */
const controlledSessionSchema = z.object({
  id: z.string(), projectID: z.string(), location: z.object({ directory: z.string() }),
  parentID: z.string().nullish(), metadata: z.record(z.string(), z.json()).optional(),
  cost: z.number(),
  tokens: z.object({ input: z.number(), output: z.number(), reasoning: z.number(),
    cache: z.object({ read: z.number(), write: z.number() }) }).passthrough(),
  time: z.object({ created: z.number(), updated: z.number(), archived: z.number().nullish() }).passthrough(),
}).passthrough();
type ControlledSession = z.output<typeof controlledSessionSchema>;
const controlledMessageSchema = z.object({
  id: z.string(), type: z.string(), agent: z.string(),
  model: z.object({ id: z.string(), providerID: z.string() }),
  time: z.object({ created: z.number() }).passthrough(),
  content: z.array(z.object({ type: z.string() }).passthrough()),
}).passthrough();
type ControlledMessage = z.output<typeof controlledMessageSchema>;
type ControlledReply = { readonly data: ControlledSession | ControlledMessage | readonly [] }
  | { readonly _tag: string; readonly sessionID?: string; readonly message: string };
/** The Bot Space creation request the placement sends, narrowed to the login/custom grants this fixture honors. */
const controlledCreationRequestSchema = z.object({
  name: z.string(), projectDirectory: z.string(),
  grants: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('login'), provider: providerIdSchema }).strict(),
    z.object({ kind: z.literal('custom'), provider: providerIdSchema }).strict(),
  ])),
}).passthrough();

const refusedByFixture = (operation: string): never => {
  throw new Error(`The controlled Space host does not implement ${operation}`);
};

/** Controlled work/placement host. Only the SDK and actual owners run application logic. */
export async function nativeAuthorityFixture() {
  const root = await fs.mkdtemp('/tmp/opencode/native-artifact-authority-');
  const project = { id: 'project', path: path.join(root, 'project') };
  const checkout = path.join(root, 'owned-checkout');
  await fs.mkdir(project.path);
  await fs.mkdir(checkout);
  const projects = [project];
  const dataDir = path.join(root, 'owner-data');
  const config = createBotsConfig({
    dataDir, projectConfigRuntime: createProjectConfigRuntime({ fsPromises: fs, path, projectsDirPath: path.join(root, 'projects') }),
  });
  await config.createDefinition(botDefinitionSchema.parse({
    id: 'calculator', name: 'Calculator', mission: 'Retain ordinary calculator evidence.', isolated: true,
    projects: { project: 'pr' }, artifacts: [{ id: 'result', label: 'Calculator result' }],
    space: { grants: [{ kind: 'login', provider: 'controlled' }] },
  }), 0);
  const readBot = async (botId: string): Promise<BotDefinition> => {
    const found = (await config.readDefinitions(projects.map(({ id }) => id))).definitions.find(({ id }) => id === botId);
    if (!found) throw new Error('The configured Bot is missing');
    return found;
  };
  const sessions = new Map<string, ControlledSession>();
  const messages = new Map<string, ControlledMessage>();
  const spaces: JourneySpace[] = [];
  const sdkReads: string[] = [];
  const peer = (request: InsideRequest): InsideResponse => {
    const pathname = new URL(request.path, 'http://space.invalid').pathname;
    const input = request.body ? z.record(z.string(), z.json()).parse(JSON.parse(request.body.toString())) : {};
    let statusCode = 200;
    let value: ControlledReply | undefined;
    if (pathname === '/api/session' && request.method === 'POST') {
      const session = controlledSessionSchema.parse({ ...input, id: input.id, projectID: 'project', cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }, time: { created: 90, updated: 100 } });
      sessions.set(session.id, session);
      value = { data: session };
    } else {
      const match = /^\/api\/(?:experimental\/)?session\/([^/]+)(.*)$/.exec(pathname);
      const tail = match?.[2] ?? '';
      const sessionSegment = match?.[1];
      const session = sessionSegment ? sessions.get(sessionSegment) : undefined;
      if (!session) {
        statusCode = 404;
        value = { _tag: 'SessionNotFoundError', sessionID: match?.[1] ?? '', message: 'Session unavailable' };
      } else if (tail.startsWith('/instructions/entries/') && request.method === 'PUT') {
        statusCode = 204;
      } else if (request.method === 'GET') {
        sdkReads.push(pathname);
        if (tail === '') value = { data: session };
        else if (tail === '/inbox') value = { data: [] };
        else if (tail.startsWith('/message/')) {
          const message = messages.get(tail.slice('/message/'.length));
          if (message) value = { data: message };
          else { statusCode = 404; value = { _tag: 'MessageNotFoundError', message: 'Message unavailable' }; }
        } else throw new Error(`Unsupported SDK read ${pathname}`);
      } else throw new Error(`Unsupported SDK operation ${pathname}`);
    }
    const response = Object.assign(new http.IncomingMessage(new net.Socket()), {
      statusCode, complete: true, headers: { 'content-type': 'application/json' },
    });
    if (statusCode !== 204) response.push(Buffer.from(JSON.stringify(value)));
    response.push(null);
    return response;
  };
  const spaceId = 'abcdef123456';
  const spaceDirectory = `/spaces/${spaceId}/workspace`;
  const host: IsolatedSpacesHost = {
    journey: {
      createBotSpace: async (input, { onAllocated }) => {
        const request = controlledCreationRequestSchema.parse(input);
        const space: JourneySpace = {
          id: spaceId, name: request.name, taskTitle: null, placeId: 'controlled', kind: 'docker', machine: null,
          projectDirectory: request.projectDirectory, directory: spaceDirectory,
          projectFolder: { path: request.projectDirectory, found: true },
          created: new Date(0).toISOString(), state: 'running', stoppedIdle: false, step: null, failure: null,
          network: null, purpose: 'general', approvalModel: null, history: 'unknown', setup: null,
          grants: request.grants.map((grant) => grant.kind === 'login'
            ? { ...grant, id: 'controlled_login_grant', method: 'browser', url: spaceWindowUrl('controlled_login_grant') }
            : { ...grant, id: 'controlled_custom_grant', url: spaceWindowUrl('controlled_custom_grant') }),
          accessFailures: [], access: 'granted', needsAccess: [], damaged: false, damage: null, missing: [], orphans: [],
        };
        await onAllocated?.({ id: spaceId, directory: spaceDirectory });
        spaces.push(space);
        return space;
      },
      listSpaces: async () => spaces,
      readHostLogins: () => refusedByFixture('readHostLogins'),
      readHostCustomProviders: () => refusedByFixture('readHostCustomProviders'),
      cleanupBotSpace: () => refusedByFixture('cleanupBotSpace'),
      grantAccess: () => refusedByFixture('grantAccess'),
      startSpace: () => refusedByFixture('startSpace'),
      stopSpace: () => refusedByFixture('stopSpace'),
      previewApply: () => refusedByFixture('previewApply'),
      removeSpace: () => refusedByFixture('removeSpace'),
    },
    manager: {
      verify: async () => [],
      listAllSpaces: () => refusedByFixture('listAllSpaces'),
      exec: () => refusedByFixture('exec'),
    },
    dispatcher: { requestInside: async (_spaceId, request) => peer(request) },
  };
  let owned: NativeCheckoutRequest | undefined;
  const placementOptions: BotWorkSpacePlacementOptions = { dataDir, getSpacesHost: () => host, nativeCheckouts: {
    create: async (request) => { owned = request; return { directory: checkout }; },
    resolve: async (request) => JSON.stringify(request) === JSON.stringify(owned) ? { directory: checkout } : null,
  } };
  const placement = createBotWorkSpacePlacement(placementOptions);
  const workOptions: WorkSessionsOptions = {
    dataDir, mainFor: async (id) => id === 'main-calculator' ? { botId: 'calculator', directory: path.join(root, 'main') } : null,
    readBot, resolveProject: async (id) => {
      const found = projects.find((entry) => entry.id === id);
      if (!found) throw new Error('Project is no longer registered');
      return found;
    },
    listProjects: async () => projects, clientFor: () => { throw new Error('Host OpenCode must not be used for this Space'); },
    separated: false, assertStarted() {}, spacePlacement: placement,
    admitArtifactOrigin: async (origin) => {
      const originAuthority = createNativeArtifactOriginAuthority({
        dataDir, sessionId: origin.sessionId, work, placement, readBot,
      });
      return nativeArtifactAdmissionReceipt(await originAuthority.admit(origin));
    },
  };
  const work = createBotWorkSessions(workOptions);
  const create = async (callerSessionId: string, auxiliary = false) => {
    const input = { projectId: 'project', prompt: 'Check calculator evidence.' };
    const admitted = await work.admit({ action: 'session.create', callerSessionId, contextSessionId: callerSessionId,
      input: auxiliary ? { ...input, ownWork: true } : input });
    if (!admitted?.creation?.place || !admitted.creation.allocation?.beforeCreate
      || !admitted.creation.onSessionCreated) throw new Error('Private work creation was not admitted');
    const created = await admitted.creation.place({ directory: project.path,
      selection: { model: { providerID: 'controlled', modelID: 'fixture' }, agent: 'build', variant: null } });
    const sessionId = admitted.creation.allocation.sessionId;
    await admitted.creation.allocation.beforeCreate(created.directory);
    await created.client.session.create({ id: sessionId, location: { directory: created.directory },
      metadata: admitted.creation.metadata, permissions: admitted.creation.permissions });
    await admitted.creation.onSessionCreated({ sessionId, directory: created.directory });
    return sessionId;
  };
  const sessionId = await create('main-calculator');
  const origin = { sessionId, messageId: 'msg_calculator', callId: 'call_calculator' };
  const input = { action: 'render.page', html: ' <p>2 + 3 = 5</p> ', title: 'Calculator result', artifactFor: 'result', awaitAnswer: true };
  const tool = { type: 'tool', id: origin.callId, name: 'openchamber_render', time: { created: 100, ran: 101 },
    state: { status: 'running', input, metadata: {} } };
  messages.set(origin.messageId, { id: origin.messageId, type: 'assistant', agent: 'build',
    model: { id: 'fixture', providerID: 'controlled' }, time: { created: 90 }, content: [tool] });
  const build = () => {
    const restoredPlacement = createBotWorkSpacePlacement(placementOptions);
    const restoredWork = createBotWorkSessions({ ...workOptions, spacePlacement: restoredPlacement });
    return createNativeArtifactOriginAuthority({ dataDir, sessionId, work: restoredWork, placement: restoredPlacement, readBot });
  };
  const authority = build();
  type MutableSpacesHost = { -readonly [Key in keyof IsolatedSpacesHost]: IsolatedSpacesHost[Key] };
  const exposedHost: MutableSpacesHost = host;
  const getClient = async () => {
    const bound = await work.read(sessionId);
    if (!bound?.space) throw new Error('The private work binding is missing');
    const ready = await placement.reuse({ ...bound.space, botId: bound.botId, projectId: bound.projectId });
    if (ready.state !== 'ready') throw new Error('The recorded Space is unavailable');
    return OpenCode.make({ baseUrl: 'http://space.invalid', fetch: ready.fetchImpl,
      headers: { 'x-opencode-directory': encodeURIComponent(bound.directory) } });
  };
  return { root, dataDir, project, projects, config, readBot, work, placement, origin, input, tool, host: exposedHost, peer,
    workOptions, sessions, messages, spaces, sdkReads, authority, build, getClient,
    auxiliary: () => create(sessionId, true),
    close: () => fs.rm(root, { recursive: true, force: true }),
  };
}
