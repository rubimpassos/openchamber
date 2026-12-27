import fs from 'node:fs/promises';
import path from 'node:path';
import { isOwnerHomeExecutable, pickAgentSettings } from '../agent-server/settings-mirror.js';
import { readOptionalText } from './host-files.js';
import { hasCode } from './host-inputs.js';
import type { JsonValue } from './host-inputs.js';
import { copyEntry, isMigrationObject, missing, readOwned, writeSplitJson } from './migration-copy.js';
import type { MigrationContext, MigrationFile } from './migration-types.js';

export async function migrateSettings(context: MigrationContext, say: (message: string) => void): Promise<JsonValue> {
  const { source, frontData, agentData, owner, root, system, dryRun } = context;
  const from = path.join(source, 'settings.json');
  const front = path.join(frontData, 'settings.json');
  const mirror = path.join(agentData, 'settings.json');
  const existing = await fs.lstat(front).catch(missing);
  const frontText = existing?.isFile() ? await readOptionalText(front) : null;
  const sourceEntry = await fs.lstat(from).catch(missing);
  const sourceText = frontText === null && sourceEntry ? await readOwned(from, owner, source) : null;
  const settings: JsonValue = JSON.parse((frontText ?? sourceText) || '{}');
  const executableScope = { ownerHome: owner.home, root };
  const { opencodeBinary, ...remainingSettings } = isMigrationObject(settings) ? settings : {};
  const dropBinary = isOwnerHomeExecutable(opencodeBinary, executableScope);
  const portable = dropBinary ? remainingSettings : settings;
  if (!existing && dropBinary) {
    // The front door cannot resolve aliases into the human's private home after ProtectHome.
    await writeSplitJson(context, { source: from, target: front, value: portable, account: 'front', kind: 'front-door' });
  } else if (sourceEntry) {
    await copyEntry(context, { source: from, target: front, account: 'front', kind: 'front-door' });
  }
  if (dropBinary) say('Dropped opencodeBinary from migrated agent settings: executable is in the human home');
  const mirrorRecord: MigrationFile = {
    source: from, target: mirror, class: 'agent-settings', status: dryRun ? 'planned' : 'existing',
    ...(dropBinary ? { code: 'owner_home_executable_dropped' } : {}),
  };
  context.manifest.files.push(mirrorRecord);
  if (!context.dryRun) {
    try {
      await fs.writeFile(mirror, `${JSON.stringify(pickAgentSettings(portable), null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      await system.chown(mirror, context.agent.uid, context.agent.gid);
      mirrorRecord.status = 'copied';
    } catch (error) { if (!hasCode(error, 'EEXIST')) throw error; }
  }
  return portable;
}
