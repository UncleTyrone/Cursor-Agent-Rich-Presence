/**
 * Pick which concurrent agent operation Discord should headline.
 *
 * Discord accepts one activity card; we rotate focus across operations on the
 * same cadence as the rate limiter so every live subagent gets airtime.
 * Pure: clock and interval are injected for CLI tests.
 */

export interface Rotatable {
  readonly id: string;
  readonly since: number;
}

/**
 * Stable rotation: sort by `since` then `id`, then step by floor(now / interval).
 * Empty input → null. Single op → that op. Never invents operations.
 */
export function focusOperation<T extends Rotatable>(
  operations: readonly T[],
  now: number,
  intervalMs: number = 15_000,
): T | null {
  if (operations.length === 0) return null;
  if (operations.length === 1) return operations[0]!;

  const ordered = [...operations].sort((a, b) => {
    if (a.since !== b.since) return a.since - b.since;
    return a.id.localeCompare(b.id);
  });

  const step = Math.max(0, Math.floor(now / Math.max(1, intervalMs)));
  return ordered[step % ordered.length]!;
}

/** Discord `party.size` as [current, max]. Max is at least current. */
export function partySize(concurrent: number): [number, number] | undefined {
  if (concurrent <= 1) return undefined;
  return [concurrent, concurrent];
}
