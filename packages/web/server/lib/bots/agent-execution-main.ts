import { isConflictError, isSessionNotFoundError } from '@opencode/client';
import { z } from 'zod';
import { createBotAdapterState } from './adapter-state.js';
import { createBotMainSessionExecution } from './main-sessions.js';
import { botMainMigrationSchema, botMainRequestSchema, botMainPurposeSchema } from '../agent-server/bot-service-main-contract.js';
import type { BotMainRequest } from '../agent-server/bot-service-main-contract.js';
import type { createBotExecutionOwner } from './agent-execution-owner.js';
import { botBoundaryError } from '../agent-server/bot-service-contract.js';
import { registeredTransferDirectorySchema } from '../agent-server/registered-transfer-project.js';
import type { createBotMainCreateInbox } from './main-create-inbox.js';
import type { BotMainCreateSettlement } from '../agent-server/bot-service-main-inbox-contract.js';
import type { CallOptions } from './agent-execution.types.js';
import type { BotServiceInput } from '../agent-server/bot-service-contract.js';
import type { createBotExecutionServices } from './agent-execution.js';
import type { ControlInput } from '../openchamber-control/contracts.js';
import type { ControlOptions } from '../openchamber-control/service.js';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { createBotMainRelocation } from './agent-main-relocation.js';
import { isString } from '../shared/guards.js';

export function createBotMainCreateCallbacks<Value>(
  getExecution: () => Pick<ReturnType<typeof createBotExecutionServices>, 'handleMainCreate' | 'resolveMainDirectory'> | null,
  ordinary: {
    readonly create: (input: ControlInput | undefined, directory: ControlInput['directory'],
      context: ControlOptions | undefined) => Promise<Value>;
    readonly resolveSessionDirectory: (sessionId: string) => Promise<string | null>;
  },
) {
  return {
    create: (input: ControlInput | undefined, directory: ControlInput['directory'], context: ControlOptions | undefined) => {
      const execution = getExecution();
      const fallback = () => ordinary.create(input, directory, context);
      return execution ? execution.handleMainCreate(input, context ?? {}, fallback) : fallback();
    },
    resolveSessionDirectory: async (sessionId: string) => await getExecution()?.resolveMainDirectory(sessionId)
      ?? ordinary.resolveSessionDirectory(sessionId),
  };
}

export function createBotMainExecutionAccess(owner: ReturnType<typeof createBotExecutionOwner>) {
  const { deps, registeredProject } = owner;
  const local = { dataDir: deps.dataDir, clientFor: deps.clientFor, knowledge: deps.sessionKnowledgeRuntime };
  const legacy = createBotMainSessionExecution(local);
  const execution = deps.chatsDir ? createBotMainSessionExecution({ ...local, chatsDir: deps.chatsDir }) : legacy;
  const receipt = z.object({ request: botMainRequestSchema, projectDirectory: registeredTransferDirectorySchema,
    directory: registeredTransferDirectorySchema.optional(), migration: botMainMigrationSchema.optional(),
    purpose: botMainPurposeSchema.optional() }).strict();
  const records = createBotAdapterState({ dataDir: deps.dataDir, name: 'agent-main-executions',
    schema: z.discriminatedUnion('state', [
      receipt.extend({ state: z.enum(['allocating', 'ready']) }).strict(),
      receipt.extend({ state: z.literal('relocating'), directory: registeredTransferDirectorySchema, migration: botMainMigrationSchema }).strict(),
    ]) });
  const keyFor = (input: BotMainRequest) => ({ sessionId: input.capture.session.sessionId });
  const refuse = (): never => { throw botBoundaryError('BOT_MAIN_CAPTURE_MISMATCH', 409); };
  const lookup = async (sessionId: string) => {
    const record = await records.read({ sessionId });
    if (record && record.request.capture.session.sessionId !== sessionId) return refuse();
    return record;
  };
  const locate = (record: NonNullable<Awaited<ReturnType<typeof lookup>>>) => {
    const capture = execution.locate(record.request.capture);
    return { ...capture, session: { ...capture.session,
      directory: record.directory ?? legacy.locate(record.request.capture).session.directory } };
  };
  const authorize = async (input: BotMainRequest) => {
    const settings = await deps.readSettings();
    const projects = deps.listProjects ? await deps.listProjects() : settings.projects ?? [];
    const matches = projects.filter((project) => project.id === input.projectId);
    const project = matches[0];
    if (matches.length !== 1 || !project) throw botBoundaryError('agent_project_unregistered', 403);
    await registeredProject(project);
    return project;
  };
  const recorded = async (input: BotMainRequest, directory: string) => {
    const record = await records.read(keyFor(input));
    if (!record || JSON.stringify(record.request) !== JSON.stringify(input) || record.projectDirectory !== directory) return refuse();
    return record;
  };
  const prepare = async (capture: ReturnType<typeof locate>, purpose: z.output<typeof botMainPurposeSchema>) => {
    if ((await execution.verify(capture)).archived) throw botBoundaryError('BOT_MAIN_SESSION_ARCHIVED', 409);
    await execution.sync(capture, purpose);
    return capture.session;
  };
  const read = async (input: BotMainRequest, { signal }: CallOptions = {}) => {
    const project = await authorize(input);
    const record = await recorded(input, project.path);
    if (record.state !== 'ready') refuse();
    const capture = locate(record);
    const verified = await execution.verify(capture, signal);
    return { session: capture.session, archived: verified.archived || Boolean(await deps.isSessionArchived?.(capture.session.sessionId)) };
  };
  const sync = async ({ purpose, ...input }: BotServiceInput<'main-sync'>) => {
    const project = await authorize(input);
    return records.own(keyFor(input), async () => {
      const record = await recorded(input, project.path);
      if (record.state !== 'ready') refuse();
      await records.write(keyFor(input), { ...record, purpose });
      const session = await prepare(locate(record), purpose);
      return session;
    });
  };
  const readPurpose = async (sessionId: string, directory: string) => {
    const record = await lookup(sessionId);
    if (!record) return null;
    if (record.state !== 'ready') return refuse();
    const capture = locate(record);
    if (capture.session.directory !== directory) return refuse();
    if ((await read(record.request)).archived) return null;
    return record.purpose ? { ...record.purpose, role: 'main' as const } : null;
  };
  const adopt = async ({ directoryDigest, migration: _migration, purpose, ...input }: BotServiceInput<'main-adopt'>) => {
    const project = await authorize(input);
    return records.own(keyFor(input), async () => {
      const capture = [execution.locate(input.capture), legacy.locate(input.capture)]
        .find((candidate) => digestMutationInput(candidate.session.directory) === directoryDigest);
      if (!capture) throw botBoundaryError('BOT_MAIN_RETAINED_DIRECTORY_UNSUPPORTED', 409);
      const previous = await lookup(input.capture.session.sessionId);
      if (previous && (JSON.stringify(previous.request) !== JSON.stringify(input) || previous.projectDirectory !== project.path
        || locate(previous).session.directory !== capture.session.directory)) refuse();
      if (previous && previous.state !== 'ready') throw botBoundaryError('BOT_MAIN_RETAINED_NOT_READY', 409);
      if (await deps.isSessionArchived?.(capture.session.sessionId)) throw botBoundaryError('BOT_MAIN_SESSION_ARCHIVED', 409);
      try {
        if (previous) await records.write(keyFor(input), { ...previous, purpose });
        const session = await prepare(capture, purpose);
        await records.write(keyFor(input), { ...previous, request: input, projectDirectory: project.path,
          directory: session.directory, state: 'ready', purpose });
        return session;
      }
      catch (error) {
        if (isSessionNotFoundError(error) && error.sessionID === capture.session.sessionId) {
          throw botBoundaryError('BOT_MAIN_RETAINED_SESSION_MISSING', 409);
        }
        throw error;
      }
    });
  };
  return {
    records, keyFor, refuse, authorize, execution, prepare, read, sync, adopt, lookup, locate, readPurpose,
    caller: async (sessionId: string, options?: CallOptions) => {
      const record = await lookup(sessionId);
      if (!record) return refuse();
      const state = record.state;
      switch (state) {
        case 'allocating': case 'relocating': return refuse();
        case 'ready':
          if ((await read(record.request, options)).archived) throw botBoundaryError('BOT_MAIN_SESSION_ARCHIVED', 409);
          return record.request;
        default: return state satisfies never;
      }
    },
  };
}

