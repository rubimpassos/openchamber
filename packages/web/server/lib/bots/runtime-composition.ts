import { z } from 'zod';
import { createBotsHost, createBotChildServer } from './host.js';
import { createBotExecutionServices } from './agent-execution.js';
import { createBotSetupAgent } from './setup-agent.js';
import { createBotIdentityStore } from './identities.js';
import { createBotSessionDefaults } from './session-defaults.js';
import { createSplitBotResults } from './split-results.js';
import { botSetupProposalSchema } from './setup-contract.js';
import { createBotMainCreateCallbacks } from './agent-execution-main.js';
import { createOpenChamberSessionService } from '../openchamber-sessions/routes.js';
import { requireLocalRuntime } from '../server-frame/local-runtime.js';
import { isRecord } from '../shared/guards.js';
import { trustMigratedBotCheckout } from '../agent-server/git-trust.js';
import type { createAgentUpstream } from '../agent-server/agent-upstream.js';
import type { createOpenChamberControlService } from '../openchamber-control/service.js';
import type { createAgentToolRuntime } from '../agent-tool/runtime.js';
import type { createFixLoopRuntime } from '../pr-fix-loop/runtime.js';
import type { createOpenCodeClient } from '../openchamber-sessions/opencode-client.js';
import type { createSettingsRuntime } from '../settings/settings-runtime.js';
import type { createManagedSessionKnowledgeRuntime } from '../session-knowledge/managed-runtime.js';
import type { createSpacesHost } from '../spaces/host.js';

type HostDependencies = Parameters<typeof createBotsHost>[0];
type RuntimeDependencies = Pick<HostDependencies,
  'dataDir' | 'projectsDir' | 'listProjects'
  | 'permissionAutoAcceptRuntime' | 'buildOpenCodeUrl' | 'getOpenCodeAuthHeaders'
  | 'getSpaceArchive'
  | 'messageQueueRuntime' | 'notificationCenter' | 'notify' | 'broadcast' | 'getFixLoopRuntime' | 'workQueueHub'
  > & {
  readonly chatsDir: string;
  readonly executionServices: NonNullable<HostDependencies['executionServices']> | null;
  readonly withWatchAdmission: HostDependencies['withWatchAdmission'];
  readonly disposeInstance: NonNullable<HostDependencies['disposeInstance']>;
  readonly insideBotSpace: boolean;
  readonly agentServer: boolean;
  readonly frontDoor: boolean;
  readonly upstream: ReturnType<typeof createAgentUpstream> | null;
  readonly projectConfigRuntime: HostDependencies['projectConfigRuntime'] | null;
  readonly scheduledTasksRuntime: HostDependencies['scheduledTasksRuntime'] | null;
  readonly sessionService: ReturnType<typeof createOpenChamberSessionService> | null;
  readonly sessionServiceDependencies: Parameters<typeof createOpenChamberSessionService>[0] | null;
  readonly readSettings: ReturnType<typeof createSettingsRuntime>['readSettingsFromDiskMigrated'];
  readonly resolveProject: Parameters<typeof createBotSessionDefaults>[0]['resolveProject'] & HostDependencies['resolveProject'];
  readonly clientFor: (directory: string) => ReturnType<typeof createOpenCodeClient>;
  readonly sessionKnowledgeRuntime: ReturnType<typeof createManagedSessionKnowledgeRuntime> | null;
  readonly getSpacesHost: () => Awaited<ReturnType<typeof createSpacesHost>> | null;
  readonly updateMetadata: Parameters<typeof createBotChildServer>[0]['updateMetadata'];
  readonly getControl: () => ReturnType<typeof createOpenChamberControlService> | null;
  readonly runGit: Parameters<typeof trustMigratedBotCheckout>[0]['runGit'];
};

