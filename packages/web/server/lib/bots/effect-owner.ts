import { createHash } from 'node:crypto';
import os from 'node:os';
import { botEffectSchema } from './schema.js';
import type { z } from 'zod';
import type { BotEffect, BotOwner } from './schema.js';

type Json = z.output<ReturnType<typeof z.json>>;
type Receipt = Extract<BotEffect, { state: 'succeeded' }>['receipt'];
export type BotEffectOutcome =
  | { readonly state: 'succeeded'; readonly result: unknown }
  | { readonly state: 'refused' | 'outcome-unknown'; readonly code?: unknown };
type EffectReconciler = {
  readonly reconcile: (request: Json) => Promise<BotEffectOutcome>;
};
type EffectExecutors = EffectReconciler & (
  | { readonly execute: (request: Json) => Promise<Receipt>; readonly executePrepared?: undefined }
  | { readonly execute?: ((request: Json) => Promise<Receipt>) | undefined; readonly executePrepared: (request: Json, claimDispatch: () => Promise<void>) => Promise<Receipt> }
);
type EffectIdentity<OwnerKey> = Readonly<Pick<BotEffect, 'key' | 'kind' | 'authority'>> & { readonly ownerKey: OwnerKey };
export type BotEffectOperation = Readonly<Pick<BotEffect, 'key' | 'kind' | 'authority'>> & EffectExecutors & {
  readonly request: unknown;
  readonly beforeDispatch?: (() => Promise<void>) | undefined;
};
type EffectRun<OwnerKey> = BotEffectOperation & { readonly ownerKey: OwnerKey };

