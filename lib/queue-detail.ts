// ID-015: queue/detail views. The chosen item is kept in the address (?item=<id>) and is looked up only among the rows
// the domain service already returned for this person, so an item they may not see renders nothing.
export function selectedItem<T extends { id: string }>(rows: readonly T[], item: unknown): T | null {
  return typeof item === "string" && item.length <= 100 ? rows.find(row => row.id === item) ?? null : null;
}
