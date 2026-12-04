import path from 'node:path';
import { createHash } from 'node:crypto';
import { isRecord } from './host-inputs.js';
import type { BotMainAllocation, BotMainSession } from '../bots/main-sessions.js';

export type ReadyBotMain = {
  readonly state: 'ready';
  readonly capture: BotMainAllocation & { readonly session: BotMainSession };
};
export type BotMainMigration = {
  readonly version: 1;
  readonly record: ReadyBotMain;
  readonly directoryDigest: string;
  readonly destination: string;
  readonly copy: { readonly database: string; readonly tree: string };
};
const only = (actual: readonly string[], keys: readonly string[]) => actual.every((key) => keys.includes(key));
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 100_000;
const directory = (value: unknown): value is string => text(value) && value.length <= 4096
  && path.isAbsolute(value) && path.resolve(value) === value
  && Array.from(value).every((character) => character.charCodeAt(0) > 31 && character.charCodeAt(0) !== 127);
const digest = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function isReadyBotMain(value: unknown): value is ReadyBotMain {
  if (!isRecord(value) || !only(Object.keys(value), ['state', 'capture']) || value['state'] !== 'ready' || !isRecord(value['capture'])) return false;
  const capture = value['capture'];
  if (!only(Object.keys(capture), ['botId', 'session', 'selection', 'title']) || !text(capture['botId']) || capture['botId'].length > 256
    || !text(capture['title']) || !isRecord(capture['session']) || !isRecord(capture['selection'])) return false;
  const session = capture['session'];
  const selection = capture['selection'];
  return only(Object.keys(session), ['sessionId', 'createdAt', 'directory']) && typeof session['sessionId'] === 'string'
    && /^ses_[A-Za-z0-9]{1,128}$/.test(session['sessionId']) && directory(session['directory'])
    && typeof session['createdAt'] === 'number' && Number.isSafeInteger(session['createdAt']) && session['createdAt'] >= 0
    && only(Object.keys(selection), ['providerID', 'modelID', 'agent', 'variant']) && text(selection['providerID']) && text(selection['modelID'])
    && (selection['agent'] === undefined || text(selection['agent'])) && (selection['variant'] === undefined || text(selection['variant']));
}
export const botMainDirectoryDigest = (value: string) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const botMainMigrationKey = (botId: string) => createHash('sha256').update(JSON.stringify({ botId })).digest('hex');
export function isBotMainMigration(value: unknown): value is BotMainMigration {
  return isRecord(value) && only(Object.keys(value), ['version', 'record', 'directoryDigest', 'destination', 'copy'])
    && value['version'] === 1 && isReadyBotMain(value['record']) && digest(value['directoryDigest'])
    && value['directoryDigest'] === botMainDirectoryDigest(value['record'].capture.session.directory)
    && directory(value['destination']) && value['destination'] !== value['record'].capture.session.directory
    && isRecord(value['copy']) && only(Object.keys(value['copy']), ['database', 'tree']) && digest(value['copy']['database']) && digest(value['copy']['tree']);
}
