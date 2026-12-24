import { httpError } from './wait-error.js';

export const MAX_WAITS = 200;
const MAX_WAITS_PER_SESSION = 20;

export function createWaitReservations(followed: (sessionID: string) => { ofSession: number; total: number }) {
  const reservations = new Map<string, number>();
  let reservedTotal = 0;

  return (sessionID: string) => {
    const held = reservations.get(sessionID) ?? 0;
    const { ofSession, total } = followed(sessionID);
    if (ofSession + held >= MAX_WAITS_PER_SESSION) {
      throw httpError(`This session already waits on ${MAX_WAITS_PER_SESSION} things; stop one with wait.stop first`, 409);
    }
    if (total + reservedTotal >= MAX_WAITS) throw httpError(`OpenChamber already follows ${MAX_WAITS} waits; try again once some have ended`, 409);
    reservations.set(sessionID, held + 1);
    reservedTotal += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      reservedTotal -= 1;
      const left = (reservations.get(sessionID) ?? 1) - 1;
      if (left > 0) reservations.set(sessionID, left);
      else reservations.delete(sessionID);
    };
  };
}
