import { OpenChamberControlError, controlErrorFields } from '../openchamber-control/error.js';
import { createSession } from './create-session.js';
import type { createPromptDispatch, DispatchResult, Selection } from './prompt-dispatch.js';

type DispatchInput = Omit<Parameters<ReturnType<typeof createPromptDispatch>>[0], 'baseUrl' | 'authHeaders'>;
type InitialPrompt = Pick<DispatchInput, 'prompt' | 'projectId' | 'goalInput' | 'promptedBySessionId' | 'initialMessageId'>;
type CreationInput = {
  readonly session: Omit<Parameters<typeof createSession>[0], 'id'>;
  readonly allocation?: { readonly sessionId: string; readonly beforeCreate: (directory: string) => Promise<void> };
  readonly selection: Selection;
  readonly prompt: InitialPrompt | null;
};
type CreationOwners = {
  readonly onCreated: () => void;
  readonly onSessionCreated?: (session: { readonly sessionId: string; readonly directory: string }) => Promise<void>;
  readonly dispatchPrompt: (input: DispatchInput) => Promise<DispatchResult>;
};

export async function createNativeSession({ session, allocation, selection, prompt }: CreationInput, owners: CreationOwners) {
  const { client, directory } = session;
  if (allocation) await allocation.beforeCreate(directory);
  const sessionId = await createSession(allocation ? { ...session, id: allocation.sessionId } : session);
  owners.onCreated();
  try {
    await owners.onSessionCreated?.({ sessionId, directory });
  } catch (error) {
    throw new OpenChamberControlError(error instanceof Error ? error.message : 'Failed to record created session', 500,
      { partial: true, partialAction: 'create', sessionId, directory });
  }

  let dispatch: Selection & Omit<DispatchResult, 'model'> = { ...selection, promptDispatched: false, dispatchedAsCommand: false };
  if (prompt) {
    try {
      dispatch = await owners.dispatchPrompt({
        ...prompt, client, directory, sessionID: sessionId,
        requestedModel: selection.model, requestedAgent: selection.agent, requestedVariant: selection.variant,
      });
    } catch (error) {
      throw new OpenChamberControlError(
        error instanceof Error ? error.message : 'Failed to dispatch created session',
        Number(controlErrorFields(error)?.statusCode) || 500,
        { partial: true, partialAction: 'create', sessionId, directory },
      );
    }
  }
  return { sessionId, dispatch };
}
