import {
  type RouteState,
  type RouteTab,
  VALID_TABS,
  VALID_SETTINGS_SECTIONS,
  ROUTE_PARAMS,
  botsRouteTargetSchema,
} from './types';
import { isLinkIdentifier } from './messageFocus';
import { isGuestExtensionId } from '@/lib/guests/extension-id';

export function parseRoute(searchParams?: URLSearchParams): RouteState {
  const params = searchParams ?? getSearchParams();

  return {
    sessionId: parseSessionId(params),
    messageId: parseMessageId(params),
    tab: parseTab(params),
    settingsPath: parseSettingsPath(params),
    diffFile: parseDiffFile(params),
    guestPanelId: parseGuestPanelId(params),
    botsTarget: parseBotsTarget(params),
    trackerItem: parseTrackerItem(params),
    workflowRunId: parseSessionId(params) || parseWorkflowDirectory(params) ? params.get(ROUTE_PARAMS.WORKFLOW_RUN)?.trim() || null : null,
    workflowRunDirectory: parseSessionId(params) ? null : parseWorkflowDirectory(params),
    extensionId: parseExtensionId(params),
  };
}

function parseExtensionId(params: URLSearchParams): string | null {
  const value = params.get(ROUTE_PARAMS.EXTENSION)?.trim() ?? '';
  return isGuestExtensionId(value) ? value : null;
}

function parseTrackerItem(params: URLSearchParams): RouteState['trackerItem'] {
  const url = params.get(ROUTE_PARAMS.ITEM)?.trim() ?? '';
  if (!url) {
    return null;
  }
  return {
    url,
    directory: params.get(ROUTE_PARAMS.ITEM_DIRECTORY)?.trim() || null,
    newTab: params.get(ROUTE_PARAMS.ITEM_TAB) === '1',
  };
}

function getSearchParams(): URLSearchParams {
  if (typeof window === 'undefined') {
    return new URLSearchParams();
  }

  try {
    return new URLSearchParams(window.location.search);
  } catch {
    return new URLSearchParams();
  }
}

function parseWorkflowDirectory(params: URLSearchParams): string | null {
  return params.get(ROUTE_PARAMS.WORKFLOW_DIRECTORY)?.trim() || null;
}

function parseSessionId(params: URLSearchParams): string | null {
  const value = params.get(ROUTE_PARAMS.SESSION);
  if (!value || value.trim().length === 0) {
    return null;
  }
  return value.trim();
}

function parseMessageId(params: URLSearchParams): string | null {
  const value = params.get(ROUTE_PARAMS.MESSAGE)?.trim() ?? '';
  if (!parseSessionId(params) || !isLinkIdentifier(value)) {
    return null;
  }
  return value;
}

function parseTab(params: URLSearchParams): RouteTab | null {
  const value = params.get(ROUTE_PARAMS.TAB);
  if (!value) {
    return null;
  }

  const normalized = value.toLowerCase().trim() as RouteTab;
  if (VALID_TABS.includes(normalized)) {
    return normalized;
  }

  return null;
}

function parseSettingsPath(params: URLSearchParams): string | null {
  const value = params.get(ROUTE_PARAMS.SETTINGS);
  if (!value) {
    return null;
  }

  const normalized = value.toLowerCase().trim();

  if (normalized.length === 0) {
    return null;
  }

  if (normalized === 'openchamber' || normalized === 'general' || normalized === 'preferences') {
    return 'home';
  }

  if ((VALID_SETTINGS_SECTIONS as readonly string[]).includes(normalized)) {
    return normalized;
  }

  return normalized;
}

function parseDiffFile(params: URLSearchParams): string | null {
  const value = params.get(ROUTE_PARAMS.FILE);
  if (!value || value.trim().length === 0) {
    return null;
  }

  try {
    return decodeURIComponent(value.trim());
  } catch {
    return value.trim();
  }
}

function parseGuestPanelId(params: URLSearchParams): string | null {
  const value = params.get(ROUTE_PARAMS.PANEL);
  if (!value || value.trim().length === 0) {
    return null;
  }
  return value.trim();
}

function parseBotsTarget(params: URLSearchParams): RouteState['botsTarget'] {
  const projectId = params.get(ROUTE_PARAMS.BOTS_PROJECT)?.trim() ?? '';
  const itemId = params.get(ROUTE_PARAMS.BOT_ITEM)?.trim() ?? '';
  const parsed = botsRouteTargetSchema.safeParse({ projectId, itemId });
  return parsed.success ? parsed.data : null;
}

export function hasRouteParams(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  try {
    const params = new URLSearchParams(window.location.search);
    return (
      params.has(ROUTE_PARAMS.SESSION) ||
      params.has(ROUTE_PARAMS.WORKFLOW_DIRECTORY) ||
      params.has(ROUTE_PARAMS.TAB) ||
      params.has(ROUTE_PARAMS.SETTINGS) ||
      params.has(ROUTE_PARAMS.FILE) ||
      params.has(ROUTE_PARAMS.PANEL) ||
      params.has(ROUTE_PARAMS.BOTS_PROJECT) ||
      params.has(ROUTE_PARAMS.BOT_ITEM) ||
      params.has(ROUTE_PARAMS.ITEM) ||
      params.has(ROUTE_PARAMS.EXTENSION)
    );
  } catch {
    return false;
  }
}
