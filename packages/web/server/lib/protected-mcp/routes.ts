import express from 'express';
import { z } from 'zod';
import { createProtectedSelectionStore } from './selections.js';
import { readServiceState, resolveClientConfigPath, requestAdmin } from './service-client.js';
import { registerProtectedMcpSignInRoutes } from './sign-in-routes.js';
import { createAgentSubjectSync } from './agent-subject.js';
import { hasProperties } from '../shared/guards.js';
import type { Application, Request, RequestHandler, Response } from '../shared/http-contracts.js';
import type { AdminAnswerFor, AdminRequest } from './service-client.js';

type ProtectedMcpRouteOptions = {
  readonly dataDir: string;
  readonly resolveOptionalProjectDirectory: (req: Request) => Promise<{ readonly directory?: string | null; readonly error?: string | null }>;
  readonly isSupported: () => boolean;
  readonly listProjectDirectories: () => Promise<readonly string[]>;
  readonly listOrdinaryMcpNames: (directory: string | null | undefined) => Iterable<string> | Promise<Iterable<string>>;
  readonly resolveProjectIdentity?: Parameters<typeof createProtectedSelectionStore>[0]['resolveProjectIdentity'];
  readonly selectionMirror?: { readonly push: () => Promise<void> } | null;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
};

const selectionBodySchema = z.object({
  scope: z.enum(['global', 'project']),
  connection: z.string().regex(/^pmcp_[0-9a-f]{16}$/),
  disabled: z.boolean().optional(),
});
const removalBodySchema = z.object({ scope: z.enum(['global', 'project']) });

const fail = (res: Response, status: number, code: string, message: string) => res.status(status).json({ code, error: message });
const parseJson = express.json({ limit: '1mb' });
const jsonBody: RequestHandler = (req, res, next) => parseJson(req, res, (error) => {
  if (!error) return next();
  return hasProperties(error) && error.status === 413
    ? fail(res, 413, 'body_too_large', 'The request body is too large')
    : fail(res, 400, 'invalid_request', 'The request body is not valid JSON');
});
const revisionSchema = z.object({ expectedRevision: z.number().int().safe() });
const definitionSchema = z.object({ name: z.string() }).passthrough();
const secretsSchema = z.record(z.string(), z.string()).optional();
const useSchema = z.object({
  name: z.string().max(64),
  everywhere: z.boolean(),
  directories: z.array(z.string().min(1).max(4096)).max(1024),
});
const createSchema = z.object({ definition: definitionSchema, secrets: secretsSchema, use: z.union([useSchema, removalBodySchema]) });
const updateSchema = revisionSchema.extend({ definition: definitionSchema, secrets: secretsSchema });
const enabledSchema = revisionSchema.extend({ enabled: z.boolean() });

