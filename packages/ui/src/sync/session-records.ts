import type { Session } from "@/lib/opencode/model"
import { Binary } from "./binary"
import { hasSessionGoalProjection, reconcileSessionGoalProjection } from "@/lib/opencode/session-goal-projection"

function areSessionsEqual(left: Session, right: Session): boolean {
  return hasSessionGoalProjection(left) === hasSessionGoalProjection(right) && JSON.stringify(left) === JSON.stringify(right)
}

export function upsertSessionRecord(current: Session[], incoming: Session): Session[] {
  const result = Binary.search(current, incoming.id, (session) => session.id)
  const projected = reconcileSessionGoalProjection(incoming, result.found ? current[result.index] : undefined)
  if (!result.found) return [...current.slice(0, result.index), projected, ...current.slice(result.index)]
  if (areSessionsEqual(current[result.index], projected)) return current
  const next = [...current]
  next[result.index] = projected
  return next
}
