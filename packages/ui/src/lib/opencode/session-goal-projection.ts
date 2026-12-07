import { sessionGoalProjectionProof, type Metadata, type Session } from "./model"
import { captureRuntimeInstance } from "@/lib/runtime-switch"

export type GoalSession = Pick<Session, "metadata" | "openchamberGoalProjection">
  & Partial<Pick<Session, "id" | "projectID" | "directory" | typeof sessionGoalProjectionProof>>

/** Only the host row can supply this authority marker, never child metadata. */
export function readSessionGoalProjection(info: object): Session["openchamberGoalProjection"] {
  if (!("openchamberGoalProjection" in info)) return undefined
  switch (info.openchamberGoalProjection) {
    case "projected": return "projected"
    case "unavailable": return "unavailable"
    case "revoked": return "revoked"
    default: return undefined
  }
}

function goalNamespace(session: GoalSession | null | undefined): Metadata | undefined {
  const namespace = session?.metadata?.openchamber
  return namespace !== null && typeof namespace === "object" && !Array.isArray(namespace) ? namespace : undefined
}

function proofFor(session: GoalSession | null | undefined): Session[typeof sessionGoalProjectionProof] {
  if (!session?.openchamberGoalProjection || session.openchamberGoalProjection === "revoked") return undefined
  const proof = session?.[sessionGoalProjectionProof]
  if (!proof || !proof.isCurrent()
    || proof.sessionID !== session?.id || proof.projectID !== session.projectID || proof.directory !== session.directory
    || proof.goal !== goalNamespace(session)?.goal) return undefined
  return proof
}

export const hasSessionGoalProjection = (session: GoalSession): boolean => proofFor(session) !== undefined

/** Display readers cannot interpret an unchecked or revoked goal as host state. */
export function readSessionGoalMetadata(session: GoalSession | null | undefined) {
  const marker = session?.openchamberGoalProjection
  switch (marker) {
    case undefined: return goalNamespace(session)?.goal
    case "projected":
    case "unavailable": return proofFor(session)?.goal
    case "revoked": return undefined
    default: return marker satisfies never
  }
}

/** Called only with a parsed row/detail or an accepted event's metadata marker. */
export function projectSessionGoalProjection(session: Session): Session {
  switch (session.openchamberGoalProjection) {
    case "projected": return {
      ...session,
      [sessionGoalProjectionProof]: {
        sessionID: session.id, projectID: session.projectID, directory: session.directory,
        goal: goalNamespace(session)?.goal, isCurrent: captureRuntimeInstance(),
      },
    }
    case undefined:
    case "unavailable":
    case "revoked": return reconcileSessionGoalProjection(session)
    default: return session.openchamberGoalProjection satisfies never
  }
}

/** The stores still own snapshot/event ordering; only a projection establishes proof. */
export function reconcileSessionGoalProjection(incoming: Session, existing?: Session | null): Session {
  const sameScope = existing?.id === incoming.id && existing.projectID === incoming.projectID
    && existing.directory === incoming.directory
  let marker = incoming.openchamberGoalProjection
  let retained: Session[typeof sessionGoalProjectionProof]
  switch (incoming.openchamberGoalProjection) {
    case undefined:
      if (!existing?.openchamberGoalProjection || existing.id !== incoming.id) return incoming
      marker = existing.openchamberGoalProjection === "revoked" ? "revoked" : "unavailable"
      if (sameScope) retained = proofFor(existing)
      break
    case "projected":
      if (proofFor(incoming)) return incoming
      marker = existing?.openchamberGoalProjection === "revoked" ? "revoked" : "unavailable"
      if (sameScope && marker !== "revoked") retained = proofFor(existing)
      break
    case "unavailable":
      if (existing?.id === incoming.id && existing.openchamberGoalProjection === "revoked") marker = "revoked"
      if (sameScope && existing.openchamberGoalProjection !== "revoked") retained = proofFor(existing) ?? proofFor(incoming)
      if (!existing) retained = proofFor(incoming)
      break
    case "revoked": break
    default: return incoming.openchamberGoalProjection satisfies never
  }
  const namespace = goalNamespace(incoming)
  const goal = retained?.goal
  const { [sessionGoalProjectionProof]: _proof, ...record } = incoming
  if (goal == null && namespace?.goal === undefined) return { ...record, openchamberGoalProjection: marker }
  const { goal: _goal, ...fields } = namespace ?? {}
  return {
    ...record,
    openchamberGoalProjection: marker,
    ...(goal == null ? {} : { [sessionGoalProjectionProof]: retained }),
    metadata: {
      ...incoming.metadata,
      openchamber: goal == null ? fields : { ...fields, goal },
    },
  }
}

/** Replayed creates keep later row fields, while explicit host goal transitions still apply. */
export function reconcileCreatedSessionGoal(incoming: Session, existing: Session): Session {
  const next = { ...incoming, ...existing }
  if (!incoming.openchamberGoalProjection) return next
  const projected = reconcileSessionGoalProjection(incoming, existing)
  const { goal: _goal, ...fields } = goalNamespace(existing) ?? {}
  const goal = goalNamespace(projected)?.goal
  return {
    ...next,
    openchamberGoalProjection: projected.openchamberGoalProjection,
    [sessionGoalProjectionProof]: projected[sessionGoalProjectionProof],
    metadata: {
      ...existing.metadata,
      openchamber: goal === undefined ? fields : { ...fields, goal },
    },
  }
}

/** A read started before a goal transition cannot confirm its older snapshot. */
export function reconcileSessionGoalRead(incoming: Session, before: Session | undefined, current: Session | undefined): Session {
  if ((!before?.openchamberGoalProjection && !current?.openchamberGoalProjection)
    || (before?.openchamberGoalProjection === current?.openchamberGoalProjection
      && before?.[sessionGoalProjectionProof] === current?.[sessionGoalProjectionProof]
      && before?.directory === current?.directory && before?.projectID === current?.projectID)) {
    return reconcileSessionGoalProjection(incoming, current)
  }
  const moved = current && (current.directory !== incoming.directory || current.projectID !== incoming.projectID)
  const reconciled = reconcileSessionGoalProjection({
    ...incoming, openchamberGoalProjection: moved ? "revoked" : "unavailable",
  }, current)
  return hasSessionGoalProjection(reconciled) && current?.openchamberGoalProjection === "projected"
    ? { ...reconciled, openchamberGoalProjection: "projected" }
    : reconciled
}
