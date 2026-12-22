import { Search, X } from "lucide-react";

/**
 * Keeps the models whose id contains every word typed, in any order,
 * so "opus 4.7" finds "anthropic/claude-opus-4.7".
 *
 * @param models Models to filter.
 * @param query What the admin typed.
 * @param textOf Searchable text of one model (id, display name, qualified id).
 * @returns Matching models in their original order.
 */
export function filterModels<T>(models: readonly T[], query: string, textOf: (model: T) => string): T[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) return [...models];
  return models.filter((model) => {
    const text = textOf(model).toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/**
 * Search box for a provider's model grid, with a match count and a clear button.
 *
 * @param props.value Current query.
 * @param props.shown Models matching it.
 * @param props.total All models.
 */
export function ModelSearchBar({ value, onChange, shown, total }: { readonly value: string; readonly onChange: (value: string) => void; readonly shown: number; readonly total: number }) {
  if (total === 0) return null;
  return (
    <label className="mb-3 flex h-9 items-center gap-2 rounded-[var(--radius-control)] border border-[var(--inner-border)] bg-[var(--hover)] px-3 focus-within:border-[var(--accent)]">
      <Search size={14} className="shrink-0 text-[var(--text-3)]" aria-hidden="true" />
      <input
        type="search"
        aria-label="Search models"
        className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-1)] outline-none placeholder:text-[var(--text-3)] [&::-webkit-search-cancel-button]:hidden"
        placeholder="Search models, e.g. opus 4.7"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") onChange(""); }}
      />
      <span className="shrink-0 text-xs text-[var(--text-3)]">{value.trim() === "" ? `${total} models` : `${shown} of ${total}`}</span>
      {value !== "" && <button type="button" className="shrink-0 text-[var(--text-3)] hover:text-[var(--text-1)]" aria-label="Clear model search" onClick={() => onChange("")}><X size={14} /></button>}
    </label>
  );
}
