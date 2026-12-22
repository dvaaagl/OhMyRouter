/** A real model from a provider with an active key. */
export interface CatalogModel {
  readonly id: string;
  readonly provider: string;
}

/**
 * Suggests a customer-facing name for a real model.
 *
 * @param target Real model id, `provider/model`.
 * @returns The model part without its provider.
 */
export function suggestedName(target: string): string {
  return target.slice(target.indexOf("/") + 1).replace(/[^A-Za-z0-9._:/-]/g, "-");
}

/**
 * Picks the catalog models not yet in the list, with a unique name for each.
 * Two providers may offer the same model name, so later ones get a provider prefix.
 *
 * @param catalog Active models.
 * @param existing Entries already in the list.
 * @returns New id and target pairs.
 */
export function modelsToLoad(catalog: readonly CatalogModel[], existing: ReadonlyArray<{ readonly id: string; readonly target: string }>): Array<{ id: string; target: string }> {
  const targets = new Set(existing.map((entry) => entry.target));
  const names = new Set(existing.map((entry) => entry.id));
  const added: Array<{ id: string; target: string }> = [];
  for (const model of catalog) {
    if (targets.has(model.id)) continue;
    const base = suggestedName(model.id);
    const id = names.has(base) ? `${model.provider}-${base}` : base;
    if (names.has(id) || id === model.id) continue;
    names.add(id);
    targets.add(model.id);
    added.push({ id, target: model.id });
  }
  return added;
}

/**
 * Groups models by provider for the picker.
 *
 * @param catalog Active models.
 * @returns Providers in name order, each with its models.
 */
export function groupByProvider(catalog: readonly CatalogModel[]): Array<{ provider: string; models: CatalogModel[] }> {
  const groups = new Map<string, CatalogModel[]>();
  for (const model of catalog) groups.set(model.provider, [...(groups.get(model.provider) ?? []), model]);
  return [...groups].sort(([left], [right]) => left.localeCompare(right)).map(([provider, models]) => ({ provider, models }));
}

/**
 * Finds models for the picker: every word typed must appear in the id, in any order,
 * so "sav 1.4" finds "SubQ/subq-savant-1.4". Results that start with the query rank first.
 *
 * @param catalog Active models.
 * @param query What the admin typed.
 * @param provider Only this provider, or null for all.
 * @param exclude Ids to leave out, such as models already chosen.
 * @returns Matching models, best first.
 */
export function matchModels(catalog: readonly CatalogModel[], query: string, provider: string | null = null, exclude: ReadonlySet<string> = new Set()): CatalogModel[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter((word) => word.length > 0);
  const needle = words.join(" ");
  const rank = (id: string): number => {
    const lower = id.toLowerCase();
    const bare = lower.slice(lower.indexOf("/") + 1);
    return needle === "" ? 0 : bare === needle || lower === needle ? 0 : bare.startsWith(needle) || lower.startsWith(needle) ? 1 : 2;
  };
  return catalog
    .filter((model) => !exclude.has(model.id) && (provider === null || model.provider === provider))
    .filter((model) => {
      const lower = model.id.toLowerCase();
      return words.every((word) => lower.includes(word));
    })
    .sort((left, right) => rank(left.id) - rank(right.id) || left.provider.localeCompare(right.provider) || left.id.localeCompare(right.id));
}

/**
 * Filters the rebrand list by what the admin typed, keeping each row's position so edits
 * still reach the right entry. Every word must appear in the customer name, the real model
 * or a fallback. New blank rows always stay visible.
 *
 * @param entries Rebrand rows.
 * @param query Search text.
 * @returns Matching rows with their index in `entries`.
 */
export function entryMatches<T extends { readonly id: string; readonly target: string; readonly fallbacks?: readonly string[] }>(entries: readonly T[], query: string): Array<{ entry: T; index: number }> {
  const words = query.trim().toLowerCase().split(/\s+/).filter((word) => word.length > 0);
  return entries.map((entry, index) => ({ entry, index })).filter(({ entry }) => {
    if (words.length === 0 || (entry.id === "" && entry.target === "")) return true;
    const haystack = [entry.id, entry.target, ...(entry.fallbacks ?? [])].join(" ").toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}
