import React from 'react';
import { toast } from '@/components/ui';
import { AUTOSAVE_SAVED, AUTOSAVE_UNCHANGED, autosaveFailed, useAutosave } from '@/components/sections/shared/SettingsAutosave';
import { useI18n } from '@/lib/i18n';
import { useMcpConfigStore } from '@/stores/useMcpConfigStore';
import { useMcpStore } from '@/stores/useMcpStore';
import {
  createProtectedConnection, updateProtectedConnection, setProtectedConnectionEnabled,
  revokeProtectedCredentials, deleteProtectedConnection, type ProtectedConnectionView,
} from './protectedMcp';
import { changeKind, definitionFromForm, emptyProtectedForm, formFromConnection, secretsToType } from './protectedMcpForm';
import { destinationChanged } from './protectedMcpDestination';
import { policyEditsSchema } from './protectedMcpSchemas';
import type { useProtectedPageState } from './protectedMcpPageState';
import type { ProtectedPageProps } from './protectedMcpPageTypes';

const USE_BY_SCOPE = { user: 'global', local: 'project', project: null } as const;

/** Revision-ordered writes and their effects on the current Settings directory. */
export function useProtectedPageActions(props: ProtectedPageProps, state: ReturnType<typeof useProtectedPageState>) {
  const { mode, directory, protectedMcp } = props;
  const { id, saved, savedRef, form, setForm, setFailure, conflict, conflictRef, busy, setBusy, confirm, setConfirm,
    flow, setAddress, flowGeneration, alive, serialize, accept, recordFailure } = state;
  const { t } = useI18n();
  const refreshStatus = useMcpStore((store) => store.refresh);
  const status = protectedMcp.state.kind === 'ready' ? protectedMcp.state.status : null;
  const refreshRuntime = React.useCallback(() => {
    void refreshStatus({ directory, silent: true });
  }, [directory, refreshStatus]);
  const reconnectInUse = React.useCallback(async (view: ProtectedConnectionView) => {
    if (!alive.current) return;
    if (view.enabled) {
      const names = Object.entries(status?.selections?.effective ?? {})
        .filter(([, selection]) => selection.connection === view.id && !selection.disabled);
      await Promise.allSettled(names.map(async ([name]) => {
        await useMcpStore.getState().disconnect(name, directory);
        if (alive.current) await useMcpStore.getState().connect(name, directory);
      }));
    }
    if (alive.current) await refreshStatus({ directory, silent: true });
  }, [alive, directory, refreshStatus, status]);
  const validation = policyEditsSchema.safeParse(form);
  const validationFailure = validation.success ? null : {
    field: validation.error.issues[0]?.path.join('.') ?? 'policy.argumentPolicy',
    message: t(validation.error.issues[0]?.path[0] === 'instructions'
      ? 'settings.mcp.protectedPage.instructionsLimit' : 'settings.mcp.protectedPage.argumentPolicyInvalid'),
  };
  const autosave = useAutosave(async () => {
    if (!id || !savedRef.current || busy || conflict) return AUTOSAVE_UNCHANGED;
    const { enabled, policy, instructions } = form;
    return serialize(async () => {
      let view = savedRef.current;
      if (!view || !alive.current || conflictRef.current) return AUTOSAVE_UNCHANGED;
      try {
        let changed = false;
        if (view.enabled !== enabled) {
          view = await setProtectedConnectionEnabled(id, { expectedRevision: view.revision, enabled });
          accept(view);
          changed = true;
          if (enabled) await reconnectInUse(view);
        }
        const baseline = formFromConnection(view);
        if (changeKind(view, { ...baseline, policy, instructions }) !== 'none') {
          if (validationFailure) {
            setFailure(validationFailure);
            return autosaveFailed(validationFailure.message);
          }
          const nextPolicy = definitionFromForm({ ...baseline, policy }).definition.policy;
          // Keep unknown fields and exact optional-field presence in the saved destination.
          const next = { ...view.rawEditable, policy: nextPolicy };
          if (instructions || view.rawEditable.instructions !== undefined) next.instructions = instructions;
          view = await updateProtectedConnection(id, { expectedRevision: view.revision, definition: next, secrets: {} });
          accept(view);
          changed = true;
        }
        if (!changed) return AUTOSAVE_UNCHANGED;
        if (alive.current) { setFailure(null); refreshRuntime(); void protectedMcp.reload(); }
        return AUTOSAVE_SAVED;
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        return autosaveFailed(recordFailure(error));
      }
    });
  });
  const submitted = definitionFromForm(form);
  const destinationDirty = saved !== null && changeKind(saved, form) === 'destination';
  const typedSecrets = Object.keys(submitted.secrets).length > 0;
  const missing = saved ? secretsToType(saved, form) : [
    ...form.env.filter((row) => form.transport === 'stdio' && (row.kind === 'secret' || row.kind === 'secretFile') && !row.secret).map((row) => row.key),
    ...form.headers.filter((row) => form.transport === 'http' && row.kind === 'secret' && !row.secret).map((row) => row.name),
  ];
  const renewals = saved && destinationDirty ? secretsToType(saved, {
    ...form, env: form.env.map((row) => ({ ...row, secret: '' })), headers: form.headers.map((row) => ({ ...row, secret: '' })),
    oauth: { ...form.oauth, clientSecret: { ...form.oauth.clientSecret, secret: '' } },
  }) : [];
  const required = form.name.trim() && (form.transport === 'http' ? form.url.trim() && form.headers.every((row) => row.name.trim())
    : (form.command.kind === 'path' ? form.command.path.trim() : form.command.package.trim() && form.command.version.trim() && form.command.bin.trim()) && form.env.every((row) => row.key.trim()));
  const controlsDisabled = busy || flow.kind !== 'idle';
  const createUse = mode.kind === 'create' ? USE_BY_SCOPE[mode.scope] : null;
  const canSave = Boolean(required) && missing.length === 0 && !controlsDisabled && !conflict && (mode.kind === 'edit' || createUse !== null);
  const configurationDirty = saved !== null && changeKind(saved, form) !== 'none';
  const retypeLabels = renewals.map((label) => {
    const slot = form.env.find((row) => row.key === label)?.slot ?? form.headers.find((row) => row.name === label)?.slot;
    return slot && slot !== label ? `${label} · ${slot}` : label;
  }).join(', ');

  const leave = () => {
    setForm(emptyProtectedForm('', 'stdio'));
    setAddress('');
    flowGeneration.current += 1;
    if (mode.kind === 'create') mode.onCancel();
    else useMcpConfigStore.getState().setSelectedProtected(null);
  };
  const save = async () => {
    if (!canSave) return;
    if (validationFailure) { setFailure({ ...validationFailure, focus: true }); return; }
    setBusy(true);
    setFailure(null);
    try {
      if (mode.kind === 'create') {
        if (!createUse) return;
        const view = await createProtectedConnection({ ...submitted, use: { scope: createUse } }, directory);
        if (!alive.current) return;
        setForm(formFromConnection(view));
        mode.onCreated();
        const store = useMcpConfigStore.getState();
        store.setMcpDraft(null);
        store.setSelectedProtected(view.id);
        void protectedMcp.reload();
        refreshRuntime();
        toast.success(t('settings.mcp.protectedPage.created'));
      } else {
        await serialize(async () => {
          const baseline = savedRef.current;
          if (!baseline || conflictRef.current) return;
          const changedDestination = destinationChanged(baseline.rawEditable, submitted.definition);
          if (changedDestination && secretsToType(baseline, form).length > 0) return;
          const view = await updateProtectedConnection(mode.id, { expectedRevision: baseline.revision, ...submitted });
          accept(view);
          if (alive.current) {
            setForm(formFromConnection(view));
            if (changedDestination || typedSecrets) await reconnectInUse(view);
            else refreshRuntime();
            void protectedMcp.reload();
          }
        });
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (alive.current) toast.error(recordFailure(error, true));
    } finally { if (alive.current) setBusy(false); }
  };

  const confirmAction = async () => {
    if (!id || !confirm || busy) return;
    setBusy(true);
    try {
      await serialize(async () => {
        const view = savedRef.current;
        if (!view || conflictRef.current) return;
        if (confirm === 'delete') {
          const notUpdated = await deleteProtectedConnection(id, { expectedRevision: view.revision });
          if (!alive.current) return;
          if (notUpdated.length) toast.warning(t('settings.mcp.protectedPage.deletePartial', { files: notUpdated.join(', ') }));
          leave();
        } else {
          const next = await revokeProtectedCredentials(id, { expectedRevision: view.revision });
          accept(next);
          if (alive.current) setForm(formFromConnection(next));
          await reconnectInUse(next);
        }
        if (alive.current) { setConfirm(null); refreshRuntime(); void protectedMcp.reload(); }
      });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (alive.current) toast.error(recordFailure(error));
    } finally { if (alive.current) setBusy(false); }
  };
  const discard = () => serialize(async () => {
    const view = savedRef.current;
    if (!view || !alive.current) return;
    setForm((current) => ({ ...formFromConnection(view), enabled: current.enabled, policy: current.policy, instructions: current.instructions }));
    setFailure(null);
  });
  return {
    autosave, refreshRuntime, reconnectInUse, missing, controlsDisabled, canSave, destinationDirty, typedSecrets,
    configurationDirty, renewals, retypeLabels, leave, save, confirmAction, discard,
  };
}
