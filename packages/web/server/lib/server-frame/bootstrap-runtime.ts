import { z } from 'zod';
import type { Server } from 'node:http';
import { directoryGate } from '../directory-reachability/gate.js';
import { registerNotificationEmitRoutes } from '../notifications/emit-route.js';
import { registerIntegrationControlRoutes } from '../integration-control/routes.js';
import { registerFreePortRoute } from './free-port-route.js';
import { publishDockerHealthTarget } from './docker-health-target.js';
import { registerAgentsOffRoute } from '../client-auth/agents-off-route.js';
import { registerHubExchangeRoute } from '../client-auth/hub-exchange-route.js';
import { registerHttpResponseDiagnostics } from './core-routes.js';
import type {
  AuthAndAccessDependencies,
  CommonRequestDependencies,
  ServerStatusDependencies,
  registerAuthAndAccessRoutes,
  registerCommonRequestMiddleware,
  registerServerStatusRoutes,
} from './core-routes.js';
import type { Application, ExpressFactory } from '../shared/http-contracts.js';
import type { createAgentToolRuntime } from '../agent-tool/runtime.js';
import type { createLimitFailoverRuntime } from '../limit-failover/runtime.js';
import type { registerNotificationRoutes } from '../notifications/routes.js';
import type { OpenChamberRouteDependencies, registerOpenChamberRoutes } from '../self-update/openchamber-routes.js';
import { readUpdateShells, type UpdateShellSource } from '../self-update/shells.js';
import type { SayTtsCapability } from '../tts/capability-runtime.js';
import type { createUiAuth } from '../ui-auth/ui-auth.js';
import { registerAccountLoginRoutes } from '../ui-auth/account-login.js';
import type { AccountLogin } from '../openchamber-account/server.js';

type AgentTool = Pick<ReturnType<typeof createAgentToolRuntime>, 'authorizeRequest' | 'registerRoutes'>;
type Notifications = Parameters<typeof registerNotificationRoutes>[1];
type SessionSnapshots = Pick<Notifications, 'getSessionActivitySnapshot' | 'getSessionStateSnapshot' |
  'getPendingBlockingRequestsSnapshot' | 'getSessionContextSnapshot' | 'isRemoteSession' | 'remoteOriginOf'>;
const publicOriginSchema = z.object({ publicOrigin: z.string() });
type SayTtsDependencies = { sayTTSCapability: Promise<SayTtsCapability> };

interface BootstrapDependencies {
  createUiAuth: typeof createUiAuth;
  registerServerStatusRoutes: typeof registerServerStatusRoutes;
  registerCommonRequestMiddleware: typeof registerCommonRequestMiddleware;
  registerAuthAndAccessRoutes: typeof registerAuthAndAccessRoutes;
  registerTtsRoutes: (app: Application, dependencies: SayTtsDependencies) => void;
  registerNotificationRoutes: typeof registerNotificationRoutes;
  registerOpenChamberRoutes: typeof registerOpenChamberRoutes;
  registerAgentToolRoutes?: (app: Application, dependencies: { express: ExpressFactory; agentToolRuntime: AgentTool }) => void;
  express: ExpressFactory;
}

type BaseRoutesOptions =
  & Required<Omit<ServerStatusDependencies, 'express' | 'uiAuthController' | 'tunnelAuthController'>>
  & Required<Omit<AuthAndAccessDependencies, 'express' | 'uiAuthController' | 'clientRevoker' | 'verifyAccountGrant'>>
  & Pick<AuthAndAccessDependencies, 'clientRevoker' | 'verifyAccountGrant'>
  & Required<Omit<CommonRequestDependencies, 'express' | 'authenticateBearerToken'>>
  & Required<Omit<Notifications, 'uiAuthController' | keyof SessionSnapshots>>
  & Required<Omit<OpenChamberRouteDependencies, 'desktopUpdater' | 'readUpdateShells' | 'server' | 'hostInstall'>>
  & Pick<OpenChamberRouteDependencies, 'hostInstall'>
  & { updateShellSource: UpdateShellSource }
  & { desktopUpdater: OpenChamberRouteDependencies['desktopUpdater'] }
  & SayTtsDependencies
  & {
    uiPassword: string | null;
    uiPasswordHash?: string | null | undefined;
    server: OpenChamberRouteDependencies['server'] & NonNullable<Parameters<typeof registerIntegrationControlRoutes>[1]['server']>;
    frontDoor?: boolean;
    afterApiAuth?: (auth: ReturnType<typeof createUiAuth>) => void;
    openChamberControlService: Parameters<typeof registerIntegrationControlRoutes>[1]['controlService'] | null;
    sanitizeProjects: Parameters<typeof registerIntegrationControlRoutes>[1]['sanitizeProjects'];
    validateDirectoryPath: Parameters<typeof registerIntegrationControlRoutes>[1]['validateDirectoryPath'];
    accountLogin?: AccountLogin | null;
    sessionRuntime: Required<SessionSnapshots>;
    agentToolRuntime: AgentTool | null;
    limitFailoverRuntime: Pick<ReturnType<typeof createLimitFailoverRuntime>, 'registerRoutes'> | null;
    registerExternalBridgeRoutes?: (app: Application) => void;
    pluginNotificationEmitter: Parameters<typeof registerNotificationEmitRoutes>[1]['emitter'];
  };