export type BotEffectPersistence<OwnerKey> = {
  readonly readEffects: (ownerKey: OwnerKey) => Promise<readonly BotEffect[] | undefined>;
  readonly mutateEffects: (ownerKey: OwnerKey, change: (effects: readonly BotEffect[]) => readonly BotEffect[]) => Promise<readonly BotEffect[]>;
  readonly readDescriptor: (ownerKey: OwnerKey, key: string) => Promise<Json | undefined>;
  readonly writeDescriptor: (ownerKey: OwnerKey, key: string, request: Json) => Promise<void>;
};
type EffectRunnerOptions<OwnerKey> = {
  readonly persistence: BotEffectPersistence<OwnerKey>;
  readonly now?: (() => number) | undefined;
  readonly owner?: BotOwner | undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && (typeof value === 'object' || typeof value === 'function');

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (isRecord(value) && !(value instanceof Function)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
};
export const botInputDigest = (input: unknown) => createHash('sha256').update(JSON.stringify(canonical(input))).digest('hex');

class BotEffectBlocked extends Error {
  readonly code: string;
  readonly key: string;
  readonly state: BotEffect['state'] | undefined;
  readonly status: number;
  constructor(code: string, key: string, state: BotEffect['state'] | undefined) {
    super(`Bot operation ${key} requires attention: ${code}`);
    this.code = code; this.key = key; this.state = state; this.status = 409;
  }
}

export const createBotEffectRunner = <OwnerKey>({ persistence, now = Date.now, owner = { pid: process.pid, host: os.hostname() } }: EffectRunnerOptions<OwnerKey>) => {
  const settle = async (ownerKey: OwnerKey, effect: BotEffect, result: BotEffectOutcome): Promise<Receipt> => {
    const fields = { key: effect.key, kind: effect.kind, inputDigest: effect.inputDigest, authority: effect.authority, createdAt: effect.createdAt, updatedAt: now() };
    const next = botEffectSchema.parse(result.state === 'succeeded'
      ? { ...fields, state: 'succeeded', receipt: result.result }
      : { ...fields, state: result.state, code: result.code ?? 'BOT_OUTCOME_UNKNOWN' });
    await persistence.mutateEffects(ownerKey, (effects) => effects.map((entry) => entry.key === effect.key ? next : entry));
    if (next.state !== 'succeeded') throw new BotEffectBlocked('code' in next ? next.code : 'BOT_OUTCOME_UNKNOWN', next.key, next.state);
    return next.receipt;
  };
  const reconcileEffect = async (scope: Readonly<Pick<EffectIdentity<OwnerKey>, 'ownerKey'>> & EffectReconciler, effect: BotEffect, request: Json) => {
    let result: BotEffectOutcome;
    try { result = await scope.reconcile(request); }
    catch { result = { state: 'outcome-unknown', code: 'BOT_RECONCILIATION_UNAVAILABLE' }; }
    if (effect.state === 'outcome-unknown' && result.state === 'outcome-unknown') throw new BotEffectBlocked(effect.code, effect.key, effect.state);
    return settle(scope.ownerKey, effect, result);
  };
  const run = async ({ ownerKey, key, kind, authority, request: rawRequest, execute, executePrepared, reconcile, beforeDispatch }: EffectRun<OwnerKey>): Promise<Receipt> => {
    const request: Json = JSON.parse(JSON.stringify(rawRequest));
    const inputDigest = botInputDigest(request);
    let effects = await persistence.readEffects(ownerKey);
    if (!effects) throw new Error('Bot item not found');
    let effect = effects.find((entry) => entry.key === key);
    if (!effect) {
      await persistence.writeDescriptor(ownerKey, key, request);
      const timestamp = now();
      const prepared = botEffectSchema.parse({ key, kind, inputDigest, authority, createdAt: timestamp, updatedAt: timestamp, state: 'prepared' });
      effects = await persistence.mutateEffects(ownerKey, (current) => [...current, prepared]);
      effect = effects.find((entry) => entry.key === key);
    } else if (effect.inputDigest !== inputDigest || botInputDigest(effect.authority) !== botInputDigest(authority)) {
      throw new BotEffectBlocked('BOT_EFFECT_AUTHORITY_CHANGED', key, effect.state);
    }
    if (!effect) throw new TypeError('Prepared bot effect was not committed');
    if (effect.state === 'succeeded') return effect.receipt;
    if (effect.state === 'refused') throw new BotEffectBlocked(effect.code, key, effect.state);
    if (effect.state === 'dispatching' || effect.state === 'outcome-unknown') {
      return reconcileEffect({ ownerKey, reconcile }, effect, request);
    }
    if (beforeDispatch) {
      try { await beforeDispatch(); }
      catch (failure) {
        if (isRecord(failure) && failure.state === 'refused') return settle(ownerKey, effect, { state: 'refused', code: failure.code });
        throw failure;
      }
    }
    let claimed = false;
    const claimDispatch = async () => {
      if (claimed) return;
      let acquired = false;
      const latest = await persistence.mutateEffects(ownerKey, (current) => current.map((entry) => {
        if (entry.key !== key || entry.state !== 'prepared') return entry;
        acquired = true;
        return { ...entry, state: 'dispatching', owner, updatedAt: now() };
      }));
      if (!acquired) throw new BotEffectBlocked('BOT_EFFECT_NOT_PREPARED', key, latest.find((entry) => entry.key === key)?.state);
      claimed = true;
    };
    let receipt;
    try {
      if (executePrepared) receipt = await executePrepared(request, claimDispatch);
      else { await claimDispatch(); receipt = await execute(request); }
      await claimDispatch();
    }
    catch (error) {
      if (!claimed) throw error;
      const state = isRecord(error) && error.state === 'refused' ? 'refused' : 'outcome-unknown';
      const code = isRecord(error) && 'code' in error ? error.code ?? 'BOT_DISPATCH_OUTCOME_UNKNOWN' : 'BOT_DISPATCH_OUTCOME_UNKNOWN';
      return settle(ownerKey, effect, { state, code });
    }
    return settle(ownerKey, effect, { state: 'succeeded', result: receipt });
  };
  const recover = async ({ ownerKey, key, reconcile }: Readonly<Pick<EffectIdentity<OwnerKey>, 'ownerKey' | 'key'>> & EffectReconciler) => {
    const effects = await persistence.readEffects(ownerKey);
    const effect = effects?.find((entry) => entry.key === key);
    if (!effect) throw new Error('Bot effect not found');
    const request = await persistence.readDescriptor(ownerKey, key);
    if (request === undefined) throw new BotEffectBlocked('BOT_EFFECT_REQUEST_MISSING', key, effect.state);
    if (effect.inputDigest !== botInputDigest(request)) throw new BotEffectBlocked('BOT_EFFECT_AUTHORITY_CHANGED', key, effect.state);
    if (effect.state === 'succeeded') return effect.receipt;
    if (effect.state === 'refused') throw new BotEffectBlocked(effect.code, key, effect.state);
    if (effect.state === 'prepared') throw new BotEffectBlocked('BOT_EFFECT_NOT_DISPATCHED', key, effect.state);
    return reconcileEffect({ ownerKey, reconcile }, effect, request);
  };
  return { run, recover };
};
