import { isRecord } from '../shared/object-guards.js';
import type { createBotWorkGoalLifecycle } from '../bots/work-goal-lifecycle.js';
import type { BotWorkGoalProjection } from '../bots/work-goal-owner.js';
import type { NamedSpaceSessionList, SpaceSessionRecord } from './space-sessions.js';
import type { SpaceEventSourcesOptions, SpaceSessionMetadataProjection } from './space-events.js';
import type { JsonObject, JsonValue } from '../event-stream/contracts.js';

type ProjectChildMetadata = ReturnType<typeof createBotWorkGoalLifecycle>['projectChildMetadata'];
export type SpaceSessionGoalProjectionMarker = 'projected' | 'unavailable' | 'revoked';
export type ProjectSpaceSessionListGoal = (
  input: Pick<Parameters<ProjectChildMetadata>[0], 'source' | 'metadata' | 'publish'>,
) => ReturnType<ProjectChildMetadata>;

type ProjectionFields<Value> = {
  readonly metadata: Value;
  readonly openchamberGoalProjection?: SpaceSessionGoalProjectionMarker;
};
export function spaceSessionGoalProjection(metadata: JsonValue | undefined, result: BotWorkGoalProjection<JsonValue | undefined>): ProjectionFields<JsonValue | undefined>;
export function spaceSessionGoalProjection(metadata: unknown, result: BotWorkGoalProjection<unknown>): ProjectionFields<unknown>;
export function spaceSessionGoalProjection(metadata: unknown, result: BotWorkGoalProjection<unknown>): ProjectionFields<unknown> {
  switch (result.kind) {
    case 'ordinary': return { metadata };
    case 'projected': return { metadata: result.metadata, openchamberGoalProjection: 'projected' };
    case 'unavailable': {
      let kept = metadata;
      if (isRecord(metadata) && isRecord(metadata.openchamber)) {
        const { goal: _goal, ...namespace } = metadata.openchamber;
        kept = { ...metadata, openchamber: namespace };
      }
      switch (result.code) {
        case 'BOT_PROJECT_ACCESS_REQUIRED':
        case 'BOT_DEFINITION_REQUIRED':
        case 'BOT_WORK_GOAL_PROJECT_REGISTRATION_CHANGED':
          return { metadata: kept, openchamberGoalProjection: 'revoked' };
        case 'BOT_WORK_GOAL_READ_SCOPE_MISMATCH':
        case 'BOT_WORK_GOAL_METADATA_INVALID':
        case 'BOT_WORK_GOAL_READ_UNAVAILABLE':
          return { metadata: kept, openchamberGoalProjection: 'unavailable' };
        default: return result.code satisfies never;
      }
    }
    default: return result satisfies never;
  }
}

export function withoutChildGoalProjection<Value extends object>(value: Value) {
  if (!('openchamberGoalProjection' in value)) return value;
  const { openchamberGoalProjection: _projection, ...kept } = value;
  return kept;
}

const readProjection = async (input: Parameters<ProjectSpaceSessionListGoal>[0], project: ProjectSpaceSessionListGoal) => {
  try { return await project(input); }
  catch { return { kind: 'unavailable', code: 'BOT_WORK_GOAL_READ_UNAVAILABLE' } as const; }
};

/** Project reply snapshots without changing the accepted child index. */
export async function projectSpaceSessionListGoals(lists: NamedSpaceSessionList[], project: ProjectSpaceSessionListGoal) {
  const projected: NamedSpaceSessionList[] = [];
  for (const list of lists) {
    const records: SpaceSessionRecord[] = [];
    for (const record of list.records) {
      const result = await readProjection({
        source: { sessionId: record.id, spaceId: list.spaceId, directory: record.location.directory },
        metadata: record.metadata,
      }, project);
      const clean = withoutChildGoalProjection(record);
      const fields = spaceSessionGoalProjection(record.metadata, result);
      records.push(fields.openchamberGoalProjection ? { ...clean, ...fields } : clean);
    }
    projected.push({ ...list, records });
  }
  return projected;
}

/** Successful publication stays inside projectChildMetadata's lifecycle lock. */
export async function projectSpaceSessionEventGoal(input: SpaceSessionMetadataProjection, project: ProjectSpaceSessionListGoal) {
  const result = await readProjection({ source: input.source, metadata: input.metadata,
    publish: (metadata) => {
      const fields = spaceSessionGoalProjection(input.metadata, { kind: 'projected', metadata });
      input.publish(fields.metadata, fields.openchamberGoalProjection);
    } }, project);
  switch (result.kind) {
    case 'projected': return;
    case 'ordinary':
    case 'unavailable': {
      const fields = spaceSessionGoalProjection(input.metadata, result);
      input.publish(fields.metadata, fields.openchamberGoalProjection);
      return;
    }
    default: return result satisfies never;
  }
}

/** One accepted event owns publication until its awaited projector settles. */
export function publishSpaceSessionMetadata(input: {
  readonly payload: JsonObject;
  readonly data: JsonObject;
  readonly source: SpaceSessionMetadataProjection['source'];
  readonly isCurrent: () => boolean;
  readonly inject: (payload: JsonValue) => void;
}, project: NonNullable<SpaceEventSourcesOptions['projectSessionMetadata']>) {
  let publishing = true;
  let published = false;
  const publish: SpaceSessionMetadataProjection['publish'] = (metadata, marker) => {
    if (!publishing || published || !input.isCurrent()) return;
    published = true;
    input.inject({ ...withoutChildGoalProjection(input.payload), data: {
      ...withoutChildGoalProjection(input.data), metadata,
      ...(marker ? { openchamberGoalProjection: marker } : {}),
    } });
  };
  const unavailable = () => {
    const fields = spaceSessionGoalProjection(input.data.metadata, { kind: 'unavailable', code: 'BOT_WORK_GOAL_READ_UNAVAILABLE' });
    publish(fields.metadata, fields.openchamberGoalProjection);
  };
  try {
    const pending = project({ source: input.source, metadata: input.data.metadata, publish });
    if (pending) return pending.catch(unavailable).finally(() => { publishing = false; });
  } catch { unavailable(); }
  publishing = false;
}