export function createBotMainExecutionHandlers(owner: ReturnType<typeof createBotExecutionOwner>,
  inbox?: Pick<ReturnType<typeof createBotMainCreateInbox>, 'pending' | 'settle'>) {
  const access = createBotMainExecutionAccess(owner);
  const { records, keyFor, refuse, authorize, execution, prepare, read, sync, adopt, locate } = access;
  const relocate = createBotMainRelocation(owner, access);
  return {
    'main-ensure': async ({ purpose, ...input }: BotServiceInput<'main-ensure'>) => {
      const project = await authorize(input);
      return records.own(keyFor(input), async () => {
        const previous = await records.read(keyFor(input));
        if (previous?.state === 'relocating') return refuse();
        if (previous && (JSON.stringify(previous.request) !== JSON.stringify(input) || previous.projectDirectory !== project.path)) refuse();
        const record = await records.write(keyFor(input), previous ? { ...previous, purpose } : {
          request: input, projectDirectory: project.path, directory: execution.locate(input.capture).session.directory,
          state: 'allocating', purpose });
        const capture = locate(record);
        try { await execution.verify(capture); }
        catch (error) {
          if (previous?.state === 'ready' || !isSessionNotFoundError(error) || error.sessionID !== capture.session.sessionId
            || !Object.hasOwn(error, 'message') || !isString(error.message)) throw error;
          await execution.create(capture);
        }
        const session = await prepare(capture, purpose);
        await records.write(keyFor(input), { ...record, request: input, projectDirectory: project.path,
          directory: capture.session.directory, state: 'ready', purpose });
        return session;
      });
    },
    'main-read': read,
    'main-sync': sync,
    'main-adopt': (input: BotServiceInput<'main-adopt'>) => input.migration ? relocate(input) : adopt(input),
    'main-result-deliver': async ({ message, ...input }: BotServiceInput<'main-result-deliver'>, options?: CallOptions) => {
      const { session, archived } = await read(input, options);
      const resume = message.resume && !archived;
      const { metadata: { title, ...metadata }, ...synthetic } = message;
      try {
        await owner.deps.clientFor(session.directory).session.synthetic({
          ...synthetic, sessionID: session.sessionId, resume,
          metadata: title === undefined ? metadata : { ...metadata, title },
        }, options?.signal === undefined ? undefined : { signal: options.signal });
      } catch (failure) {
        if (!isConflictError(failure)) throw failure;
      }
      return { sessionId: session.sessionId, messageId: message.id };
    },
    'main-create-pending': async (input: BotMainRequest) => {
      if (!inbox) throw botBoundaryError('BOT_MAIN_CREATE_INBOX_UNAVAILABLE', 503);
      return inbox.pending(input);
    },
    'main-create-settle': async ({ settlement, ...main }: BotMainRequest & {
      readonly settlement: BotMainCreateSettlement;
    }) => {
      if (!inbox) throw botBoundaryError('BOT_MAIN_CREATE_INBOX_UNAVAILABLE', 503);
      return inbox.settle(main, settlement);
    },
  };
}
