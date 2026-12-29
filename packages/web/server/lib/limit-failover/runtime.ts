import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { classifyLimitFailure, DEFAULT_EXHAUSTION_MS, LIMIT_ERROR_TYPES, modelFamilyOf, reportSchema, parseModelSetting } from './policy.js';
import { toClaudeUsage, withoutLapsedWindows } from '../quota/providers/claude/transforms.js';
import { createSessionAccountStore } from './session-accounts.js';
import { familyWindowPercent } from './account-usage-selection.js';
import {
  USAGE_PROVIDER_ID,
  providerAccountPutSchema,
  querySchema,
  requestAccountBodySchema,
  sessionAccountBodySchema,
  sessionAccountPutSchema,
  usageReportSchema,
} from './account-schemas.js';
import { MANAGED_ACCOUNT_HELPERS, createManagedAccountSetupCode } from './managed-account-hooks.js';
import type { FailoverModel, LimitFailure, LimitReport, LimitScope } from './policy.js';
import type { Application, ExpressFactory, Request } from '../shared/http-contracts.js';

export type LimitFailoverAnnouncement = {
  kind: 'account';
  sessionId: string;
  providerId: string;
  fromAccount: string | null;
  toAccount: string;
  borrowed: boolean;
} | {
  kind: 'model';
  sessionId: string;
  providerId: string;
  modelId: string;
  toProviderId: string;
  toModelId: string;
};

export type LimitFailoverDecision =
  | { action: 'none'; exhausted?: true }
  | { action: 'retry'; resigned?: true }
  | { action: 'fail' }
  | { action: 'wait'; delay: number }
  | { action: 'use-credential'; credentialID: string; resetAt: number; ticket: string }
  | { action: 'switch-model'; model: FailoverModel; ticket: string };

export interface LimitFailoverDependencies {
  fsPromises: typeof import('node:fs/promises');
  path: typeof import('node:path');
  instanceDir: string;
  dataDir?: string | null;
  readSettings: () => Promise<StoredFailoverSettings | null>;
  authorizeRequest: (req: Request) => boolean;
  broadcastUiEvent?: (event: { type: 'openchamber:limit-failover'; properties: LimitFailoverAnnouncement }) => void;
  now?: () => number;
}

export interface StoredFailoverSettings {
  accountSwitchProviders?: unknown;
  fallbackModel?: unknown;
  fallbackVariant?: unknown;
}

const isStoredModelSelection = (value: unknown): value is string => typeof value === 'string';

interface SwitchTicket {
  sessionID: string;
  credentialID: string | null;
  announcement: LimitFailoverAnnouncement | null;
  release: () => void;
}

type SessionPin = NonNullable<Awaited<ReturnType<ReturnType<typeof createSessionAccountStore>['get']>>>;
type AccountUsage = { readonly id: string; readonly label: string; readonly usage: ReturnType<typeof toClaudeUsage> | null };
type UsageSnapshot = { readonly at: number; readonly accounts: readonly AccountUsage[] };

const settleSchema = z.object({ ticket: z.string().min(1), applied: z.boolean(), borrowed: z.boolean().default(false) });

const PLUGIN_ID = 'openchamber-limit-failover';
const ROUTE = '/api/openchamber/limit-failover';

const SWITCH_GRACE_MS = 60_000;
const ACCOUNT_LEASE_MS = 20_000;

/** A named reset further out than this holds the turn too long to wait out. */
const MAX_WAIT_MS = 24 * 60 * 60 * 1000;

/** Retry a little after the named reset, so a clock skew does not hit the closed window. */
const WAIT_SLACK_MS = 15_000;

const PLUGIN_PACKAGE_JSON = `${JSON.stringify({
  name: PLUGIN_ID,
  version: '0.0.0',
  private: true,
  type: 'module',
  exports: { '.': './index.js' },
}, null, 2)}\n`;

