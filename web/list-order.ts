/** Pure list helpers. They only decide display order; quantities, prices and requests are never touched here. */
export const sortModes = ["catalog", "price-asc", "price-desc", "name"] as const;
export type SortMode = typeof sortModes[number];
export const isSortMode = (value: unknown): value is SortMode => sortModes.some(mode => mode === value);

export function sortProducts<T extends { name: string; priceMillimes: number }>(products: readonly T[], mode: SortMode, locale: string): T[] {
  const sorted = [...products];
  if (mode === "price-asc") sorted.sort((a, b) => a.priceMillimes - b.priceMillimes);
  else if (mode === "price-desc") sorted.sort((a, b) => b.priceMillimes - a.priceMillimes);
  else if (mode === "name") sorted.sort((a, b) => a.name.localeCompare(b.name, locale));
  return sorted;
}
/** Keeps the chosen order, drops ids that left the list and appends new ones. */
export function syncOrder(order: readonly string[], ids: Iterable<string>): string[] {
  const present = new Set(ids);
  const kept = order.filter(id => present.has(id));
  for (const id of present) if (!kept.includes(id)) kept.push(id);
  return kept;
}
/** Moves an id to an index, clamped to the list. An unknown id leaves the order unchanged. */
export function moveTo(order: readonly string[], id: string, index: number): string[] {
  if (!order.includes(id)) return [...order];
  return insertAt(order.filter(value => value !== id), id, index);
}
export function insertAt<T>(items: readonly T[], item: T, index: number): T[] {
  const next = [...items]; next.splice(Math.max(0, Math.min(index, next.length)), 0, item); return next;
}