export const configureHttpServer = (server: Server, dockerHealthTarget: string | undefined) => {
  const containerInstanceId = publishDockerHealthTarget(server, dockerHealthTarget);
  server.keepAliveTimeout = 125_000;
  server.headersTimeout = 126_000;
  return containerInstanceId;
};

export const createBootstrapRuntime = (dependencies: BootstrapDependencies) => {
  const {
    createUiAuth,
    registerServerStatusRoutes,
    registerCommonRequestMiddleware,
    registerAuthAndAccessRoutes,
    registerTtsRoutes,
    registerNotificationRoutes,
    registerOpenChamberRoutes,
    registerAgentToolRoutes = () => {},
    express,
  } = dependencies;

  const setupBaseRoutes = (app: Application, options: BaseRoutesOptions) => {
    const {
      process,
      openchamberVersion,
      runtimeName,
      serverStartedAt,
      containerInstanceId,
      gracefulShutdown,
      isHubCaller,
      getHealthSnapshot,
      readOpenCodeLoad,
      readConversationRewindSupport,
      getServerPort,
      getTunnelUrl,
      verboseRequestLogs,
      uiPassword,
      uiPasswordHash,
      accountLogin = null,
      tunnelAuthController,
      remoteClientAuthRuntime,
      clientPairingRuntime,
      getRelayPairingCandidate,
      reconcileRelay,
      removeClientPushDevices,
      clientRevoker,
      verifyAccountGrant,
      getPairingTransports,
      getDirectCandidateUrls,
      getServerId,
      getServerLabel,
      refusesClientKind,
      readSettingsFromDiskMigrated,
      normalizeTunnelSessionTtlMs,
      sayTTSCapability,
      ensurePushInitialized,
      ensureGlobalWatcherStarted,
      getOrCreateVapidKeys,
      getUiSessionTokenFromRequest,
      updateSettingsFromDisk,
      addOrUpdatePushSubscription,
      removePushSubscription,
      addOrUpdateApnsToken,
      removeApnsToken,
      updateUiVisibility,
      clearPendingPushBadge,
      clearSessionPushNotifications,
      isUiVisible,
      getUiNotificationClients,
      writeSseEvent,
      sessionRuntime,
      isSessionStatusComplete,
      setPushInitialized,
      fs,
      os,
      path,
      server,
      cliEntry,
      openchamberDataDir,
      modelsDevApiUrl,
      modelsMetadataCacheTtl,
      fetchFreeZenModels,
      getCachedZenModels,
      isLocalOnlyPushRequest,
      agentToolRuntime,
      limitFailoverRuntime,
      registerExternalBridgeRoutes,
      pluginNotificationEmitter,
      desktopUpdater,
      getOpenCodeCompatibility,
      skipBodyParsing,
      openChamberControlService,
      sanitizeProjects,
      validateDirectoryPath,
    } = options;

    registerHttpResponseDiagnostics(app);

    const uiAuthOptions: Parameters<typeof createUiAuth>[0] = {
      password: uiPassword,
      readSettingsFromDiskMigrated,
      clientAuthController: remoteClientAuthRuntime,
      accountLogin,
    };
    if (clientRevoker) uiAuthOptions.clientRevoker = clientRevoker;
    if (uiPasswordHash != null) uiAuthOptions.passwordHash = uiPasswordHash;
    const uiAuthController = createUiAuth(uiAuthOptions);
    if (uiAuthController.enabled) {
      console.log('UI password protection enabled for browser sessions');
    }

    if (!options.frontDoor) {
      if (!openChamberControlService) throw new Error('Integration control requires the project control service');
      registerIntegrationControlRoutes(app, {
        controlService: openChamberControlService,
        readSettingsFromDiskMigrated,
        sanitizeProjects,
        validateDirectoryPath,
        server,
      });
    }

    registerCommonRequestMiddleware(app, {
      express, verboseRequestLogs, skipBodyParsing,
      authenticateBearerToken: remoteClientAuthRuntime.authenticateBearerToken,
    });

    registerServerStatusRoutes(app, {
      process,
      openchamberVersion,
      runtimeName,
      serverStartedAt,
      containerInstanceId,
      gracefulShutdown,
      getHealthSnapshot,
      getServerId,
      getServerPort,
      getTunnelUrl,
      tunnelAuthController,
      uiAuthController,
      readOpenCodeLoad,
      readConversationRewindSupport,
    });

    if (!options.frontDoor && agentToolRuntime) registerAgentToolRoutes(app, { express, agentToolRuntime });
    limitFailoverRuntime?.registerRoutes(app, express);

    const notificationEmitRoutes = registerNotificationEmitRoutes(app, {
      express,
      isAgentToolRequestAuthorized: (req) => agentToolRuntime?.authorizeRequest?.(req) === true,
      emitter: pluginNotificationEmitter,
    });
    notificationEmitRoutes.registerPluginRoute();

    const authAndAccessOptions: AuthAndAccessDependencies = {
      express,
      tunnelAuthController,
      uiAuthController,
      remoteClientAuthRuntime,
      clientPairingRuntime,
      getRelayPairingCandidate,
      reconcileRelay,
      removeClientPushDevices,
      getPairingTransports,
      getDirectCandidateUrls,
      getServerId,
      getServerLabel,
      refusesClientKind,
      readSettingsFromDiskMigrated,
      normalizeTunnelSessionTtlMs,
    };
    if (clientRevoker) authAndAccessOptions.clientRevoker = clientRevoker;
    if (verifyAccountGrant) authAndAccessOptions.verifyAccountGrant = verifyAccountGrant;
    const { requireApiAuth, runWithClientManagementAuth } = registerAuthAndAccessRoutes(app, authAndAccessOptions);
    if (accountLogin) {
      registerAccountLoginRoutes(app, {
        accountLogin,
        classifyRequestScope: (req) => tunnelAuthController.classifyRequestScope(req),
        advertisedOrigins: async (req) => [
          publicOriginSchema.safeParse(await readSettingsFromDiskMigrated()).data?.publicOrigin,
          getTunnelUrl(),
          ...getDirectCandidateUrls(req),
          `http://localhost:${getServerPort()}`,
          `http://127.0.0.1:${getServerPort()}`,
        ],
        uiSessionsEnabled: () => uiAuthController.enabled,
        issueUiSession: (req, res, account) => uiAuthController.issueAccountSession(req, res, account),
        authorizeTunnelAccounts: (isAuthorized) => tunnelAuthController.setAccountAuthorizer(isAuthorized),
        issueTunnelSession: async (req, res, account, isAuthorized) => tunnelAuthController.issueAuthorizedSession({
          req,
          res,
          isAuthorized,
          account,
          sessionTtlMs: normalizeTunnelSessionTtlMs((await readSettingsFromDiskMigrated())?.tunnelSessionTtlMs),
        }),
      });
    }
    registerAgentsOffRoute(app, { express, runWithClientManagementAuth, remoteClientAuthRuntime });
    registerHubExchangeRoute(app, { express, uiAuthController, remoteClientAuthRuntime, refusesClientKind });
    if (!options.frontDoor) app.use('/api', directoryGate);
    options.afterApiAuth?.(uiAuthController);

    notificationEmitRoutes.registerApiRoute(requireApiAuth);

    registerFreePortRoute({ app, requireAuth: requireApiAuth });

    registerTtsRoutes(app, { sayTTSCapability });

    registerNotificationRoutes(app, {
      uiAuthController,
      ensurePushInitialized,
      ensureGlobalWatcherStarted,
      getOrCreateVapidKeys,
      getUiSessionTokenFromRequest,
      updateSettingsFromDisk,
      addOrUpdatePushSubscription,
      removePushSubscription,
      addOrUpdateApnsToken,
      removeApnsToken,
      updateUiVisibility,
      clearPendingPushBadge,
      clearSessionPushNotifications,
      isUiVisible,
      getUiNotificationClients,
      writeSseEvent,
      getSessionActivitySnapshot: sessionRuntime.getSessionActivitySnapshot,
      getSessionStateSnapshot: sessionRuntime.getSessionStateSnapshot,
      getPendingBlockingRequestsSnapshot: sessionRuntime.getPendingBlockingRequestsSnapshot,
      getSessionContextSnapshot: sessionRuntime.getSessionContextSnapshot,
      isRemoteSession: sessionRuntime.isRemoteSession,
      remoteOriginOf: sessionRuntime.remoteOriginOf,
      isSessionStatusComplete,
      setPushInitialized,
      isLocalOnlyPushRequest,
    });

    registerOpenChamberRoutes(app, {
      readUpdateShells: () => readUpdateShells(options.updateShellSource),
      fs,
      os,
      path,
      process,
      server,
      cliEntry,
      openchamberVersion,
      openchamberDataDir,
      modelsDevApiUrl,
      modelsMetadataCacheTtl,
      readSettingsFromDiskMigrated,
      fetchFreeZenModels,
      getCachedZenModels,
      desktopUpdater,
      getOpenCodeCompatibility,
      gracefulShutdown,
      isHubCaller,
    });

    registerExternalBridgeRoutes?.(app);

    return {
      uiAuthController,
    };
  };

  return {
    setupBaseRoutes,
  };
};
