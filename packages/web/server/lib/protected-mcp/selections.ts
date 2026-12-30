import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ensureLocalMcpDirectory, writeLocalMcpFile } from '../opencode/mcp-local-files.js';
import { createLocalMcpReader } from '../opencode/mcp-local-reader.js';
import { hasProperties, isBoolean, isPlainObject, isString } from '../shared/guards.js';
import { withSourceControlFileLock } from '../source-control/file-lock.js';
import { protectedSelectionReader } from './selections-reader.js';
import { assertSelectionMirrorWriteFits, projectIdentitySchema, selectionDocumentName } from './selection-mirror-documents.js';

type SelectionServers = ReturnType<ReturnType<typeof protectedSelectionReader>['readDocument']>['servers'];
type SelectionScope =
  | { readonly scope: 'global'; readonly directory?: string | null | undefined }
  | { readonly scope: 'project'; readonly directory: string };
type SelectionDocument = { readonly file: string; readonly identity: string | null };
type SelectionName = { readonly name: string };
type SelectionInput = SelectionScope & SelectionName & { readonly connection: unknown; readonly disabled?: boolean };
type SelectionUse = SelectionName & {
  readonly connection: string;
  readonly everywhere: boolean;
  readonly directories: readonly string[];
  readonly projects: readonly string[];
};
type SelectionStoreOptions = {
  readonly dataDir: string;
  readonly resolveProjectIdentity?: ((directory: string) => string | Promise<string>) | undefined;
  readonly enforceMirrorCapacity?: boolean;
};

/**
 * Which protected connections OpenCode starts, for every project or for one.
 * A selection holds an MCP name and a connection id. The front door pushes
 * their enabled union to the service's shared agent subject after route writes.
 */
