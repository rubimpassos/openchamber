import React from 'react';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useUIStore, type ContextPanelMode } from '@/stores/useUIStore';
import { parseRoute, updateBrowserURL, hasRouteParams } from '@/lib/router';
import { hasActiveDirtyGuestPage, requestGuestPageLeave, type GuestPageLeaveDecision } from '@/lib/guests/page-dirty';
import { initializeRouteHistoryPosition, pushRouteEntry, routeHistoryPosition } from '@/lib/router/backGuard';
import { isSessionOpenRedirect, openSession } from '@/lib/router/openSessionFromRoute';
import { openGuestPanelFromRoute } from '@/lib/router/openGuestPanelFromRoute';
import { listenForNotificationNavigation, type BrowserHandoff } from '@/lib/router/notificationNavigation';
import { openBotsFromRoute } from '@/lib/router/openBotsFromRoute';
import { getBotsRuntime } from '@/lib/botsRuntime';
import { subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';
import type { RouteState, AppRouteState } from '@/lib/router';
import { resolveSettingsSlug } from '@/lib/settings/metadata';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { isContextWindow } from '@/lib/contextWindow/role';
import { openWorkflowRunFromLink } from '@/lib/workflows/panel';
import { openTriggeredRunFromLink } from '@/lib/workflows/triggered';
import { useDesktopWorkflowRunClicks } from './useDesktopWorkflowRunClicks';
import { useDesktopExtensionClicks } from './useDesktopExtensionClicks';
import { extensionLinkLeavesDirtyPage, openExtensionFromLink } from '@/lib/guests/open-extension-from-link';
import { requestTrackerItemOpen } from '@/lib/trackerItemRequests';

function isVSCodeContext(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const win = window as { __VSCODE_CONFIG__?: unknown };
  return win.__VSCODE_CONFIG__ !== undefined;
}

export function useRouter(openMobileBots?: () => void): void {
  const isVSCode = React.useMemo(() => isVSCodeContext() || isContextWindow(), []);
  useDesktopWorkflowRunClicks();
  useDesktopExtensionClicks();

  const initializedRef = React.useRef(false);
  const isApplyingRouteRef = React.useRef(false);
  const currentRouteRef = React.useRef<{ href: string; position: number | undefined } | undefined>(undefined);
  const restoringPositionRef = React.useRef<number | undefined>(undefined);
  const popRevisionRef = React.useRef(0);
  const pendingRouteRef = React.useRef<{ route: RouteState; initial: boolean; normalize: boolean; handoff?: BrowserHandoff | undefined; leaveDecision?: GuestPageLeaveDecision } | null>(null);
  const routeGenerationRef = React.useRef(0);
  const routeAbortRef = React.useRef<AbortController | null>(null);
  const routeLoopRef = React.useRef(0);

  const mayLeaveDirtyGuestPage = React.useCallback((route: RouteState): boolean => (
    hasActiveDirtyGuestPage()
    && Boolean((route.workflowRunId && route.workflowRunDirectory) || route.extensionId)
  ), []);

  const requestRouteLeave = React.useCallback(async (route: RouteState): Promise<GuestPageLeaveDecision | undefined> => {
    if (route.extensionId) {
      const isCurrentRuntime = captureRuntimeInstance();
      const leaves = await extensionLinkLeavesDirtyPage(route.extensionId, { isCurrentRuntime });
      if (!isCurrentRuntime()) return { allowed: false };
      if (!leaves) return undefined;
    }
    return requestGuestPageLeave();
  }, []);

  const setSettingsDialogOpen = useUIStore((state) => state.setSettingsDialogOpen);
  const setSettingsPage = useUIStore((state) => state.setSettingsPage);
  const navigateToDiff = useUIStore((state) => state.navigateToDiff);

  React.useEffect(() => subscribeRuntimeEndpointWillChange(({ runtimeKey, previousRuntimeKey }) => {
    if (runtimeKey === previousRuntimeKey) return;
    routeGenerationRef.current += 1;
    routeAbortRef.current?.abort();
    routeLoopRef.current += 1;
    isApplyingRouteRef.current = false;
    pendingRouteRef.current?.handoff?.release();
    pendingRouteRef.current = null;
    useUIStore.getState().setBotsPageOpen(false);
  }), []);

  const applyRouteState = React.useCallback(
    async (route: RouteState, handoff?: BrowserHandoff, initial = false, leaveDecision?: GuestPageLeaveDecision) => {
      const generation = routeGenerationRef.current;
      const runtime = getBotsRuntime();
      const controller = new AbortController();
      routeAbortRef.current = controller;
      if (!route.settingsPath && !route.extensionId && useUIStore.getState().isSettingsDialogOpen) {
        setSettingsDialogOpen(false);
      }

      const runWithLeave = <T,>(fn: () => T): T => (leaveDecision?.allowed ? leaveDecision.run(fn) : fn());

      if (route.sessionId) {
        await runWithLeave(() => openSession(route.sessionId!, { messageId: route.messageId, signal: controller.signal }));
        if (runtime.signal.aborted || generation !== routeGenerationRef.current) return false;
        if (route.workflowRunId) runWithLeave(() => openWorkflowRunFromLink(route.sessionId!, route.workflowRunId!));
      } else if (route.workflowRunId && route.workflowRunDirectory) {
        if (leaveDecision?.allowed) runWithLeave(() => useUIStore.getState().setOpenGuestPage(null));
        runWithLeave(() => openTriggeredRunFromLink(route.workflowRunDirectory!, route.workflowRunId!));
      }

      if (route.extensionId) {
        await openExtensionFromLink(route.extensionId, { leaveDecision });
      }

      if (route.trackerItem) {
        requestTrackerItemOpen({
          url: route.trackerItem.url,
          directory: route.trackerItem.directory,
          loadedTab: initial && route.trackerItem.newTab,
        }, handoff);
      }

      if (route.settingsPath) {
        setSettingsPage(resolveSettingsSlug(route.settingsPath));
        setSettingsDialogOpen(true);
        return true;
      }

      if (route.tab && route.tab !== 'chat') {
        const directory = useDirectoryStore.getState().currentDirectory;
        if (directory) {
          const mode: ContextPanelMode = route.tab === 'files' ? 'file' : route.tab;
          useUIStore.getState().openContextSurface(directory, mode);
        }
      }

      if (route.diffFile && (route.tab === 'diff' || !route.tab)) {
        navigateToDiff(route.diffFile);
      }
      if (route.guestPanelId) {
        const directory = useDirectoryStore.getState().currentDirectory;
        if (directory) await openGuestPanelFromRoute(directory, route.guestPanelId);
      }
      return !runtime.signal.aborted && generation === routeGenerationRef.current;
    },
    [setSettingsDialogOpen, setSettingsPage, navigateToDiff]
  );

  const getCurrentAppState = React.useCallback((): AppRouteState => {
    const sessionState = useSessionUIStore.getState();
    const uiState = useUIStore.getState();

    return {
      sessionId: sessionState.currentSessionId,
      isSettingsOpen: uiState.isSettingsDialogOpen,
      settingsPath: uiState.settingsPage,
    };
  }, []);

  const applyRoute = React.useCallback(async (route: RouteState, initial = false, handoff?: BrowserHandoff, leaveDecision?: GuestPageLeaveDecision) => {
    routeGenerationRef.current += 1;
    routeAbortRef.current?.abort();
    pendingRouteRef.current?.handoff?.release();
    // Item navigation has no session dependency and supersedes a session load.
    if (route.botsTarget) {
      routeLoopRef.current += 1;
      isApplyingRouteRef.current = false;
      pendingRouteRef.current = null;
      handoff?.release();
      if (!isVSCode) {
        openBotsFromRoute(route.botsTarget, openMobileBots);
        if (hasRouteParams()) updateBrowserURL(getCurrentAppState(), { replace: true, force: initial });
      }
      return;
    }
    pendingRouteRef.current = { route, initial, normalize: hasRouteParams(), handoff, leaveDecision };
    if (isApplyingRouteRef.current) return;
    const loop = ++routeLoopRef.current;
    isApplyingRouteRef.current = true;
    try {
      while (pendingRouteRef.current) {
        const request = pendingRouteRef.current;
        pendingRouteRef.current = null;
        const popRevision = popRevisionRef.current;
        const applied = await applyRouteState(request.route, request.handoff, request.initial, request.leaveDecision);
        if (loop !== routeLoopRef.current) return;
        if (popRevision !== popRevisionRef.current) continue;
        if (!applied) {
          request.handoff?.release();
          continue;
        }
        if (!isVSCode && request.normalize && !request.route.messageId && !pendingRouteRef.current) {
          const state = getCurrentAppState();
          updateBrowserURL(request.initial ? {
            ...state,
            sessionId: state.sessionId ?? request.route.sessionId,
            settingsPath: request.route.settingsPath ?? state.settingsPath,
          } : state, { replace: true, force: request.initial });
        }
        if ('window' in globalThis) {
          currentRouteRef.current = { href: window.location.href, position: routeHistoryPosition() };
        }
      }
    } finally {
      if (loop === routeLoopRef.current) isApplyingRouteRef.current = false;
    }
  }, [applyRouteState, getCurrentAppState, isVSCode, openMobileBots]);

  const syncURLFromState = React.useCallback(
    (options: { replace?: boolean } = {}) => {
      if (isVSCode || isApplyingRouteRef.current) {
        return;
      }

      const state = getCurrentAppState();
      updateBrowserURL(state, options);
      if ('window' in globalThis) {
        currentRouteRef.current = { href: window.location.href, position: routeHistoryPosition() };
      }
    },
    [isVSCode, getCurrentAppState]
  );

  React.useEffect(() => {
    if (initializedRef.current) {
      return;
    }
    initializedRef.current = true;
    if (!isVSCode && typeof window !== 'undefined') {
      initializeRouteHistoryPosition();
      currentRouteRef.current = { href: window.location.href, position: routeHistoryPosition() };
    }

    if (!hasRouteParams()) {
      syncURLFromState({ replace: true });
      return;
    }

    const route = parseRoute();

    void applyRoute(route, true);
  }, [applyRoute, isVSCode, syncURLFromState]);

  React.useEffect(() => {
    if (isVSCode) return;

    return listenForNotificationNavigation((target, handoff) => {
      if (isApplyingRouteRef.current) return false;
      const route = parseRoute(target.searchParams);
      if (mayLeaveDirtyGuestPage(route)) {
        void requestRouteLeave(route).then((decision) => {
          if (decision?.allowed === false) {
            handoff?.release();
            return;
          }
          pushRouteEntry({}, target.href);
          currentRouteRef.current = { href: window.location.href, position: routeHistoryPosition() };
          void applyRoute(route, false, handoff, decision).catch((error) => {
            console.error('[PWA] notification navigation failed:', error);
          });
        });
        return true;
      }
      pushRouteEntry({}, target.href);
      currentRouteRef.current = { href: window.location.href, position: routeHistoryPosition() };
      void applyRoute(route, false, handoff).catch((error) => {
        console.error('[PWA] notification navigation failed:', error);
      });
      return true;
    });
  }, [applyRoute, isVSCode, mayLeaveDirtyGuestPage, requestRouteLeave]);

  React.useEffect(() => {
    if (isVSCode) {
      return;
    }

    let prevSessionId: string | null = useSessionUIStore.getState().currentSessionId;

    const unsubscribe = useSessionUIStore.subscribe((state) => {
      const sessionId = state.currentSessionId;

      if (sessionId === prevSessionId) {
        return;
      }

      prevSessionId = sessionId;
      syncURLFromState({ replace: isSessionOpenRedirect() });
    });

    return unsubscribe;
  }, [isVSCode, syncURLFromState]);

  React.useEffect(() => {
    if (isVSCode) {
      return;
    }

    let prevSettingsOpen: boolean = useUIStore.getState().isSettingsDialogOpen;
    let prevSettingsPath: string = useUIStore.getState().settingsPage;

    const unsubscribe = useUIStore.subscribe((state) => {
      const settingsOpenChanged = state.isSettingsDialogOpen !== prevSettingsOpen;
      const settingsPathChanged = state.settingsPage !== prevSettingsPath;

      prevSettingsOpen = state.isSettingsDialogOpen;
      prevSettingsPath = state.settingsPage;

      if (isApplyingRouteRef.current) {
        return;
      }

      if (settingsOpenChanged || settingsPathChanged) {
        syncURLFromState();
      }
    });

    return unsubscribe;
  }, [isVSCode, syncURLFromState]);

  React.useEffect(() => {
    if (typeof window === 'undefined' || isVSCode) {
      return;
    }

    const handlePopState = () => {
      const revision = ++popRevisionRef.current;
      const position = routeHistoryPosition();
      const restoring = restoringPositionRef.current;
      restoringPositionRef.current = undefined;
      if (restoring !== undefined && restoring === position) return;
      const route = parseRoute();
      if (mayLeaveDirtyGuestPage(route)) {
        const previous = currentRouteRef.current;
        const href = window.location.href;
        void requestRouteLeave(route).then((decision) => {
          if (revision !== popRevisionRef.current || position !== routeHistoryPosition() || href !== window.location.href) return;
          if (decision?.allowed === false) {
            if (previous?.position !== undefined && position !== undefined && previous.position !== position) {
              restoringPositionRef.current = previous.position;
              window.history.go(previous.position - position);
            } else if (previous && previous.href !== href) {
              window.history.pushState({}, '', previous.href);
              currentRouteRef.current = { href: previous.href, position: undefined };
            }
            return;
          }
          void applyRoute(route, false, undefined, decision);
        });
        return;
      }

      currentRouteRef.current = { href: window.location.href, position };
      void applyRoute(route);
    };

    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [applyRoute, isVSCode, mayLeaveDirtyGuestPage, requestRouteLeave]);
}
