/**
 * Splits plan targets into check batches: greedy in plan order, a target goes
 * into the first open batch whose count for its host key is below the per-host cap.
 */

export const BATCH_SIZE = 20;
export const PER_HOST_PER_BATCH = 4;

export function makeBatches<T extends { hostKey: string }>(
  targets: readonly T[],
  size = BATCH_SIZE,
  perHost = PER_HOST_PER_BATCH,
): T[][] {
  const batches: { items: T[]; hosts: Map<string, number> }[] = [];
  // Index of the first batch that is not full; earlier batches never reopen.
  let firstOpen = 0;
  for (const t of targets) {
    let placed = false;
    for (let i = firstOpen; i < batches.length; i++) {
      const b = batches[i];
      if (b.items.length >= size) continue;
      const n = b.hosts.get(t.hostKey) ?? 0;
      if (n >= perHost) continue;
      b.items.push(t);
      b.hosts.set(t.hostKey, n + 1);
      placed = true;
      break;
    }
    if (!placed) batches.push({ items: [t], hosts: new Map([[t.hostKey, 1]]) });
    while (firstOpen < batches.length && batches[firstOpen].items.length >= size) firstOpen++;
  }
  return batches.map((b) => b.items);
}
