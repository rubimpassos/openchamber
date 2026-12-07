import fs from 'node:fs/promises';
import { isSessionNotFoundError } from '@opencode/client';
import { digestMutationInput } from '../source-control/mutation-executor.js';
import { botBoundaryError } from '../agent-server/bot-service-contract.js';
import type { BotServiceInput } from '../agent-server/bot-service-contract.js';
import { hasCode } from '../host-install/host-inputs.js';
import type { createBotExecutionOwner } from './agent-execution-owner.js';
import type { createBotMainExecutionAccess } from './agent-execution-main.js';

export function createBotMainRelocation(owner: ReturnType<typeof createBotExecutionOwner>,
  access: ReturnType<typeof createBotMainExecutionAccess>) {
  const { deps } = owner;
  const { records, keyFor, lookup, authorize, refuse, execution, prepare } = access;
  return async ({ directoryDigest, migration, purpose, ...request }: BotServiceInput<'main-adopt'>) => {
    if (!migration) return refuse();
    const destination = execution.locate(request.capture);
    const source = migration.record.capture.session.directory;
    if (migration.directoryDigest !== directoryDigest || destination.session.directory !== migration.destination
      || digestMutationInput(migration.record.capture) !== digestMutationInput({ ...request.capture,
        session: { ...request.capture.session, directory: source } })) return refuse();
    const isArchived = deps.isSessionArchived;
    if (!isArchived) throw botBoundaryError('BOT_MAIN_ARCHIVE_UNAVAILABLE', 503);
    const project = await authorize(request);
    return records.own(keyFor(request), async () => {
      const previous = await lookup(request.capture.session.sessionId);
      if (previous && (digestMutationInput(previous.request) !== digestMutationInput(request)
        || previous.projectDirectory !== project.path || previous.directory !== migration.destination
        || digestMutationInput(previous.migration ?? null) !== digestMutationInput(migration))) return refuse();
      if (previous?.state === 'allocating') throw botBoundaryError('BOT_MAIN_RETAINED_NOT_READY', 409);
      const inspect = async () => {
        try {
          const info = await execution.inspect(request.capture, migration.destination);
          if (info.archived || await isArchived(request.capture.session.sessionId)) {
            throw botBoundaryError('BOT_MAIN_SESSION_ARCHIVED', 409);
          }
          return info;
        } catch (error) {
          if (isSessionNotFoundError(error) && error.sessionID === request.capture.session.sessionId) {
            throw botBoundaryError('BOT_MAIN_RETAINED_SESSION_MISSING', 409);
          }
          throw error;
        }
      };
      const info = await inspect();
      const arrived = info.directory === migration.destination;
      if (arrived ? !previous : info.directory !== source || previous?.state === 'ready') return refuse();
      if (!arrived) {
        try {
          await fs.stat(source);
          throw botBoundaryError('BOT_MAIN_RETAINED_SOURCE_AVAILABLE', 409);
        } catch (error) {
          if (!hasCode(error, 'ENOENT') && !hasCode(error, 'EACCES')) throw error;
        }
        const target = await fs.stat(migration.destination);
        if (!target.isDirectory()) throw botBoundaryError('BOT_MAIN_RETAINED_DIRECTORY_UNSUPPORTED', 409);
        if ((await authorize(request)).path !== project.path) return refuse();
        if (!previous) await records.write(keyFor(request), { request, projectDirectory: project.path,
          directory: migration.destination, migration, state: 'relocating' });
        await deps.clientFor(migration.destination).session.move({
          sessionID: request.capture.session.sessionId, directory: migration.destination,
        });
      }
      if (previous?.state === 'ready') await records.write(keyFor(request), { ...previous, purpose });
      const session = await prepare(destination, purpose);
      const verified = await inspect();
      if (verified.directory !== migration.destination || (await authorize(request)).path !== project.path) return refuse();
      await records.write(keyFor(request), {
        request, projectDirectory: project.path, directory: migration.destination, migration, state: 'ready', purpose,
      });
      return session;
    });
  };
}