export function registerProtectedMcpRoutes(app: Application, {
  dataDir,
  resolveOptionalProjectDirectory,
  isSupported,
  listProjectDirectories,
  listOrdinaryMcpNames,
  resolveProjectIdentity,
  selectionMirror,
  platform = process.platform,
  env = process.env,
}: ProtectedMcpRouteOptions) {
  const selections = createProtectedSelectionStore({ dataDir, resolveProjectIdentity, enforceMirrorCapacity: Boolean(selectionMirror) });
  const host = () => {
    if (platform !== 'linux') return { supported: false, reason: 'unsupported_platform' } as const;
    if (!isSupported()) return { supported: false, reason: 'external_opencode' } as const;
    return { supported: true, reason: null } as const;
  };
  const service = () => readServiceState({ clientConfigPath: resolveClientConfigPath(env), platform });
  const admin = <Frame extends AdminRequest>(frame: Frame, timeoutMs?: number) => requestAdmin({
    clientConfigPath: resolveClientConfigPath(env), frame, timeoutMs,
  });
  const agentSubject = createAgentSubjectSync({ dataDir, clientConfigPath: () => resolveClientConfigPath(env) });
  if (host().supported) void agentSubject.start();
  if (host().supported) void selectionMirror?.push();
  const supported: RequestHandler = (_req, res, next) => {
    const state = host();
    return state.supported ? next() : fail(res, 501, state.reason, 'Protected MCP connections are not available on this host');
  };
  const ask = async <Frame extends AdminRequest>(res: Response, frame: Frame, timeoutMs?: number): Promise<AdminAnswerFor<Frame> | null> => {
    const result = await admin(frame, timeoutMs);
    if (!result.ok) { fail(res, result.status, result.code, result.message); return null; }
    return result.answer;
  };
  const ordinaryNames = async (directory: string | null | undefined) => {
    try {
      return new Set(await listOrdinaryMcpNames(directory));
    } catch {
      return null;
    }
  };

  app.get('/api/protected-mcp/status', async (req, res) => {
    const { directory, error } = await resolveOptionalProjectDirectory(req);
    if (error) return fail(res, 400, 'invalid_directory', error);
    let current = null;
    let selectionsError = null;
    try {
      current = await selections.read(directory);
    } catch {
      selectionsError = 'selections_unreadable';
    }
    const ordinary = await ordinaryNames(directory);
    return res.json({
      host: host(),
      service: await service(),
      selections: current,
      selectionsError,
      conflicts: current && ordinary ? Object.keys(current.effective).filter((name) => ordinary.has(name)) : null,
    });
  });

  app.put<unknown, { name: string }>('/api/protected-mcp/selections/:name', jsonBody, supported, async (req, res) => {
    const body = selectionBodySchema.safeParse(req.body ?? {});
    if (!body.success) return fail(res, 400, 'invalid_request', 'scope and connection are required');
    const { directory, error } = await resolveOptionalProjectDirectory(req);
    if (error) return fail(res, 400, 'invalid_directory', error);
    if (body.data.scope === 'project' && !directory) return fail(res, 400, 'project_required', 'A project selection needs a project directory');
    const name = req.params.name;
    if (!body.data.disabled) {
      const state = await service();
      if (state.state !== 'available') return fail(res, 503, 'service_unavailable', 'The protected MCP service is not available');
      if (!state.status.connections.some((connection) => connection.id === body.data.connection)) {
        return fail(res, 404, 'connection_not_found', 'The protected MCP service has no such connection');
      }
      if (directory && (await ordinaryNames(directory))?.has(name)) return fail(res, 409, 'name_in_use', `An MCP server named "${name}" already exists here`);
    }
    try {
      const target = body.data.scope === 'project' && directory ? { scope: 'project', directory } as const : { scope: 'global' } as const;
      await selections.set({ ...target, name, connection: body.data.connection, disabled: body.data.disabled === true });
    } catch (cause) {
      const code = hasProperties(cause) ? cause.code : undefined;
      return fail(res, code === 'PROTECTED_SELECTION_CAPACITY' ? 413 : code === 'PROTECTED_SELECTION_INVALID' ? 400 : 500, 'selection_not_saved', 'The selection could not be saved');
    }
    const subject = await agentSubject.push();
    void selectionMirror?.push();
    return res.json({ selections: await selections.read(directory), agentAccessUpdated: subject.ok });
  });

  app.delete<unknown, { name: string }>('/api/protected-mcp/selections/:name', jsonBody, supported, async (req, res) => {
    const body = removalBodySchema.safeParse(req.body ?? {});
    if (!body.success) return fail(res, 400, 'invalid_request', 'scope is required');
    const { directory, error } = await resolveOptionalProjectDirectory(req);
    if (error) return fail(res, 400, 'invalid_directory', error);
    if (body.data.scope === 'project' && !directory) return fail(res, 400, 'project_required', 'A project selection needs a project directory');
    try {
      const target = body.data.scope === 'project' && directory ? { scope: 'project', directory } as const : { scope: 'global' } as const;
      await selections.remove({ ...target, name: req.params.name });
    } catch (cause) {
      return fail(res, hasProperties(cause) && cause.code === 'PROTECTED_SELECTION_INVALID' ? 400 : 500, 'selection_not_saved', 'The selection could not be removed');
    }
    const subject = await agentSubject.push();
    void selectionMirror?.push();
    return res.json({ selections: await selections.read(directory), agentAccessUpdated: subject.ok });
  });

  app.get('/api/protected-mcp/projects', supported, async (_req, res) => {
    try {
      const { global } = await selections.read();
      const projects = await Promise.all((await listProjectDirectories()).map(async (directory) => {
        try { return { directory, servers: (await selections.read(directory)).project }; }
        catch { return { directory, servers: null }; }
      }));
      return res.json({ global, projects });
    } catch { return fail(res, 500, 'selections_unreadable', 'The protected MCP selections could not be read'); }
  });

  const refuseUse = async (use: z.infer<typeof useSchema>) => {
    const projects = await listProjectDirectories();
    if (use.directories.some((directory) => !projects.includes(directory))) return { status: 400, code: 'invalid_directory', message: 'Project directory is not registered' };
    if (use.everywhere) {
      const shared = await ordinaryNames(null);
      if (!shared) return { status: 500, code: 'ordinary_mcp_unreadable', message: 'The MCP configuration could not be read' };
      if (shared.has(use.name)) return { status: 409, code: 'name_in_use', message: `An MCP server named "${use.name}" already exists in every project` };
    }
    const targets = use.everywhere ? projects : use.directories;
    const names = await Promise.all(targets.map(ordinaryNames));
    const taken = targets.find((_directory, index) => names[index]?.has(use.name));
    return taken ? { status: 409, code: 'name_in_use', message: `An MCP server named "${use.name}" already exists in ${taken}` } : null;
  };
  const applyUse = async (connection: string, use: z.infer<typeof useSchema>) =>
    selections.use({ ...use, connection, projects: await listProjectDirectories() });
  const useFailure = (cause: unknown) => {
    const code = hasProperties(cause) ? cause.code : undefined;
    if (code === 'selection_name_in_use') return { status: 409, code, message: 'Another connection already uses this name in every project' };
    return { status: code === 'PROTECTED_SELECTION_CAPACITY' ? 413 : code === 'PROTECTED_SELECTION_INVALID' ? 400 : 500, code: 'selection_not_saved', message: 'The selection could not be saved' };
  };

  app.put<unknown, { id: string }>('/api/protected-mcp/connections/:id/use', supported, jsonBody, async (req, res) => {
    const body = useSchema.safeParse(req.body);
    if (!body.success) return fail(res, 400, 'invalid_request', 'name, everywhere and directories are required');
    const answer = await ask(res, { type: 'get', id: req.params.id });
    if (!answer) return;
    const refusal = await refuseUse(body.data);
    if (refusal) return fail(res, refusal.status, refusal.code, refusal.message);
    let applied: Awaited<ReturnType<typeof applyUse>>;
    try { applied = await applyUse(req.params.id, body.data); }
    catch (cause) {
      const { status, code, message } = useFailure(cause);
      return fail(res, status, code, message);
    }
    const subject = await agentSubject.push();
    void selectionMirror?.push();
    return res.json({ agentAccessUpdated: subject.ok, selectionsNotUpdated: applied.notUpdated });
  });

  app.get<unknown, { id: string }>('/api/protected-mcp/connections/:id', supported, async (req, res) => {
    const answer = await ask(res, { type: 'get', id: req.params.id });
    if (answer) res.json({ connection: answer.connection });
  });
  app.post('/api/protected-mcp/connections', supported, jsonBody, async (req, res) => {
    const body = createSchema.safeParse(req.body);
    if (!body.success) return fail(res, 400, 'invalid_request', 'definition and use are required');
    const { directory, error } = await resolveOptionalProjectDirectory(req);
    if (error) return fail(res, 400, 'invalid_directory', error);
    const { definition, secrets, use } = body.data;
    if ('scope' in use) {
      if (use.scope === 'project' && !directory) return fail(res, 400, 'project_required', 'A project selection needs a project directory');
      const ordinary = directory ? await ordinaryNames(directory) : new Set();
      if (!ordinary) return fail(res, 500, 'ordinary_mcp_unreadable', 'The MCP configuration could not be read');
      if (ordinary.has(definition.name)) return fail(res, 409, 'name_in_use', 'An MCP server already uses this name here');
      try {
        if (Object.hasOwn((await selections.read(directory))[use.scope] ?? {}, definition.name)) return fail(res, 409, 'selection_name_in_use', 'A selection already uses this name');
      } catch { return fail(res, 500, 'selections_unreadable', 'The protected MCP selections could not be read'); }
    } else {
      const refusal = await refuseUse(use);
      if (refusal) return fail(res, refusal.status, refusal.code, refusal.message);
    }
    const answer = await ask(res, { type: 'apply', operation: { kind: 'create', definition, secrets } });
    if (!answer) return;
    const connection = answer.connection;
    if (!connection) return fail(res, 502, 'invalid_response', 'The protected MCP service did not return the new connection');
    try {
      if ('scope' in use) {
        const target = use.scope === 'project' && directory ? { scope: 'project', directory } as const : { scope: 'global' } as const;
        await selections.set({ ...target, name: definition.name, connection: connection.id });
      } else {
        await applyUse(connection.id, use);
      }
    } catch (cause) {
      const rollback = await admin({ type: 'apply', operation: { kind: 'remove', id: connection.id, expectedRevision: connection.revision } });
      const { status, code, message } = useFailure(cause);
      return res.status(status).json({ code, error: message, connectionRemoved: rollback.ok });
    }
    const subject = await agentSubject.push();
    void selectionMirror?.push();
    return res.status(201).json({ connection, selections: await selections.read(directory), agentAccessUpdated: subject.ok });
  });
  for (const { method, suffix, schema } of [
    { method: 'put', suffix: '', schema: updateSchema.transform((fields) => ({ kind: 'update' as const, ...fields })) },
    { method: 'put', suffix: '/enabled', schema: enabledSchema.transform((fields) => ({ kind: 'set-enabled' as const, ...fields })) },
    { method: 'post', suffix: '/revoke', schema: revisionSchema.transform((fields) => ({ kind: 'revoke-credentials' as const, ...fields })) },
    { method: 'delete', suffix: '', schema: revisionSchema.transform((fields) => ({ kind: 'remove' as const, ...fields })) },
  ] as const) app[method]<unknown, { id: string }>(`/api/protected-mcp/connections/:id${suffix}`, supported, jsonBody, async (req, res) => {
    const body = schema.safeParse(req.body);
    if (!body.success) return fail(res, 400, 'invalid_request', 'The connection change is invalid');
    const { kind } = body.data;
    const result = await admin({ type: 'apply', operation: { id: req.params.id, ...body.data } });
    const alreadyRemoved = kind === 'remove' && !result.ok && result.status === 404 && result.code === 'connection_not_found';
    if (!result.ok && !alreadyRemoved) return fail(res, result.status, result.code, result.message);
    if (kind !== 'remove' && result.ok) return res.json({ connection: result.answer.connection });
    try {
      const cleanup = await selections.removeConnection(req.params.id);
      return res.json({ removed: true, selectionsRemoved: cleanup.removed, selectionsNotUpdated: cleanup.notUpdated });
    } catch {
      return res.json({ removed: true, selectionsRemoved: [], selectionsNotUpdated: ['mcp-protected'] });
    } finally {
      void agentSubject.push();
      void selectionMirror?.push();
    }
  });
  registerProtectedMcpSignInRoutes(app, { supported, jsonBody, admin, ask });
}
