import { AGENT_SCOPE, getFolderConfigPaths, getJsonWriteTarget, readConfigLayer, readConfigLayers, writeConfig, type OpenCodeConfigLayer } from './config-files.js';
import { normalizePermissionRules, readGlobalPermissionRules } from './config-v2.js';
import { createLocalMcpStore } from './mcp-local.js';
import { actionMatches, type PermissionRule } from './permission-rules.js';

type Effect = PermissionRule['effect'];
type Effects = ReadonlyMap<string, Effect>;

const ruleFor = (rules: readonly PermissionRule[], action: string) =>
  rules.findLast((rule) => rule.resource === '*' && actionMatches(action, rule.action));

const effectOf = (rules: readonly PermissionRule[], action: string): Effect => ruleFor(rules, action)?.effect ?? 'allow';

const ruleOf = ([action, effect]: readonly [string, Effect]): PermissionRule => ({ action, resource: '*', effect });

const rulesAround = (directory: string | null) => {
  const { userConfig, userOverrideConfig, customConfig, paths } = readConfigLayers(directory);
  const shared = [userConfig, userOverrideConfig, customConfig].flatMap(readGlobalPermissionRules);
  const project = getFolderConfigPaths(directory).flatMap((file) => readGlobalPermissionRules(readConfigLayer(file).config));
  return paths.customPath ? { below: [...shared, ...project], above: [] } : { below: shared, above: project };
};

const writeRules = (config: OpenCodeConfigLayer, file: string, effects: Effects, below: readonly PermissionRule[]) => {
  const before = JSON.stringify(config.permissions);
  const kept = normalizePermissionRules(config.permissions).filter((rule) => rule.resource !== '*' || !effects.has(rule.action));
  const others = [...below, ...readGlobalPermissionRules({ ...config, permissions: kept })];
  const added = [...effects].filter(([action, effect]) => effectOf(others, action) !== effect).map(ruleOf);
  const permissions = [...kept, ...added].map(({ action, resource, effect }) => ({ action, resource, effect }));
  if (permissions.length) config.permissions = permissions;
  else delete config.permissions;
  if (JSON.stringify(config.permissions) !== before) writeConfig(config, file);
};

const writeSharedEffects = (effects: Effects) => {
  const layers = readConfigLayers(null);
  const target = getJsonWriteTarget(layers, AGENT_SCOPE.USER);
  const { userOverrideConfig, paths: { customPath, userOverridePath } } = layers;
  const overriding = customPath ? [] : readGlobalPermissionRules(userOverrideConfig);
  const overridden = new Map([...effects].filter(([action]) => ruleFor(overriding, action)));
  const own = new Map([...effects].filter(([action]) => !overridden.has(action)));
  if (own.size) writeRules(target.config, target.path, own, []);
  if (overridden.size && userOverridePath) writeRules(userOverrideConfig, userOverridePath, overridden, readGlobalPermissionRules(target.config));
};

export const createMcpToolPermissions = ({ dataDir }: { readonly dataDir: string }) => {
  const local = createLocalMcpStore({ dataDir });
  return {
    read(actions: readonly string[], directory: string | null) {
      const { below, above } = rulesAround(directory);
      const own = directory ? Object.entries(local.read(directory).permissions).map(ruleOf) : [];
      return new Map(actions.map((action) => [action, effectOf([...below, ...own, ...above], action)]));
    },
    async write(effects: Effects, directory: string | null) {
      if (!directory) return writeSharedEffects(effects);
      const { below } = rulesAround(directory);
      await local.setPermissions(new Map([...effects].map(([action, effect]) => [action, effectOf(below, action) === effect ? null : effect])), directory);
    },
  };
};
