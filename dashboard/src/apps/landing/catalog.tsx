import { useMemo, useState } from "react";
import { Check, Copy, Search } from "lucide-react";

import { Picker } from "./controls";
import type { LandingCopy } from "./copy";
import { formatContext, useCopy, type CatalogState } from "./data";

const COLLAPSED = 12;

/** The family a model ID starts with: "deepseek-v4.1-flash" belongs to "deepseek". */
const familyOf = (id: string): string => (id.split("/").at(-1) ?? id).split("-")[0] ?? id;

interface CatalogProps {
  readonly t: LandingCopy;
  readonly state: CatalogState;
  readonly retry: () => void;
}

/** The live model list: searchable, and every row copies its model ID. */
export function Catalog({ t, state, retry }: CatalogProps) {
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState("all");
  const [expanded, setExpanded] = useState(false);
  const { copied, copy } = useCopy();
  const entries = state.status === "ready" ? state.entries : [];
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(
    () => entries.filter((entry) => (family === "all" || familyOf(entry.id) === family) && `${entry.id} ${entry.provider} ${entry.name ?? ""}`.toLowerCase().includes(needle)),
    [entries, needle, family],
  );
  const families = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of entries) counts.set(familyOf(entry.id), (counts.get(familyOf(entry.id)) ?? 0) + 1);
    return [...counts].filter(([, count]) => count > 1).map(([id]) => ({ id, name: id }));
  }, [entries]);
  const narrowed = needle !== "" || family !== "all";
  const visible = expanded || narrowed ? filtered : filtered.slice(0, COLLAPSED);
  // A single provider name on every row says nothing, so it only shows when there is a choice.
  const mixed = new Set(entries.map((entry) => entry.provider)).size > 1;

  return (
    <section className="section" id="model">
      <header className="head head-wide">
        <div data-quiet="">
          <h2>{t.catalog.title}</h2>
          <p>{t.catalog.body}</p>
        </div>
        <label className="search">
          <Search size={17} aria-hidden="true" />
          <span className="sr-only">{t.catalog.search}</span>
          <input type="search" value={query} placeholder={t.catalog.search} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </header>
      <div className="pane catalog" data-glass="32" id="model-list">
        {families.length > 1 && <Picker label={t.catalog.family} value={family} options={[{ id: "all", name: t.catalog.all }, ...families]} onChange={setFamily} panelId="model-list" />}
        {state.status === "loading" && (
          <ul className="models" aria-busy="true" aria-label={t.catalog.loading}>
            {[0, 1, 2, 3, 4, 5].map((index) => <li key={index} className="model is-loading" />)}
          </ul>
        )}
        {state.status === "error" && (
          <div className="empty" role="alert">
            <p>{t.catalog.error}</p>
            <button type="button" className="btn btn-clear" onClick={retry}>{t.catalog.retry}</button>
          </div>
        )}
        {state.status === "ready" && entries.length === 0 && <p className="empty">{t.catalog.empty}</p>}
        {state.status === "ready" && entries.length > 0 && filtered.length === 0 && <p className="empty">{t.catalog.noMatch}</p>}
        {visible.length > 0 && (
          <ul className="models">
            {visible.map((entry) => (
              <li key={`${entry.provider}/${entry.id}`}>
                <button type="button" className="model" onClick={() => copy(entry.id, entry.id)} title={t.catalog.copyHint}>
                  <strong>{entry.id}</strong>
                  {mixed && <span className="model-by">{entry.provider}</span>}
                  {entry.contextTokens !== null && <span className="model-ctx">{formatContext(entry.contextTokens)} {t.catalog.context}</span>}
                  <span className="model-copy" aria-live="polite">
                    {copied === entry.id ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                    <span className="sr-only">{copied === entry.id ? t.catalog.copied : `${t.stage.copy} ID`}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {state.status === "ready" && entries.length > 0 && (
          <div className="catalog-foot">
            <span>{t.catalog.count(visible.length, entries.length)}</span>
            {!expanded && !narrowed && entries.length > COLLAPSED && <button type="button" className="text-button" onClick={() => setExpanded(true)}>{t.catalog.showAll(entries.length)}</button>}
          </div>
        )}
      </div>
    </section>
  );
}