export function createBotRuntimeComposition(deps: RuntimeDependencies) {
  const { dataDir, sessionServiceDependencies, sessionKnowledgeRuntime, clientFor, upstream } = deps;
  const readOnlySessionService = sessionServiceDependencies && sessionKnowledgeRuntime
    ? createOpenChamberSessionService({ ...sessionServiceDependencies,
      sessionKnowledgeRuntime: { sync: (sessionId, directory) => sessionKnowledgeRuntime.sync(sessionId, directory, { includeMemorySaveRule: false }) },
    }) : null;
  const readSessionDefaults = createBotSessionDefaults({ readSettings: deps.readSettings,
    resolveProject: deps.resolveProject, clientFor });
  const readArtifactPage: NonNullable<HostDependencies['readArtifactPage']> = (origin) =>
    requireLocalRuntime(deps.getControl(), 'Page owner').readPageProjection(origin);
  let botsHost: ReturnType<typeof createBotsHost> | null = null;
  let botExecutionServices: ReturnType<typeof createBotExecutionServices> | null = null;
  let botChildServer: ReturnType<typeof createBotChildServer> | null = null;
  if (deps.insideBotSpace) {
    botChildServer = createBotChildServer({ dataDir, updateMetadata: deps.updateMetadata,
      readArtifactPage, readSession: (sessionID) => clientFor('').session.get({ sessionID }) });
  } else if (deps.agentServer) {
    botExecutionServices = createBotExecutionServices({ agentServer: true, dataDir, chatsDir: deps.chatsDir,
      readSettings: deps.readSettings, listProjects: deps.listProjects,
      sessionService: requireLocalRuntime(deps.sessionService, 'Agent session service'),
      readOnlySessionService: requireLocalRuntime(readOnlySessionService, 'Read-only agent sessions'),
      clientFor, permissionAutoAcceptRuntime: requireLocalRuntime(deps.permissionAutoAcceptRuntime, 'Agent permission policy'),
      sessionKnowledgeRuntime: requireLocalRuntime(sessionKnowledgeRuntime, 'Agent knowledge'),
      readSessionDefaults, buildOpenCodeUrl: deps.buildOpenCodeUrl, getOpenCodeAuthHeaders: deps.getOpenCodeAuthHeaders,
      updateMetadata: deps.updateMetadata, readArtifactPage,
      trustMigrationPath: (mapping, options) => trustMigratedBotCheckout({ mapping, ...options, runGit: deps.runGit }),
      isSessionArchived: (sessionId) => requireLocalRuntime(deps.sessionService, 'Session archive').sessionArchive.isArchived(sessionId),
      disposeInstance: deps.disposeInstance,
    });
  } else {
    botsHost = createBotsHost({
      dataDir, projectsDir: deps.projectsDir, chatsDir: deps.chatsDir,
      readSetupProposal: async (id) => botSetupProposalSchema.parse(await (upstream
        ? upstream.json(`/api/openchamber/bot-setup-agent/proposals/${encodeURIComponent(id)}`)
        : requireLocalRuntime(botSetupAgent, 'Bot setup proposals').read(id))),
      projectConfigRuntime: requireLocalRuntime(deps.projectConfigRuntime, 'Bot configuration'),
      scheduledTasksRuntime: requireLocalRuntime(deps.scheduledTasksRuntime, 'Bot schedules'), listProjects: deps.listProjects,
      resolveProject: deps.resolveProject, executionServices: deps.executionServices, withWatchAdmission: deps.withWatchAdmission,
      splitMain: upstream ? {
        upstream,
        isSpaceSession: (sessionId) => Boolean(deps.getSpacesHost()?.index.claimedBy(sessionId)),
        results: (owners) => createSplitBotResults({ ...owners, dataDir }),
      } : undefined,
      sessionService: deps.sessionService, readOnlySessionService, clientFor,
      permissionAutoAcceptRuntime: deps.permissionAutoAcceptRuntime, sessionKnowledgeRuntime,
      readSessionDefaults: deps.frontDoor ? requireLocalRuntime(deps.executionServices, 'Agent bot services').readSessionDefaults : readSessionDefaults,
      buildOpenCodeUrl: deps.buildOpenCodeUrl, getOpenCodeAuthHeaders: deps.getOpenCodeAuthHeaders,
      getSpacesHost: deps.getSpacesHost, getSpaceArchive: deps.getSpaceArchive,
      messageQueueRuntime: deps.messageQueueRuntime, notificationCenter: deps.notificationCenter, notify: deps.notify,
      broadcast: deps.broadcast, getFixLoopRuntime: deps.getFixLoopRuntime, workQueueHub: deps.workQueueHub,
      updateMetadata: deps.updateMetadata, readArtifactPage, disposeInstance: deps.disposeInstance,
    });
  }
  const botSetupAgent: ReturnType<typeof createBotSetupAgent> | null = deps.frontDoor ? null : createBotSetupAgent({
    supported: !deps.insideBotSpace,
    isEnabled: async () => (await deps.readSettings()).agentControlToolEnabled !== false,
    readSession: (sessionID) => clientFor('').session.get({ sessionID }),
    isBotSession: (sessionId) => (botExecutionServices ?? botsHost)?.isBotSession(sessionId) ?? Promise.resolve(false),
    listProjects: deps.listProjects, listIdentities: createBotIdentityStore({ dataDir }).list,
  });
  return { botsHost, botExecutionServices, botChildServer, botSetupAgent };
}