// No imports: OpenCode loads the entry from its own directory, where nothing
// is installed. It reaches the server through the callback address and token
// the agent tool runtime puts into the managed child's environment.
export const LIMIT_FAILOVER_PLUGIN_HELPERS = `const LIMIT_ERROR_TYPES = new Set(${JSON.stringify([...LIMIT_ERROR_TYPES])})
const LIMIT_FAILOVER_ROUTE = ${JSON.stringify(ROUTE)}
${MANAGED_ACCOUNT_HELPERS}
const ACCOUNT_LEASE_MS = ${ACCOUNT_LEASE_MS}
// Accounts of the OpenCode Console: its providers reach one gateway over HTTP with the account's secret in a header.
const CONSOLE_INTEGRATION_ID = "opencode"
const GO_PROVIDER_ID = "opencode-go"
const CONSOLE_DEFAULT_SERVER = "https://opencode.ai/console"
const CONSOLE_RETIRED_SERVER = "https://console.opencode.ai"
const CONSOLE_WORKSPACE_HEADER = "x-opencode-org-id"

// Location-scoped reads answer { location, data }.
const failoverAccounts = async (ctx, providerID) => {
  const provider = (await ctx.provider.get({ providerID }).catch(() => undefined))?.data
  const integrationID = provider?.integrationID ?? providerID
  const integration = (await ctx.integration.get({ integrationID }).catch(() => undefined))?.data
  const active = await ctx.integration.connection.active(integrationID).catch(() => undefined)
  // Go keys saved before a Console account took Go over stay under Go's own integration, and open the same gateway.
  const strandedGoKeys = integrationID === CONSOLE_INTEGRATION_ID && providerID === GO_PROVIDER_ID
    ? (await ctx.integration.get({ integrationID: GO_PROVIDER_ID }).catch(() => undefined))?.data?.connections ?? []
    : []
  const connections = [...(integration?.connections ?? []), ...strandedGoKeys].filter((connection) => connection.type === "credential")
  return {
    integrationID,
    active,
    connections,
    credentials: connections.map((connection) => ({ id: connection.id, label: connection.label })),
    activeCredentialID: active?.type === "credential" ? active.id : undefined,
  }
}

// A borrowed account lasts until the active account's limit resets, or until the user makes another one active.
const borrowedAccount = (borrowedAccounts, providerID, activeCredentialID) => {
  const borrowed = borrowedAccounts.get(providerID)
  if (borrowed && borrowed.primaryID === activeCredentialID && borrowed.until > Date.now()) return borrowed
  borrowedAccounts.delete(providerID)
  return undefined
}

// The Console a credential belongs to, as OpenCode's console-access.ts reads it.
const consoleServer = (value) => {
  const server = typeof value.metadata?.server === "string" ? value.metadata.server : CONSOLE_DEFAULT_SERVER
  return server === CONSOLE_RETIRED_SERVER || server.startsWith(CONSOLE_RETIRED_SERVER + "/")
    ? CONSOLE_DEFAULT_SERVER + server.slice(CONSOLE_RETIRED_SERVER.length)
    : server
}

// What a request needs to go out as the borrowed account: each account's secret, and proof that both belong to
// one Console, so a secret never reaches a server its account did not sign in to.
const borrowedSecrets = async (ctx, accounts, credentialID) => {
  const resolve = (connection) => connection && ctx.integration.connection.resolve(connection).catch(() => undefined)
  const [from, to] = await Promise.all([
    resolve(accounts.active),
    resolve(accounts.connections.find((connection) => connection.id === credentialID)),
  ])
  const secret = (value) => (value?.type === "key" ? value.key : value?.type === "oauth" ? value.access : undefined)
  if (!secret(from) || !secret(to) || consoleServer(from) !== consoleServer(to)) return undefined
  const workspace = (value) => (typeof value.metadata?.orgID === "string" && value.metadata.orgID ? value.metadata.orgID : undefined)
  return { from: secret(from), to: secret(to), fromWorkspace: workspace(from), toWorkspace: workspace(to) }
}

// OpenCode builds every request with the active account. This puts the borrowed account's secret where the
// active one's stands in the headers, so the active account never changes.
const borrowCredentials = async (ctx, borrowedAccounts, event) => {
  const providerID = event.model.providerID
  if (!borrowedAccounts.has(providerID)) return
  const accounts = await failoverAccounts(ctx, providerID)
  const borrowed = borrowedAccount(borrowedAccounts, providerID, accounts.activeCredentialID)
  const secrets = borrowed && await borrowedSecrets(ctx, accounts, borrowed.credentialID)
  if (!secrets) return
  for (const [name, value] of [...event.request.headers]) {
    if (value.includes(secrets.from)) event.request.headers.set(name, value.replaceAll(secrets.from, secrets.to))
    // The Console's config pins the active account's workspace in a header, and refuses a credential of another
    // workspace sent with it.
    else if (value === secrets.fromWorkspace) event.request.headers.delete(name)
  }
  // The request names the borrowed account's workspace the way the Console's config would for it: an account
  // signed in to a workspace sends it, and one without (a key belongs to one already) sends none.
  if (secrets.toWorkspace) event.request.headers.set(CONSOLE_WORKSPACE_HEADER, secrets.toWorkspace)
}
`;

