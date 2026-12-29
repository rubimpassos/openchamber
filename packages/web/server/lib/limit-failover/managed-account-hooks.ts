import { USAGE_URL } from './account-schemas.js';

export const MANAGED_ACCOUNT_HELPERS = `const USAGE_URL = ${JSON.stringify(USAGE_URL)}

// What Anthropic's anthropic-ratelimit-unified-* headers say about a 429: the
// account's rejected status, the reset epoch and the window that rejected.
const captureHeaders = (response) => {
  const status = response.headers.get("anthropic-ratelimit-unified-status")
  if (!status) return undefined
  const reset = Number(response.headers.get("anthropic-ratelimit-unified-reset"))
  const resetAt = Number.isFinite(reset) && reset > 0 ? (reset < 1e10 ? reset * 1000 : reset) : undefined
  const claim = response.headers.get("anthropic-ratelimit-unified-representative-claim")
  return { status, ...(resetAt !== undefined ? { resetAt } : {}), ...(claim ? { claim } : {}) }
}`;

export const createManagedAccountSetupCode = (callbackExpr: string) => `
    // The 429 headers a session hit last, consumed by the retry report that
    // follows it; a report without them decides as before.
    const captured = new Map()
    const rememberCaptured = (sessionID, info) => {
      captured.set(sessionID, { info, at: Date.now() })
      if (captured.size > 100) captured.delete(captured.keys().next().value)
    }
    const takeCaptured = (sessionID) => {
      const entry = captured.get(sessionID)
      if (!entry) return undefined
      captured.delete(sessionID)
      return Date.now() - entry.at <= 60_000 ? entry.info : undefined
    }

    await ctx.session.hook("http.response", async (event) => {
      if (event.model.providerID !== "anthropic" || event.response.status !== 429) return
      const info = captureHeaders(event.response)
      if (info && info.resetAt !== undefined) rememberCaptured(event.sessionID, info)
    })

    // The account the last request of each pinned session went out on, for
    // the failure report that may follow it.
    const usedCredential = new Map()
    const rememberUsed = (sessionID, credentialID) => {
      usedCredential.delete(sessionID)
      if (credentialID === undefined) return
      usedCredential.set(sessionID, credentialID)
      if (usedCredential.size > 200) usedCredential.delete(usedCredential.keys().next().value)
    }

    // Sessions the server last named a fixed account for: when the server
    // cannot be asked, their requests still never go out on another account.
    const fixedSessions = new Set()
    const FIXED_UNSIGNED = "The account this session is fixed to cannot sign this request. Sign in to it again in Settings, Providers."

    // A pinned session's request goes out on its own account. The Claude
    // sign-in plugin signs every request with the active credential before
    // this hook runs (it loads from the global config, this one from
    // OpenChamber's), so only the token is swapped, on the same request object
    // the sign-in plugin keeps for its response transforms.
    await ctx.session.hook("http.request", async (event) => {
      rememberUsed(event.sessionID, undefined)
      const target = (${callbackExpr})
      if (!target) return
      let answer
      let stored
      try {
        stored = await failoverAccounts(ctx, event.model.providerID)
        const response = await fetch(target.url + "/request-account", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + target.token },
          body: JSON.stringify({
            sessionID: event.sessionID,
            providerID: event.model.providerID,
            modelID: event.model.id,
            activeCredentialID: stored.activeCredentialID,
          }),
          signal: AbortSignal.timeout(10_000),
        })
        if (!response.ok) throw new Error("request-account " + response.status)
        answer = await response.json()
      } catch {
        if (fixedSessions.has(event.sessionID)) throw new Error(FIXED_UNSIGNED)
        // The request goes out on the active account.
        return
      }
      if (answer?.strict === true) fixedSessions.add(event.sessionID)
      else fixedSessions.delete(event.sessionID)
      if (typeof answer?.credentialID !== "string" || answer.credentialID === stored.activeCredentialID) return
      // Only a request the sign-in plugin signed with an OAuth token can take
      // another account's token.
      const authorization = event.request.headers.get("authorization")
      const connection = stored.connections.find((candidate) => candidate.id === answer.credentialID)
      const value = connection && authorization?.startsWith("Bearer ")
        ? await ctx.integration.connection.resolve(connection).catch(() => undefined)
        : undefined
      if (value?.type === "oauth" && typeof value.access === "string" && value.access.length > 0) {
        event.request.headers.set("authorization", "Bearer " + value.access)
        rememberUsed(event.sessionID, answer.credentialID)
        return
      }
      // A fixed session never runs on another account: without its own token
      // the request does not go out.
      if (answer.strict === true) throw new Error(FIXED_UNSIGNED)
    }, { providerID: "anthropic" })

    // A session following the global settings starts its turn on the
    // provider's preferred account once that account's limit lifted.
    await ctx.session.hook("prompt", async (event) => {
      const target = (${callbackExpr})
      if (!target) return
      try {
        // The turn's model and the credential active before this turn, so the
        // server can refuse an account that is out for this model and can tell
        // a real switch from a turn that was already on it.
        const session = await ctx.session.get?.({ sessionID: event.sessionID })?.catch(() => undefined)
        const model = session?.data?.model ?? session?.model
        const activeCredentialID = model?.providerID
          ? (await failoverAccounts(ctx, model.providerID).catch(() => undefined))?.activeCredentialID
          : undefined
        const response = await fetch(target.url + "/session-account", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + target.token },
          body: JSON.stringify({ sessionID: event.sessionID, providerID: model?.providerID, modelID: model?.id, activeCredentialID }),
          signal: AbortSignal.timeout(10_000),
        })
        if (!response.ok) return
        const answer = await response.json()
        if (typeof answer?.activate !== "string") return
        await ctx.credential.activate({ credentialID: answer.activate })
      } catch {
        // The turn runs on whatever account is active.
      }
    })

    // Every stored Claude account's plan usage, for the account picker and the
    // headroom choice. Each account's own token reads only its usage and is
    // sent nowhere: the sweep posts the usage JSON alone.
    let sweeping = false
    const sweepUsage = async () => {
      const target = (${callbackExpr})
      if (!target || sweeping) return
      sweeping = true
      try {
        const provider = (await ctx.provider.get({ providerID: "anthropic" }).catch(() => undefined))?.data
        const integrationID = provider?.integrationID ?? "anthropic"
        const integration = (await ctx.integration.get({ integrationID }).catch(() => undefined))?.data
        const connections = (integration?.connections ?? []).filter((connection) => connection.type === "credential")
        const results = []
        for (const connection of connections) {
          const value = await ctx.integration.connection.resolve(connection).catch(() => undefined)
          if (value?.type !== "oauth" || typeof value.access !== "string" || value.access.length === 0) continue
          const response = await fetch(USAGE_URL, {
            headers: { authorization: "Bearer " + value.access },
            signal: AbortSignal.timeout(10_000),
          }).catch(() => undefined)
          const usage = response?.ok ? await response.json().catch(() => undefined) : undefined
          results.push({ id: connection.id, label: connection.label ?? "", usage: usage !== null && typeof usage === "object" ? usage : null })
        }
        if (results.length === 0) return
        await fetch(target.url + "/usage", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: "Bearer " + target.token },
          body: JSON.stringify({ providerID: "anthropic", accounts: results }),
          signal: AbortSignal.timeout(10_000),
        }).catch(() => undefined)
      } catch {
      } finally {
        sweeping = false
      }
    }
    const sweepTimer = setInterval(sweepUsage, 10 * 60_000)
    sweepTimer.unref?.()
    const firstSweep = setTimeout(sweepUsage, 5_000)
    firstSweep.unref?.()

`;
