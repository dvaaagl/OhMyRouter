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
