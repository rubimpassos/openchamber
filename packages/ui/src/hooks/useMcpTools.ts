import React from 'react';
import { toast } from '@/components/ui';
import { configuredServerState, type McpServerState } from '@/components/sections/mcp/mcpServerState';
import { mcpToolsUrl, requestMcpTools, type McpTool, type McpToolEffects } from '@/components/sections/mcp/mcpTools';
import type { McpUse } from '@/components/sections/mcp/protectedMcpUse';
import { GLOBAL_TARGET } from '@/components/sections/shared/projectTarget';
import { useLocalProjects } from '@/hooks/useLocalProjects';
import { useI18n } from '@/lib/i18n';
import { afterDelay } from '@/lib/timing/afterDelay';

type Read = {
  readonly kind: 'loading' | 'ready' | 'external' | 'failed' | 'unsupported';
  readonly server: NonNullable<Awaited<ReturnType<typeof requestMcpTools>>>['server'];
  readonly tools: readonly McpTool[];
};
const LOADING: Read = { kind: 'loading', server: null, tools: [] };

const REPORT_RETRY_MS = 1_500;
const REPORT_RETRIES = 10;

const withEffects = (tools: readonly McpTool[], effects: McpToolEffects): readonly McpTool[] =>
  tools.map((tool) => Object.hasOwn(effects, tool.name) ? { ...tool, effect: effects[tool.name] } : tool);

type Options = {
  readonly server: string | null;
  readonly directory: string | null;
  readonly state: McpServerState;
  readonly use: McpUse;
};

export const useMcpTools = ({ server, directory, state, use }: Options) => {
  const { t } = useI18n();
  const projects = useLocalProjects().filter(({ path }) => use.directories.includes(path));
  const [chosen, setTarget] = React.useState<string | null>(null);
  const reaches = (path: string | null) => path === GLOBAL_TARGET ? use.everywhere : path !== null && use.directories.includes(path);
  const target = [chosen, directory].find(reaches) ?? (use.everywhere ? GLOBAL_TARGET : use.directories[0] ?? GLOBAL_TARGET);
  const listed = target || directory;
  const source = server ? mcpToolsUrl(server, listed, target === GLOBAL_TARGET) : null;

  const [stored, setStored] = React.useState<{ readonly source: string | null; readonly read: Read }>({ source, read: LOADING });
  const read = stored.source === source ? stored.read : LOADING;
  const [attempt, setAttempt] = React.useState(0);
  const turn = React.useRef(0);

  React.useEffect(() => {
    if (!source) return undefined;
    const setRead = (next: Read) => setStored({ source, read: next });
    const controller = new AbortController();
    const mine = ++turn.current;
    let cancelRetry = () => {};
    let retries = 0;
    const load = async () => {
      try {
        const catalog = await requestMcpTools(source, listed, { signal: controller.signal });
        if (controller.signal.aborted || turn.current !== mine) return;
        if (!catalog) { setRead({ ...LOADING, kind: 'unsupported' }); return; }
        const { status, server: serverStatus, tools } = catalog;
        const starting = serverStatus === 'pending';
        const waiting = status !== 'external' && tools.length === 0 && (starting || (serverStatus === 'connected' && retries < REPORT_RETRIES));
        setRead({ kind: waiting ? 'loading' : status === 'external' ? 'external' : 'ready', server: serverStatus, tools });
        if (!waiting) return;
        if (!starting) retries += 1;
        cancelRetry = afterDelay(REPORT_RETRY_MS, () => void load());
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        if (!controller.signal.aborted && turn.current === mine) setRead({ ...LOADING, kind: 'failed' });
      }
    };
    void load();
    return () => { controller.abort(); cancelRetry(); };
  }, [attempt, listed, source, state]);

  const save = React.useCallback(async (effects: McpToolEffects) => {
    if (!source) return;
    const mine = ++turn.current;
    setStored((current) => ({ ...current, read: { ...current.read, tools: withEffects(current.read.tools, effects) } }));
    try {
      const catalog = await requestMcpTools(source, listed, { method: 'PUT', body: JSON.stringify({ effects }) });
      if (!catalog || turn.current !== mine) return;
      setStored({ source, read: { kind: 'ready', server: catalog.server, tools: catalog.tools } });
      const held = catalog.tools.find((tool) => Object.hasOwn(effects, tool.name) && effects[tool.name] !== tool.effect);
      if (held) toast.warning(t('settings.mcp.tools.projectRule', { tool: held.name }));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      toast.error(t('settings.mcp.tools.saveFailed'));
      setAttempt((current) => current + 1);
    }
  }, [listed, source, t]);

  const reload = React.useCallback(() => {
    setStored({ source, read: LOADING });
    setAttempt((current) => current + 1);
  }, [source]);

  return {
    kind: read.kind, tools: read.tools, save, reload, target, setTarget, projects, offersGlobal: use.everywhere,
    state: listed === directory ? state : configuredServerState({ enabled: true, blocked: false, status: read.server ?? undefined }),
  };
};