export const createLimitFailoverSetupCode = ({ callbackExpr, managed = false }: { readonly callbackExpr: string; readonly managed?: boolean }) => `${managed ? createManagedAccountSetupCode(callbackExpr) : ''}
    // Provider id -> { primaryID, credentialID, until }: the account requests borrow while the active one waits
    // out its limit. Kept with the hooks of this plugin instance, so a reloaded plugin starts without either.
    const borrowedAccounts = new Map()
    const borrowingProviders = new Set()
    // Session id -> the last attempt of a summary whose account no longer is the active one. OpenCode builds a
    // summary once and sends it again as it is, so its later refusals say nothing about the account active by then.
    const outdatedSummaries = new Map()
    const keepOutdatedSummary = (event) => {
      if (event.decision?.retry) outdatedSummaries.set(event.sessionID, event.attempt)
    }
    await ctx.session.hook("retry", async (event) => {
      if (event.agent === "openchamber-private-review") return
      if (!LIMIT_ERROR_TYPES.has(event.error?.type)) return
${managed ? '      const capturedInfo = takeCaptured(event.sessionID)' : ''}
      const summary = event.kind === "compaction"
      if (summary) {
        const lastAttempt = outdatedSummaries.get(event.sessionID)
        outdatedSummaries.delete(event.sessionID)
        // Attempts count up within one summary. A new one starts over.
        if (lastAttempt !== undefined && event.attempt > lastAttempt) {
          keepOutdatedSummary(event)
          return
        }
      }
      const target = (${callbackExpr})
      if (!target) return
      try {
        const sentAt = Date.now()
        const providerID = event.model.providerID
        const accounts = await failoverAccounts(ctx, providerID)
        const borrowed = borrowedAccount(borrowedAccounts, providerID, accounts.activeCredentialID)
        const response = await fetch(target.url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + target.token },
          body: JSON.stringify({
            sessionID: event.sessionID,
            providerID,
            modelID: event.model.id,
            error: {
              type: event.error.type,
              message: event.error.message,
              body: event.error.response?.body,
              retryAfterMs: event.error.retryAfterMs,
            },
            proposed: event.decision,
${managed ? `            ...(capturedInfo ? { captured: capturedInfo } : {}),
            ...(usedCredential.has(event.sessionID) ? { usedCredentialID: usedCredential.get(event.sessionID) } : {}),` : ''}
            credentials: accounts.credentials,
            // The account the failed request went out with.
            activeCredentialID: borrowed?.credentialID ?? accounts.activeCredentialID,
          }),
          signal: AbortSignal.timeout(10_000),
        })
        if (!response.ok) return
        const answer = await response.json()
        if (answer.action === "fail") {
          event.decision = { retry: false }
          return
        }
        if (answer.action === "wait") {
          event.decision = { retry: true, delay: Math.max(0, Math.ceil(answer.delay)) }
          return
        }
        if (answer.action === "retry") {
          // Without a borrow, a Console summary goes out with the active account, so its next refusal still counts.
          // A pinned session's requests are signed again on every attempt, so its summary moves accounts too.
          if (summary && !answer.resigned && accounts.integrationID !== CONSOLE_INTEGRATION_ID) keepOutdatedSummary(event)
          else event.decision = { retry: true, delay: 0 }
          return
        }
        if (answer.action !== "use-credential" && answer.action !== "switch-model") {
          // The borrowed account ran out too and nothing is left to move to. Requests go back to the account the user
          // made active, and this one goes out on it once more, so the turn ends with that account's own error.
          // A short throttle is not running out: the borrow stays, and OpenCode retries it on the same account.
          if (borrowed && answer.exhausted) {
            borrowedAccounts.delete(providerID)
            if (!event.decision?.retry) event.decision = { retry: true, delay: 0 }
          }
          return
        }
        // The server announces a move only once it happened, and holds account
        // writes until it hears the outcome, so it hears it either way.
        const settle = (applied, borrowed = false) => fetch(target.url + "/settle", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + target.token },
          body: JSON.stringify({ ticket: answer.ticket, applied, borrowed }),
          signal: AbortSignal.timeout(10_000),
        }).catch(() => undefined)
        // A Console account is borrowed; any other is made active, under the server's hold on account writes.
        const borrows = answer.action === "use-credential" && accounts.integrationID === CONSOLE_INTEGRATION_ID
        try {
          // An account another writer made active after the report is fresh: retry on it instead.
          const current = await failoverAccounts(ctx, providerID)
          if (current.activeCredentialID !== accounts.activeCredentialID) {
            await settle(false)
            if (summary) keepOutdatedSummary(event)
            else event.decision = { retry: true, delay: 0 }
            return
          }
          if (borrows) {
            if (!await borrowedSecrets(ctx, accounts, answer.credentialID)) throw new Error("account cannot be borrowed")
            if (!borrowingProviders.has(providerID)) {
              await ctx.session.hook("http.request", (request) => borrowCredentials(ctx, borrowedAccounts, request), { providerID })
              borrowingProviders.add(providerID)
            }
            borrowedAccounts.set(providerID, {
              primaryID: accounts.activeCredentialID,
              credentialID: answer.credentialID,
              until: borrowed?.until ?? answer.resetAt,
            })
          } else if (answer.action === "use-credential") {
            // Half the lease is left for the write itself, which the lease must outlast.
            if (Date.now() - sentAt >= ACCOUNT_LEASE_MS / 2) throw new Error("account lease running out")
            await ctx.credential.activate({ credentialID: answer.credentialID })
          } else {
            const session = await ctx.session.get({ sessionID: event.sessionID })
            const info = session?.data ?? session
            const owner = info?.metadata?.openchamber
            if (owner?.poolId || owner?.roundId) {
              await settle(false)
              return
            }
            const own = info?.model
            const sameModel = (a, b) => a.providerID === b.providerID && a.id === b.id
            // An OpenCode that does not name the request kind gets the move below for every request.
            if (event.kind && own && sameModel(own, answer.model)) {
              // Moved while this request was out. A turn sent again runs on the fallback; a summary would not.
              await settle(false)
              if (!summary) event.decision = { retry: true, delay: 0 }
              return
            }
            if (summary && event.sessionModel && !sameModel(event.sessionModel, event.model)) {
              // The summary's own model ran out, not the one the session runs on.
              await settle(false)
              return
            }
            await ctx.session.switchModel({ sessionID: event.sessionID, model: answer.model })
          }
        } catch {
          await settle(false)
          return
        }
        // Of all moves, only a borrowed account reaches a summary: the request hook puts it into every attempt.
        if (!summary || borrows) event.decision = { retry: true, delay: 0 }
        else if (answer.action === "use-credential") keepOutdatedSummary(event)
        await settle(true, borrows)
${managed ? '        void sweepUsage()' : ''}
      } catch {
        // OpenCode's own decision stands when the server cannot be reached.
      }
    })

${managed ? `    return () => {
      clearInterval(sweepTimer)
      clearTimeout(firstSweep)
    }` : ''}`;

