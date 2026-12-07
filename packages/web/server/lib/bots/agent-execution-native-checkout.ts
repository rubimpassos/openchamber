import { botBoundaryError } from '../agent-server/bot-service-contract.js';
import type { BotNativeCheckout, BotNativeCheckoutRequest, BotNativeCheckpointRequest,
  BotNativeCheckoutInspectionRequest, BotNativeCheckoutAdoptionRequest } from '../agent-server/bot-service-native-checkout-contract.js';
import { registeredTransferProject } from '../agent-server/registered-transfer-project.js';
import { createAgentSpaceTransfer } from '../agent-server/space-transfer.js';
import { checkpointParentRef } from '../spaces/code-out-checkpoint.js';
import { spaceRefPrefix } from '../spaces/code-transfer.js';
import { sameTransferSource, transferCaps } from '../spaces/transfer-bundle.js';
import type { ExecutionDependencies } from './agent-execution.types.js';
import type { NativeCheckpointEvidenceBinding, NativeCheckoutRequest } from './production-worktree-contracts.js';
import { createNativeCheckoutOwner } from './production-worktree-owner.js';
import { botGit } from './production-git.js';
import { readRegressionFiles } from './production-worktree-snapshot.js';

export function createBotNativeCheckoutExecutionHandlers(deps: ExecutionDependencies) {
  const checkouts = createNativeCheckoutOwner(deps.dataDir);
  const requestFor = async (input: BotNativeCheckoutRequest): Promise<NativeCheckoutRequest> => {
    const settings = await deps.readSettings();
    const projects = deps.listProjects ? await deps.listProjects() : settings.projects ?? [];
    const matches = projects.filter((project) => project.id === input.projectId);
    const project = matches[0];
    if (matches.length !== 1 || !project) throw botBoundaryError('agent_project_unregistered', 403);
    const registered = await registeredTransferProject(project.path, async () => settings);
    if (registered.id !== input.projectId) throw botBoundaryError('agent_project_unregistered', 403);
    return { project: { id: input.projectId, path: registered.directory }, owner: input.owner };
  };
  const view = (binding: NativeCheckpointEvidenceBinding): BotNativeCheckout => ({
    directory: binding.directory,
    source: { kind: 'native-bot-checkout', projectDirectory: binding.projectPath, projectId: binding.projectId,
      botId: binding.owner.botId, sessionId: binding.owner.sessionId },
  });
  const associatedRequest = async (input: BotNativeCheckoutInspectionRequest) => {
    const request = await requestFor(input);
    const source = { kind: 'native-bot-checkout' as const, projectDirectory: request.project.path,
      projectId: request.project.id, botId: request.owner.botId, sessionId: request.owner.sessionId };
    if (!sameTransferSource(input.association.source, source)) throw botBoundaryError('BOT_ISOLATED_SOURCE_MISMATCH', 409);
    return { ...request, association: { spaceId: input.association.spaceId, source } };
  };
  return {
    'native-checkout-inspect': async (input: BotNativeCheckoutInspectionRequest) => {
      const request = await associatedRequest(input);
      const binding = await checkouts.resolve(request);
      if (!binding) throw botBoundaryError('BOT_WORKTREE_OWNERSHIP', 409);
      const transfer = createAgentSpaceTransfer({ dataDir: deps.dataDir, caps: transferCaps() });
      const snapshot = await checkouts.inspect(request, {
        readSettings: deps.readSettings,
        assertCurrent: async () => {
          const current = await associatedRequest(input);
          if (JSON.stringify(current) !== JSON.stringify(request)) throw botBoundaryError('BOT_WORK_SCOPE_MISMATCH', 409);
          await transfer.readSnapshot(binding.directory, request.association.spaceId, undefined, request.association.source);
        },
      });
      return { association: request.association, snapshot };
    },
    'native-checkout-adopt-isolated': async (input: BotNativeCheckoutAdoptionRequest) => {
      const capture = await associatedRequest(input);
      const adopted = await checkouts.adoptIsolated({ ...capture, resultSha: input.resultSha }, {
        readSettings: deps.readSettings,
        assertCurrent: async () => {
          const current = await associatedRequest(input);
          if (JSON.stringify(current) !== JSON.stringify(capture)) {
            throw botBoundaryError('BOT_WORK_SCOPE_MISMATCH', 409);
          }
        },
      });
      return { association: capture.association, headSha: adopted.headSha };
    },
    'native-checkout-read-checkpoint': async (input: BotNativeCheckpointRequest) => {
      const { spaceId, startSha, regressionSha, resultSha, parentSha } = input.checkpoint;
      if (regressionSha === startSha || resultSha === startSha
        || parentSha !== (resultSha === regressionSha ? startSha : regressionSha)) {
        throw botBoundaryError('BOT_NATIVE_CHECKPOINT_ORDER', 409);
      }
      const transfer = createAgentSpaceTransfer({ dataDir: deps.dataDir, caps: transferCaps() });
      const request = await requestFor(input);
      const association = { spaceId, source: { kind: 'native-bot-checkout' as const, projectDirectory: request.project.path,
        projectId: request.project.id, botId: request.owner.botId, sessionId: request.owner.sessionId } };
      return checkouts.withCheckpointEvidence({ ...request, association, resultSha }, {
        readSettings: deps.readSettings,
        assertCurrent: async () => {
          if (JSON.stringify(await requestFor(input)) !== JSON.stringify(request)) throw botBoundaryError('BOT_WORK_SCOPE_MISMATCH', 409);
        },
      }, async (binding) => {
        const { source } = view(binding);
        const verify = async () => {
          const metadata = await transfer.readSnapshot(binding.directory, spaceId, undefined, source);
          if (metadata.start !== startSha
            || (await botGit(binding.directory, ['rev-parse', '--verify', `${spaceRefPrefix(spaceId)}result`])).trim() !== resultSha) {
            throw botBoundaryError('BOT_ISOLATED_RESULT_NOT_PROMOTED', 409);
          }
          for (const commit of new Set([regressionSha, resultSha])) {
            const ref = checkpointParentRef({ spaceId, start: startSha, parent: commit });
            if ((await botGit(binding.directory, ['rev-parse', '--verify', `${ref}^{commit}`])).trim() !== commit) {
              throw botBoundaryError('BOT_NATIVE_CHECKPOINT_PROVENANCE', 409);
            }
          }
        };
        await verify();
        const directory = binding.directory;
        if ((await botGit(directory, ['rev-list', '--parents', '-n', '1', resultSha])).trim() !== `${resultSha} ${parentSha}`) {
          throw botBoundaryError('BOT_NATIVE_CHECKPOINT_ORDER', 409);
        }
        const testFiles = await readRegressionFiles(directory, { testSha: regressionSha, fixSha: resultSha, parentSha: startSha });
        if (!testFiles.length) throw botBoundaryError('BOT_NATIVE_CHECKPOINT_REGRESSION_INVALID', 409);
        await verify();
        return { ...input.checkpoint, source, testFiles };
      });
    },
    'native-checkout-create': async (input: BotNativeCheckoutRequest) => view(await checkouts.create(await requestFor(input))),
    'native-checkout-resolve': async (input: BotNativeCheckoutRequest) => {
      const binding = await checkouts.resolve(await requestFor(input));
      return binding ? view(binding) : null;
    },
  };
}
