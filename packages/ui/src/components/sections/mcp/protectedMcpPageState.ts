import React from 'react';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { ProtectedMcpRequestError, getProtectedConnection, type ProtectedConnectionView } from './protectedMcp';
import { emptyProtectedForm, fieldForSecretSlot, formFromConnection } from './protectedMcpForm';
import { matchesField, type FieldFailure, type ProtectedPageMode } from './protectedMcpPageTypes';
import { useProtectedMcpSignInState } from '@/hooks/useProtectedMcpSignIn';
import { useDescribeProtectedError } from './protectedMcpSignIn';

const SECRET_ERRORS = new Set(['secret_missing', 'unknown_secret', 'invalid_secret', 'credential_rebind_required']);

/** Local edit lifetime and the authoritative revision shared by every write. */
export function useProtectedPageState(mode: ProtectedPageMode) {
  const { t } = useI18n();
  const id = mode.kind === 'edit' ? mode.id : null;
  const [saved, setSaved] = React.useState<ProtectedConnectionView | null>(null);
  const savedRef = React.useRef<ProtectedConnectionView | null>(null);
  const [form, setForm] = React.useState(() => emptyProtectedForm(mode.kind === 'create' ? mode.name : '', mode.kind === 'create' ? mode.transport : 'stdio'));
  const [failure, setFailure] = React.useState<FieldFailure | null>(null);
  const [conflict, setConflict] = React.useState(false);
  const conflictRef = React.useRef(false);
  const [busy, setBusy] = React.useState(false);
  const [confirm, setConfirm] = React.useState<'delete' | 'revoke' | null>(null);
  const signInState = useProtectedMcpSignInState();
  const { alive, flowGeneration } = signInState;
  const rootRef = React.useRef<HTMLDivElement>(null);
  // Explicit Save joins any pending blur autosave in this queue.
  const writes = React.useRef<Promise<void>>(Promise.resolve());

  const describeError = useDescribeProtectedError();

  const recordFailure = (error: Error, focus = false) => {
    const message = describeError(error);
    if (alive.current) {
      const brokerField = error instanceof ProtectedMcpRequestError ? error.field : null;
      const field = brokerField && error instanceof ProtectedMcpRequestError && SECRET_ERRORS.has(error.code)
        ? fieldForSecretSlot(form, brokerField) ?? brokerField : brokerField;
      const next = { field, message, focus };
      const rendered = [...(rootRef.current?.querySelectorAll<HTMLElement>('[data-protected-field]') ?? [])]
        .some((entry) => matchesField(next, entry.dataset.protectedField ?? ''));
      setFailure({ ...next, field: rendered ? field : null });
      if (error instanceof ProtectedMcpRequestError && error.code === 'revision_conflict') {
        conflictRef.current = true;
        setConflict(true);
        setConfirm(null);
      }
    }
    return message;
  };

  React.useEffect(() => {
    if (!failure?.field || !failure.focus) return;
    const field = [...(rootRef.current?.querySelectorAll<HTMLElement>('[data-protected-field]') ?? [])]
      .find((entry) => matchesField(failure, entry.dataset.protectedField ?? ''));
    const input = field?.querySelector<HTMLElement>('input, textarea') ?? field?.querySelector<HTMLElement>('button');
    input?.focus();
  }, [failure]);

  const load = React.useCallback(async (expectedFlow: number | null = null) => {
    if (!id) return null;
    try {
      const view = await getProtectedConnection(id);
      if (!alive.current || (expectedFlow !== null && expectedFlow !== flowGeneration.current)) return null;
      savedRef.current = view;
      setSaved(view);
      setForm(formFromConnection(view));
      setFailure(null);
      conflictRef.current = false;
      setConflict(false);
      return view;
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (!alive.current || (expectedFlow !== null && expectedFlow !== flowGeneration.current)) return null;
      setFailure({ field: null, message: describeError(error) });
      if (error instanceof ProtectedMcpRequestError && error.status === 404) {
        toast.error(t('settings.mcp.protectedPage.error.connection_not_found'));
        useMcpConfigStore.getState().setSelectedProtected(null);
      }
      return null;
    }
  }, [alive, describeError, flowGeneration, id, t]);
  const loadRef = React.useRef(load);
  loadRef.current = load;
  React.useEffect(() => { void loadRef.current(); }, [id]);

  const serialize = <T,>(action: () => Promise<T>): Promise<T> => {
    const next = writes.current.then(action);
    writes.current = next.then(() => undefined, () => undefined);
    return next;
  };
  const accept = (view: ProtectedConnectionView) => {
    savedRef.current = view;
    if (alive.current) setSaved(view);
  };
  return {
    id, saved, savedRef, form, setForm, failure, setFailure, conflict, conflictRef, busy, setBusy, confirm, setConfirm,
    signInState, alive, flowGeneration, rootRef,
    describeError, recordFailure, load, serialize, accept,
  };
}