const PLUGIN_SOURCE = `${LIMIT_FAILOVER_PLUGIN_HELPERS}
const callback = () => {
  const base = process.env.OPENCHAMBER_AGENT_TOOL_URL
  const token = process.env.OPENCHAMBER_AGENT_TOOL_TOKEN
  if (!base || !token || !URL.canParse(base)) return null
  return { url: new URL(LIMIT_FAILOVER_ROUTE, base).href, token }
}

export default {
  id: ${JSON.stringify(PLUGIN_ID)},
  setup: async (ctx) => {
${createLimitFailoverSetupCode({ callbackExpr: 'callback()', managed: true })}
  },
}
`;

/**
 * Account switching and the fallback model when a provider's usage limit is
 * hit. The managed OpenCode plugin reports limit failures from its `retry`
 * hook, captures Anthropic's own limit headers on every 429, activates a
 * session's pinned account when its turn starts, and sweeps each stored
 * Claude account's plan usage; this runtime decides what happens next from
 * the user's settings, the per-session account pins and the accounts it has
 * seen run out, and tells every client what it switched.
 */
export const createLimitFailoverRuntime = ({
  fsPromises,
  path,
  instanceDir,
  dataDir = null,
  readSettings,
  authorizeRequest,
  broadcastUiEvent = () => {},
  now = Date.now,
}: LimitFailoverDependencies) => {
  const pluginDirectory = path.join(instanceDir, 'limit-failover', PLUGIN_ID);
  const sessionAccounts = createSessionAccountStore({ fsPromises, path, dataDir, now });

  /**
   * Credential id -> family (`*` for the whole account) -> when that limit
   * lifts. A model-scoped window exhausts only its family on the account, so
   * an account out of Fable still serves Opus and Sonnet.
   */
  const exhaustedUntil = new Map<string, Map<string, number>>();

  /** Provider id -> the plugin's last usage sweep: `{ at, accounts }`. */
  const accountUsage = new Map<string, UsageSnapshot>();
  /** Credential id -> when this runtime made it active. */
  const switchedAt = new Map<string, number>();
  /**
   * Credential id -> when a switch from outside the failover made it active
   * (`noteAccountSwitch`: the user's pick in Settings, an extension). Equal to
   * its `switchedAt` while that switch is the latest one.
   */
  const pickedAt = new Map<string, number>();
  /**
   * `session:credential` -> when that session last used its one grace retry
   * on that account, or caused the switch to it. Only entries newer than the
   * account's switch count, so a later switch back gets a fresh grace.
   */
  const settledAt = new Map<string, number>();
  /** Ticket id -> a switch the plugin was told to make and has not reported on yet. */
  const tickets = new Map<string, SwitchTicket & { openedAt: number }>();
  /**
   * Session id -> the account a preferred session moved to after its pin hit
   * a limit. It runs there until the pin's mark lifts for the turn's model.
   */
  const sessionMoves = new Map<string, string>();
  /** Provider id -> the credential the plugin last saw active. */
  const lastActive = new Map<string, string>();

  let accountQueue: Promise<unknown> = Promise.resolve();
  const inAccountQueue = <Result>(run: () => Promise<Result>, holdAfter: (result: Result) => Promise<void> | undefined = () => undefined) => {
    const result = accountQueue.then(run);
    accountQueue = result.then(holdAfter).catch(() => {});
    return result;
  };

  const leases = new Map<string, Promise<void>>();
  const openTicket = (at: number, ticket: Omit<SwitchTicket, 'release'>) => {
    const id = randomUUID();
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = () => {
        clearTimeout(timer);
        leases.delete(id);
        resolve();
      };
      const timer = setTimeout(release, ACCOUNT_LEASE_MS);
      timer.unref?.();
    });
    leases.set(id, held);
    tickets.set(id, { ...ticket, release, openedAt: at });
    return id;
  };

  const forgetOldSettlements = (at: number) => {
    for (const [credentialID, when] of switchedAt) {
      if (when <= at - SWITCH_GRACE_MS) switchedAt.delete(credentialID);
    }
    for (const [credentialID, when] of pickedAt) {
      if (when <= at - SWITCH_GRACE_MS) pickedAt.delete(credentialID);
    }
    for (const [key, when] of settledAt) {
      if (when <= at - SWITCH_GRACE_MS) settledAt.delete(key);
    }
    for (const [id, ticket] of tickets) {
      if (ticket.openedAt > at - SWITCH_GRACE_MS) continue;
      ticket.release();
      tickets.delete(id);
    }
  };

  const materializePlugin = async (targetDir = instanceDir) => {
    const directory = path.join(targetDir, 'limit-failover', PLUGIN_ID);
    await fsPromises.mkdir(directory, { recursive: true });
    await fsPromises.writeFile(path.join(directory, 'package.json'), PLUGIN_PACKAGE_JSON, { mode: 0o600 });
    await fsPromises.writeFile(path.join(directory, 'index.js'), PLUGIN_SOURCE, { mode: 0o600 });
    return directory;
  };

  const markExhausted = (credentialID: string, scope: LimitScope, until: number) => {
    const family = scope.kind === 'account' ? '*' : scope.family;
    let families = exhaustedUntil.get(credentialID);
    if (families === undefined) {
      families = new Map();
      exhaustedUntil.set(credentialID, families);
    }
    families.set(family, Math.max(families.get(family) ?? 0, until));
  };

  /** The credential's live exhaustion marks, as the account list serves them. */
  const exhaustionOf = (credentialID: string, at: number) => {
    const families = exhaustedUntil.get(credentialID);
    if (families === undefined) return [];
    const live = [];
    for (const [family, until] of families) {
      if (until > at) live.push({ family, until });
      else families.delete(family);
    }
    if (families.size === 0) exhaustedUntil.delete(credentialID);
    return live;
  };

  const isExhaustedFor = (credentialID: string, families: readonly string[], at: number) => (
    exhaustionOf(credentialID, at).some((mark) => mark.family === '*' || families.includes(mark.family))
  );

  const usageSnapshot = (providerID: string) => accountUsage.get(providerID) ?? null;

  /**
   * The next account after the active one, in the provider's own order, that
   * has not run out for the failing model's family. With no stored account
   * active (an environment key, or the active one could not be read) every
   * stored account is a candidate. A usage sweep reorders the free accounts
   * by the family's weekly window: the fullest account goes last.
   */
  const nextCredential = (report: LimitReport, at: number) => {
    const { credentials, activeCredentialID } = report;
    const family = modelFamilyOf(report.modelID);
    const families = family === null ? [] : [family];
    const start = credentials.findIndex((credential) => credential.id === activeCredentialID);
    const order = start === -1
      ? credentials
      : [...credentials.slice(start + 1), ...credentials.slice(0, start)];
    const free = order.filter((candidate) => !isExhaustedFor(candidate.id, families, at));
    const snapshot = usageSnapshot(report.providerID);
    if (snapshot === null || family === null) return free[0] ?? null;
    const percentOf = (candidate: LimitReport['credentials'][number]) => {
      const account = snapshot.accounts.find((entry) => entry.id === candidate.id);
      return account ? familyWindowPercent(account.usage, family) : null;
    };
    return free
      .map((candidate, index) => ({ candidate, index, percent: percentOf(candidate) }))
      .sort((a, b) => {
        const left = a.percent ?? Number.POSITIVE_INFINITY;
        const right = b.percent ?? Number.POSITIVE_INFINITY;
        return left !== right ? left - right : a.index - b.index;
      })
      .map((entry) => entry.candidate)[0] ?? null;
  };

  /**
   * The session's pin for the reporting provider, or null when the session
   * follows the global settings or pinned another provider.
   */
  const pinFor = async (report: LimitReport) => {
    const entry = await sessionAccounts.get(report.sessionID);
    return entry !== null && entry.providerID === report.providerID ? entry : null;
  };

  /**
   * What the plugin should do about one reported failure:
   * `use-credential`, `switch-model`, `retry` (the active account changed
   * after this request went out), `fail` (a fixed session on its own account:
   * the turn ends with the error instead of moving) or `none`.
   */
  const decideNow = async (report: LimitReport): Promise<LimitFailoverDecision> => {
    const at = now();
    const failure = classifyLimitFailure(report, at);
    if (!failure) return { action: 'none' };

    forgetOldSettlements(at);
    const active = report.activeCredentialID;
    // An unreadable pin file must not look like "no pin": a fixed session would
    // be switched and the next save would overwrite the file. Decide nothing.
    const pin = await pinFor(report).catch(() => 'unreadable' as const);
    if (pin === 'unreadable') return { action: 'none' };
    const family = failure.scope.kind === 'model' ? failure.scope.family : modelFamilyOf(report.modelID);
    const families = family ? [family] : [];

    const settings = await Promise.resolve(readSettings()).catch(() => null);
    if (pin !== null) return decideForPin(report, pin, failure, families, settings, at);

    if (active) {
      const key = `${report.sessionID}:${active}`;
      const switched = switchedAt.get(active);
      // A grace retry covers a request sent before a switch, not a repeat on an
      // account already out for this model: that one is marked and decided.
      // An account picked from outside the failover still gets its one retry:
      // the pick is newer than the mark.
      const picked = switched !== undefined && pickedAt.get(active) === switched;
      const alreadyOut = !picked && isExhaustedFor(active, families, at);
      if (!alreadyOut && switched !== undefined && !((settledAt.get(key) ?? -Infinity) >= switched)) {
        settledAt.set(key, at);
        return { action: 'retry' };
      }
      markExhausted(active, failure.scope, failure.resetAt);
    }

    if (switchesAccounts(settings, report.providerID)) {
      const next = nextCredential(report, at);
      if (next) {
        settledAt.set(`${report.sessionID}:${next.id}`, at);
        if (switchedAt.has(next.id)) {
          const ticket = openTicket(at, { sessionID: report.sessionID, credentialID: null, announcement: null });
          return { action: 'use-credential', credentialID: next.id, resetAt: failure.resetAt, ticket };
        }
        switchedAt.set(next.id, at);
        const ticket = openTicket(at, {
          sessionID: report.sessionID,
          credentialID: next.id,
          announcement: {
            kind: 'account',
            sessionId: report.sessionID,
            providerId: report.providerID,
            fromAccount: report.credentials.find((credential) => credential.id === active)?.label ?? null,
            toAccount: next.label,
            borrowed: false,
          },
        });
        return { action: 'use-credential', credentialID: next.id, resetAt: failure.resetAt, ticket };
      }
    }

    return fallbackOrWait(report, failure, settings, at);
  };

  const switchesAccounts = (settings: StoredFailoverSettings | null, providerID: string) => (
    Array.isArray(settings?.accountSwitchProviders) && settings.accountSwitchProviders.includes(providerID)
  );

  /**
   * A pinned session's failure. Its request went out on its own account (the
   * plugin says which), so there is no grace retry and the active credential,
   * which other sessions run on, never changes. Fixed: the turn ends, or waits
   * out a named reset. Preferred: the session alone moves to the account with
   * the most room and returns to its pin once the pin's mark lifts.
   */
  const decideForPin = (report: LimitReport, pin: SessionPin, failure: LimitFailure, families: readonly string[], settings: StoredFailoverSettings | null, at: number): LimitFailoverDecision => {
    const used = report.usedCredentialID ?? report.activeCredentialID;
    if (used) markExhausted(used, failure.scope, failure.resetAt);
    // The request ran elsewhere while the session's account is free (the pin's
    // mark lifted, or the plugin could not sign with it): the next attempt goes
    // out on that account. Once a minute, so one that cannot sign does not retry forever.
    const pinned = !isExhaustedFor(pin.credentialID, families, at);
    const assigned = pinned || pin.mode === 'fixed' ? pin.credentialID : sessionMoves.get(report.sessionID);
    if (assigned !== undefined && used !== assigned && !isExhaustedFor(assigned, families, at)) {
      const backToAssigned = `${report.sessionID}:${assigned}:assigned`;
      if (!settledAt.has(backToAssigned)) {
        settledAt.set(backToAssigned, at);
        if (pinned) sessionMoves.delete(report.sessionID);
        return { action: 'retry', resigned: true };
      }
      // The retry went out elsewhere again: that account cannot take this session's
      // requests (no token to sign with). A pin counts as out, so the session moves.
      if (pinned) markExhausted(assigned, { kind: 'account' }, at + DEFAULT_EXHAUSTION_MS);
    }
    if (pin.mode === 'fixed') return waitForReset(failure, at) ?? { action: 'fail' };

    // An account that could not take them is skipped by this session only: others may still use it.
    const credentials = report.credentials.filter(({ id }) => id === used || !settledAt.has(`${report.sessionID}:${id}:assigned`));
    const next = nextCredential({ ...report, credentials, activeCredentialID: used }, at);
    if (next && next.id !== used) {
      sessionMoves.set(report.sessionID, next.id);
      broadcastUiEvent({
        type: 'openchamber:limit-failover',
        properties: {
          kind: 'account',
          sessionId: report.sessionID,
          providerId: report.providerID,
          fromAccount: report.credentials.find((credential) => credential.id === used)?.label ?? null,
          toAccount: next.label,
          borrowed: true,
        },
      });
      return { action: 'retry', resigned: true };
    }
    return fallbackOrWait(report, failure, settings, at);
  };

  /** The fallback model when one is set, else a wait for a named reset. */
  const fallbackOrWait = (report: LimitReport, failure: LimitFailure, settings: StoredFailoverSettings | null, at: number): LimitFailoverDecision => {
    const fallback = parseModelSetting(
      isStoredModelSelection(settings?.fallbackModel) ? settings.fallbackModel : undefined,
      isStoredModelSelection(settings?.fallbackVariant) ? settings.fallbackVariant : undefined,
    );
    if (fallback && !(fallback.providerID === report.providerID && fallback.id === report.modelID)) {
      const ticket = openTicket(at, {
        sessionID: report.sessionID,
        credentialID: null,
        announcement: {
          kind: 'model',
          sessionId: report.sessionID,
          providerId: report.providerID,
          modelId: report.modelID,
          toProviderId: fallback.providerID,
          toModelId: fallback.id,
        },
      });
      return { action: 'switch-model', model: fallback, ticket };
    }
    return waitForReset(failure, at) ?? { action: 'none', exhausted: true };
  };

  /** Retry once the named reset lifts, when nothing else can move the turn. */
  const waitForReset = (failure: LimitFailure, at: number): Extract<LimitFailoverDecision, { action: 'wait' }> | null => {
    if (!failure.named) return null;
    const delay = failure.resetAt - at + WAIT_SLACK_MS;
    if (delay <= WAIT_SLACK_MS || delay > MAX_WAIT_MS) return null;
    return { action: 'wait', delay };
  };

  const settle = (ticketID: string, applied: boolean, borrowed = false) => {
    const ticket = tickets.get(ticketID);
    if (!ticket) return false;
    tickets.delete(ticketID);
    ticket.release();
    if (applied) {
      if (ticket.announcement) {
        // A borrowed account leaves the active one as it was.
        if (ticket.credentialID && !borrowed) lastActive.set(ticket.announcement.providerId, ticket.credentialID);
        const announcement = ticket.announcement.kind === 'account' ? { ...ticket.announcement, borrowed } : ticket.announcement;
        broadcastUiEvent({ type: 'openchamber:limit-failover', properties: announcement });
      }
    } else if (ticket.credentialID && switchedAt.get(ticket.credentialID) === ticket.openedAt) {
      switchedAt.delete(ticket.credentialID);
      settledAt.delete(`${ticket.sessionID}:${ticket.credentialID}`);
    }
    return true;
  };

  const decide = (report: LimitReport) => inAccountQueue(
    () => decideNow(report),
    (decision) => ('ticket' in decision ? leases.get(decision.ticket) : undefined),
  );

  const withAccountWrite = <Result>(run: () => Promise<Result>) => inAccountQueue(run);

  const noteAccountSwitch = (credentialID: string) => {
    const at = now();
    forgetOldSettlements(at);
    switchedAt.set(credentialID, at);
    pickedAt.set(credentialID, at);
  };

  // The account list the UI reads: the plugin's last usage sweep merged with
  // the live exhaustion marks. Marks of accounts the sweep has not seen carry
  // no usage; the UI joins them with its own credential list by id.
  const publicAccounts = (providerID: string) => {
    const at = now();
    const snapshot = usageSnapshot(providerID);
    const byId = new Map((snapshot?.accounts ?? []).map((account) => [account.id, account]));
    for (const credentialID of exhaustedUntil.keys()) {
      if (!byId.has(credentialID)) byId.set(credentialID, { id: credentialID, label: credentialID, usage: null });
    }
    return {
      providerID,
      usageAt: snapshot === null ? null : snapshot.at,
      accounts: [...byId.values()].map((account) => ({
        id: account.id,
        label: account.label,
        usage: account.usage ?? null,
        exhausted: exhaustionOf(account.id, at).map((mark) => ({ scope: mark.family, resetAt: mark.until })),
      })),
    };
  };

  /**
   * The account a session's request goes out on, or null for the active one.
   * A pin of another provider does not apply. Fixed stays on its pin even out
   * of limit, so the failure ends the turn; preferred runs on the account it
   * moved to until the pin is free again for the request's model.
   */
  const accountFor = async (sessionID: string, providerID: string, modelID: string | undefined) => {
    const pin = await sessionAccounts.get(sessionID);
    if (pin === null || pin.providerID !== providerID) return { credentialID: null, strict: false };
    if (pin.mode === 'fixed') return { credentialID: pin.credentialID, strict: true };
    const family = modelID ? modelFamilyOf(modelID) : null;
    const families = family ? [family] : [];
    const at = now();
    const moved = sessionMoves.get(sessionID);
    if (moved === undefined || !isExhaustedFor(pin.credentialID, families, at)) {
      sessionMoves.delete(sessionID);
      return { credentialID: pin.credentialID, strict: false };
    }
    return { credentialID: moved, strict: false };
  };

  const registerRoutes = (app: Application, express: Pick<ExpressFactory, 'json'>) => {
    // The plugin's request hook: which account this request goes out on. An
    // unreadable pin file answers an error, and the plugin sends the request
    // on the active account.
    app.post(`${ROUTE}/request-account`, express.json({ limit: '4kb' }), async (req, res) => {
      if (!authorizeRequest(req)) return res.status(401).json({ error: 'Unauthorized' });
      const body = requestAccountBodySchema.safeParse(req.body);
      if (!body.success) return res.status(400).json({ error: 'Invalid request account query' });
      const { sessionID, providerID, modelID, activeCredentialID } = body.data;
      if (activeCredentialID !== undefined) lastActive.set(providerID, activeCredentialID);
      try {
        return res.json(await accountFor(sessionID, providerID, modelID));
      } catch {
        return res.status(500).json({ error: 'Stored session accounts are unreadable' });
      }
    });
    app.post(ROUTE, express.json({ limit: '256kb' }), async (req, res) => {
      if (!authorizeRequest(req)) return res.status(401).json({ error: 'Unauthorized' });
      const report = reportSchema.safeParse(req.body);
      if (!report.success) return res.status(400).json({ error: 'Invalid limit report' });
      const decision = await decide(report.data);
      if (res.destroyed) {
        if ('ticket' in decision) settle(decision.ticket, false);
        return;
      }
      return res.json(decision);
    });
    app.post(`${ROUTE}/settle`, express.json({ limit: '16kb' }), (req, res) => {
      if (!authorizeRequest(req)) return res.status(401).json({ error: 'Unauthorized' });
      const outcome = settleSchema.safeParse(req.body);
      if (!outcome.success) return res.status(400).json({ error: 'Invalid outcome' });
      return res.json({ settled: settle(outcome.data.ticket, outcome.data.applied, outcome.data.borrowed) });
    });

    // The plugin's prompt hook: whether a session following the global
    // settings starts its turn by returning the provider to its preferred
    // account. A pinned session never changes the active credential: its
    // requests carry their own account. Answering `activate` records a switch
    // like the failover's own, so a report that raced the activation gets one
    // grace retry instead of blaming the account it just made active.
    app.post(`${ROUTE}/session-account`, express.json({ limit: '4kb' }), async (req, res) => {
      if (!authorizeRequest(req)) return res.status(401).json({ error: 'Unauthorized' });
      const body = sessionAccountBodySchema.safeParse(req.body);
      if (!body.success) return res.status(400).json({ error: 'Invalid session account request' });
      const { sessionID, providerID, activeCredentialID } = body.data;
      if (providerID === undefined) return res.json({ activate: null });
      const settings = await Promise.resolve(readSettings()).catch(() => null);
      if (!switchesAccounts(settings, providerID)) return res.json({ activate: null });
      const [pin, preferred] = await Promise.all([
        sessionAccounts.get(sessionID),
        sessionAccounts.getPreferred(providerID),
      ]).catch(() => [null, null]);
      if (preferred === null || (pin !== null && pin.providerID === providerID)) return res.json({ activate: null });
      if (activeCredentialID === preferred.credentialID) return res.json({ activate: null });
      // Skip it while any of its limits is out: activating it for a model it
      // still serves would put sessions on another family back on a spent
      // window, and the failover would move them away again on every turn.
      if (exhaustionOf(preferred.credentialID, now()).length > 0) return res.json({ activate: null });
      noteAccountSwitch(preferred.credentialID);
      return res.json({ activate: preferred.credentialID });
    });

    // The plugin's usage sweep: the raw Anthropic payloads, one per stored
    // account, transformed here so the plugin stays a reporter.
    app.post(`${ROUTE}/usage`, express.json({ limit: '512kb' }), (req, res) => {
      if (!authorizeRequest(req)) return res.status(401).json({ error: 'Unauthorized' });
      const body = usageReportSchema.safeParse(req.body);
      if (!body.success) return res.status(400).json({ error: 'Invalid usage report' });
      const at = now();
      const previous = new Map((usageSnapshot(body.data.providerID)?.accounts ?? []).map((account) => [account.id, account.usage]));
      const kept = (id: string) => { const usage = previous.get(id); return usage ? withoutLapsedWindows(usage, at) : null; };
      accountUsage.set(body.data.providerID, {
        at,
        accounts: body.data.accounts.map((account) => ({
          id: account.id,
          label: account.label || account.id,
          usage: account.usage === null ? kept(account.id) : toClaudeUsage(account.usage),
        })),
      });
      return res.json({ stored: true });
    });
  };

  // The account list and the per-session pin, read by the UI. Registered after
  // the API auth guard, unlike the plugin routes above, which carry their own
  // token check and answer before that guard.
  const registerUiRoutes = (app: Application, express: Pick<ExpressFactory, 'json'>) => {
    app.get(`${ROUTE}/accounts`, (req, res) => {
      const query = querySchema.safeParse(req.query);
      const providerID = query.success ? query.data.providerID ?? '' : '';
      if (providerID !== USAGE_PROVIDER_ID) return res.json({ providerID, usageAt: null, accounts: [] });
      return res.json(publicAccounts(providerID));
    });
    app.get(`${ROUTE}/session-account`, (req, res) => {
      const query = querySchema.safeParse(req.query);
      const sessionID = query.success ? query.data.sessionID ?? '' : '';
      if (!sessionID) return res.status(400).json({ error: 'Missing sessionID' });
      const { providerID, modelID } = query.success ? query.data : {};
      sessionAccounts.get(sessionID)
        // `account`: the one the session's next request on that provider and
        // model goes out on, as far as this server has seen the active one.
        .then(async (entry) => {
          const account = providerID
            ? (await accountFor(sessionID, providerID, modelID)).credentialID ?? lastActive.get(providerID) ?? null
            : null;
          res.json({ config: entry, account });
        })
        .catch(() => res.status(500).json({ error: 'Stored session accounts are unreadable' }));
    });
    app.get(`${ROUTE}/provider-account`, (req, res) => {
      const query = querySchema.safeParse(req.query);
      const providerID = query.success ? query.data.providerID ?? '' : '';
      if (!providerID) return res.status(400).json({ error: 'Missing providerID' });
      sessionAccounts.getPreferred(providerID)
        .then((entry) => res.json({ config: entry }))
        .catch(() => res.status(500).json({ error: 'Stored session accounts are unreadable' }));
    });
    app.put(`${ROUTE}/provider-account`, express.json({ limit: '4kb' }), async (req, res) => {
      const body = providerAccountPutSchema.safeParse(req.body);
      if (!body.success) return res.status(400).json({ error: 'Invalid provider account' });
      try {
        return res.json({ config: await sessionAccounts.setPreferred(body.data.providerID, body.data.credentialID) });
      } catch (error) {
        return res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to store the provider account' });
      }
    });
    app.put(`${ROUTE}/session-account`, express.json({ limit: '4kb' }), async (req, res) => {
      const body = sessionAccountPutSchema.safeParse(req.body);
      if (!body.success) return res.status(400).json({ error: 'Invalid session account' });
      const { sessionID, providerID, mode, credentialID } = body.data;
      try {
        if (mode === 'global') {
          await sessionAccounts.clear(sessionID);
          return res.json({ config: null });
        }
        if (credentialID === undefined) {
          return res.status(400).json({ error: 'credentialID is required unless mode is global' });
        }
        return res.json({ config: await sessionAccounts.set({ sessionID, providerID, mode, credentialID }) });
      } catch (error) {
        return res.status(500).json({ error: error instanceof Error ? error.message : 'Failed to store the session account' });
      }
    });
  };

  return { pluginDirectory, materializePlugin, decide, settle, withAccountWrite, noteAccountSwitch, registerRoutes, registerUiRoutes };
};
