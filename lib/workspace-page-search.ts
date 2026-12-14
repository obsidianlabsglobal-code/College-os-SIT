/** Searches only the role-scoped destinations supplied by the caller. This is discovery, not authorization or readiness. */
export type SearchablePage = { label: string; hint?: string; group?: string };

const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase("en-IN").trim().replace(/[\s_-]+/g, " ");

export function findWorkspacePages<T extends SearchablePage>(pages: readonly T[], query: string): T[] {
  const term = normalize(query);
  if (!term) return [...pages];
  const words = term.split(" ");
  return pages.flatMap((page, index) => {
    const title = normalize(page.label);
    const context = normalize([page.label, page.hint, page.group].filter(Boolean).join(" "));
    if (!words.every(word => context.includes(word))) return [];
    const rank = title === term ? 0 : title.startsWith(term) ? 1
      : words.every(word => title.includes(word)) ? 2 : 3;
    return [{ page, rank, index }];
  }).sort((a, b) => a.rank - b.rank || a.index - b.index).map(entry => entry.page);
}