type ToolOwners = {
  readonly getExecution: () => ReturnType<typeof createBotExecutionServices> | null;
  readonly getChild: () => ReturnType<typeof createBotChildServer> | null;
  readonly getHost: () => ReturnType<typeof createBotsHost> | null;
  readonly getSetup: () => ReturnType<typeof createBotSetupAgent> | null;
  readonly getControl: () => ReturnType<typeof createOpenChamberControlService> | null;
};

export function createBotRuntimeDelegation(getControl: ToolOwners['getControl']) {
  const delegate: Parameters<ReturnType<typeof createBotsHost>['pullWorkDelegation']>[2] = async ({ sessionId, parameters, callId }) =>
    z.json().parse(await requireLocalRuntime(getControl(), 'Control service').execute('session.create', parameters, undefined, {
      callerSessionId: sessionId, contextSessionId: sessionId, contextCallId: callId,
    }));
  return delegate;
}

export function createBotRuntimeToolCallbacks(owners: ToolOwners) {
  const mainCreateCallbacks = createBotMainCreateCallbacks(owners.getExecution, {
    create: (input, directory, options) => requireLocalRuntime(owners.getControl(), 'Control service')
      .execute('session.create', input, directory, options),
    resolveSessionDirectory: (sessionID) => requireLocalRuntime(owners.getControl(), 'Control service').resolveSessionDirectory(sessionID),
  });
  const executeAction: NonNullable<Parameters<typeof createAgentToolRuntime>[0]['executeAction']> = async (action, input, directory, options) => {
    const sessionId = options?.callerSessionId;
    const child = owners.getChild();
    if (child && action === 'session.create' && sessionId && options.contextCallId
      && options.contextSessionId === sessionId && await child.isWork(sessionId)) {
      return child.delegate({ sessionId, callId: options.contextCallId, parameters: input }, options.signal);
    }
    if (action === 'session.create') return mainCreateCallbacks.create(input, directory, options);
    return requireLocalRuntime(owners.getControl(), 'Control service').execute(action, input, directory, options);
  };
  return {
    executeAction,
    executeBotAction: (request: Parameters<NonNullable<Parameters<typeof createAgentToolRuntime>[0]['executeBotAction']>>[0],
      requestOptions: Parameters<NonNullable<Parameters<typeof createAgentToolRuntime>[0]['executeBotAction']>>[1]) =>
      requireLocalRuntime(owners.getChild() ?? owners.getExecution() ?? owners.getHost(), 'Bot tools').handleTool(request, requestOptions),
    executeBotSetupAction: (request: Parameters<NonNullable<Parameters<typeof createAgentToolRuntime>[0]['executeBotSetupAction']>>[0]) =>
      requireLocalRuntime(owners.getSetup(), 'Bot setup proposals').execute(request),
    resolveSessionDirectory: mainCreateCallbacks.resolveSessionDirectory,
  };
}

type StartupOwners = {
  readonly isShuttingDown: () => boolean;
  readonly getHost: () => ReturnType<typeof createBotsHost> | null;
  readonly fixLoops: Pick<ReturnType<typeof createFixLoopRuntime>, 'start'>;
  readonly schedules: HostDependencies['scheduledTasksRuntime'] & { readonly start: () => Promise<void> } | null;
};

export function createBotRuntimeStartup(owners: StartupOwners) {
  let fixLoopsAndSchedulesStart: Promise<void> | null = null;
  let ownerBotsStart: Promise<void> | null = null;
  const startFixLoopsAndSchedules = () => {
    fixLoopsAndSchedulesStart ??= (async () => {
      if (owners.isShuttingDown()) return;
      try { await owners.fixLoops.start(); }
      catch { console.warn('[pr-fix-loop] persisted state could not be loaded; loops remain disabled'); }
      if (owners.isShuttingDown()) return;
      try { await requireLocalRuntime(owners.schedules, 'Scheduled tasks').start(); }
      catch (error) { console.warn('[ScheduledTasks] Failed to start runtime:', (isRecord(error) && error.message) || error); }
    })();
    return fixLoopsAndSchedulesStart;
  };
  const startOwnerBots = () => {
    ownerBotsStart ??= (async () => {
      if (owners.isShuttingDown()) return;
      try { await requireLocalRuntime(owners.getHost(), 'Bots coordinator').start(); }
      catch (error) { console.warn('[bots] Owner startup failed:', isRecord(error) ? error.code ?? 'BOT_HOST_START_FAILED' : 'BOT_HOST_START_FAILED'); return; }
      if (!owners.isShuttingDown()) await startFixLoopsAndSchedules();
    })();
    return ownerBotsStart;
  };
  return { startOwnerBots, startFixLoopsAndSchedules };
}