export function createProtectedSelectionStore({ dataDir, resolveProjectIdentity, enforceMirrorCapacity = false }: SelectionStoreOptions) {
  const local = createLocalMcpReader(dataDir);
  const reader = protectedSelectionReader(dataDir, { fs, path, isBoolean, isPlainObject, isString });
  const globalFile = path.join(dataDir, 'mcp-protected', 'global.json');
  const resolveRemoteTarget = async (directory: string) => {
    const identity = projectIdentitySchema.parse(await resolveProjectIdentity?.(directory));
    return { global: globalFile, project: path.join(path.dirname(globalFile), selectionDocumentName({ identity })), identity };
  };

  const resolveTarget = async (directory: string) =>
    resolveProjectIdentity ? resolveRemoteTarget(directory) : reader.resolve(local.resolve(directory));

  const read = (directory?: string | null) => {
    if (!directory) {
      const global = reader.readDocument(globalFile, null).servers;
      const effective = Object.fromEntries(Object.entries(global).filter(([, entry]) => !entry.disabled));
      return { global, project: null, effective };
    }
    if (resolveProjectIdentity) return resolveRemoteTarget(directory).then((target) => reader.readTarget(target));
    return reader.readTarget(reader.resolve(local.resolve(directory)));
  };

  const writeDocument = (file: string, identity: string | null, servers: SelectionServers) => {
    const document = identity === null ? { version: 1, servers } : { version: 1, identity, servers };
    return writeLocalMcpFile(file, `${JSON.stringify(document, null, 2)}\n`);
  };

  const globalDocument = { file: globalFile, identity: null };
  const documentOf = async ({ scope, directory }: SelectionScope): Promise<SelectionDocument> => {
    if (scope === 'global') return globalDocument;
    const { project: file, identity } = await resolveTarget(directory);
    return { file, identity };
  };

  const mutate = async ({ file, identity }: SelectionDocument, change: (servers: SelectionServers) => void) => {
    await ensureLocalMcpDirectory(path.dirname(file));
    const commit = () => withSourceControlFileLock(`${file}.lock`, async () => {
      const { servers } = reader.readDocument(file, identity);
      const before = JSON.stringify(servers);
      change(servers);
      if (JSON.stringify(servers) === before) return;
      if (enforceMirrorCapacity) {
        await assertSelectionMirrorWriteFits(dataDir, identity === null ? { version: 1, servers } : { version: 1, identity, servers });
      }
      await writeDocument(file, identity, servers);
    });
    return enforceMirrorCapacity
      ? withSourceControlFileLock(path.join(dataDir, 'mcp-protected-capacity.lock'), commit)
      : commit();
  };

  return {
    read,
    async use({ name, connection, everywhere, directories, projects }: SelectionUse) {
      reader.validateName(name);
      const entry = reader.parseEntry({ connection });
      const shared = reader.readDocument(globalFile, null).servers[name];
      const taken = shared !== undefined && shared.connection !== connection;
      if (everywhere && taken) throw Object.assign(new Error('Another connection uses this name in every project'), { code: 'selection_name_in_use' });
      const chosen = new Map<string, SelectionDocument>();
      for (const directory of everywhere ? [] : directories) {
        const document = await documentOf({ scope: 'project', directory });
        chosen.set(document.file, document);
      }
      const notUpdated: string[] = [];
      const others = new Map<string, { readonly document: SelectionDocument; readonly directory: string }>();
      for (const directory of projects) {
        try {
          const document = await documentOf({ scope: 'project', directory });
          if (!chosen.has(document.file)) others.set(document.file, { document, directory });
        } catch (error) {
          if (!hasProperties(error) || error.code !== 'ENOENT') notUpdated.push(directory);
        }
      }
      const written: (() => Promise<void>)[] = [];
      const put = async (document: SelectionDocument, next: typeof entry | null) => {
        let previous: typeof entry | undefined;
        const store = (value: typeof entry | null | undefined) => mutate(document, (servers) => {
          previous = servers[name];
          if (value) servers[name] = value;
          else delete servers[name];
        });
        await store(next);
        const restored = previous;
        written.push(() => store(restored));
      };
      try {
        if (everywhere) await put(globalDocument, entry);
        for (const document of chosen.values()) await put(document, entry);
        if (!everywhere && shared && !taken) await put(globalDocument, null);
      } catch (error) {
        for (const restore of written.reverse()) {
          try { await restore(); }
          catch { console.warn('[protected-mcp] selection_not_restored'); }
        }
        throw error;
      }
      for (const { document, directory } of others.values()) {
        try {
          await mutate(document, (servers) => {
            const current = servers[name];
            if (current?.connection === connection || (current?.disabled && !taken)) delete servers[name];
          });
        } catch { notUpdated.push(directory); }
      }
      return { notUpdated };
    },
    async set(input: SelectionInput) {
      const { name, connection, disabled = false } = input;
      reader.validateName(name);
      const entry = reader.parseEntry(disabled ? { connection, disabled: true } : { connection });
      await mutate(await documentOf(input), (servers) => {
        servers[name] = entry;
      });
    },
    async remove(input: SelectionScope & SelectionName) {
      const { name } = input;
      reader.validateName(name);
      await mutate(await documentOf(input), (servers) => {
        delete servers[name];
      });
    },
    async removeConnection(connectionId: string) {
      const removed: string[] = [];
      const notUpdated: string[] = [];
      const directory = path.dirname(globalFile);
      let files: string[];
      try { files = await fs.promises.readdir(directory); }
      catch (error) { if (hasProperties(error) && error.code === 'ENOENT') return { removed, notUpdated }; throw error; }
      for (const name of files.sort().filter((name) => name === 'global.json' || /^project-[0-9a-f]{64}\.json$/.test(name))) {
        const file = path.join(directory, name);
        try {
          await withSourceControlFileLock(`${file}.lock`, async () => {
            const identity = name === 'global.json' ? null : z.object({ identity: z.string().min(1) }).parse(JSON.parse(await fs.promises.readFile(file, 'utf8'))).identity;
            const { servers } = reader.readDocument(file, identity);
            const names = Object.entries(servers).filter(([, entry]) => entry.connection === connectionId).map(([key]) => key);
            if (names.length === 0) return;
            for (const key of names) delete servers[key];
            await writeDocument(file, identity, servers);
            removed.push(name);
          });
        } catch { notUpdated.push(name); }
      }
      return { removed, notUpdated };
    },
  };
}
