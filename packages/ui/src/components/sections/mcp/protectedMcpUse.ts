import type { ProtectedMcpStatus, ProtectedProjects, ProtectedUseRequest } from './protectedMcp';

export type McpUse = Pick<ProtectedUseRequest, 'everywhere' | 'directories'>;

type ProtectedConnectionUse = ProtectedUseRequest & {
  readonly except: readonly string[];
  readonly others: readonly string[];
  readonly taken: boolean;
};

export const connectionUse = ({ global, projects }: ProtectedProjects, name: string, id: string): ProtectedConnectionUse => {
  const shared = global[name];
  const everywhere = shared?.connection === id && !shared.disabled;
  const own = projects.flatMap(({ directory, servers }) => servers?.[name] ? [{ directory, entry: servers[name] }] : []);
  const reached = own.filter(({ entry }) => entry.connection === id && !entry.disabled);
  const others = own.filter(({ entry }) => entry.connection !== id && !entry.disabled);
  const directoriesOf = (entries: typeof own) => entries.map(({ directory }) => directory);
  return {
    name,
    everywhere,
    directories: directoriesOf(reached),
    except: everywhere ? directoriesOf(own.filter((entry) => !reached.includes(entry))) : [],
    others: directoriesOf(others),
    taken: shared !== undefined && shared.connection !== id,
  };
};

export const usedInProject = (use: ProtectedConnectionUse, directory: string): boolean =>
  use.directories.includes(directory) || (use.everywhere && !use.except.includes(directory));

export const liveSelection = (
  status: ProtectedMcpStatus | null, projects: ProtectedProjects | null, uses: readonly ProtectedConnectionUse[], id: string | null, open: string | null,
) => {
  const here = Object.entries(status?.selections?.effective ?? {}).filter(([, { connection, disabled }]) => connection === id && !disabled);
  const elsewhere = here.length ? undefined
    : projects?.projects.find(({ directory }) => uses.some((use) => usedInProject(use, directory)))?.directory;
  if (elsewhere === undefined) return { directory: open, names: here.map(([name]) => name) };
  return { directory: elsewhere, names: uses.filter((use) => usedInProject(use, elsewhere)).map(({ name }) => name) };
};
