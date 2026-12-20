import type { TableView } from '../../../shared/types';

/** Moves the view's server timestamps onto this device's clock, so countdowns are right even when the device's clock is wrong. */
export function toDeviceClock(v: TableView, now = Date.now()): TableView {
  const shift = now - v.clock.at;
  return {
    ...v,
    clock: { ...v.clock, at: now },
    hand: v.hand && { ...v.hand, turnEndsAt: v.hand.turnEndsAt && v.hand.turnEndsAt + shift },
    sideBets: v.sideBets.map((b) => ({ ...b, expiresAt: b.expiresAt + shift })),
  };
}
