import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Plus, Search, X } from "lucide-react";

import { cn } from "../../lib/cn";
import { matchModels, type CatalogModel } from "./catalog";

/** Most results drawn at once; typing narrows the rest. */
const SHOWN = 150;

interface Place {
  readonly left: number;
  readonly width: number;
  readonly top: number | null;
  readonly bottom: number | null;
  readonly maxHeight: number;
}

/** Keeps a floating panel glued to its trigger, flipping above it when there is no room below. */
function usePlace(anchor: HTMLElement | null, open: boolean): Place | null {
  const [place, setPlace] = useState<Place | null>(null);
  useLayoutEffect(() => {
    if (!open || anchor === null) return;
    const measure = (): void => {
      const box = anchor.getBoundingClientRect();
      const below = window.innerHeight - box.bottom - 12;
      const above = box.top - 12;
      const width = Math.max(box.width, Math.min(420, window.innerWidth - 24));
      const left = Math.max(12, Math.min(box.left, window.innerWidth - width - 12));
      const flip = below < 280 && above > below;
      setPlace({ left, width, top: flip ? null : box.bottom + 6, bottom: flip ? window.innerHeight - box.top + 6 : null, maxHeight: Math.min(440, flip ? above : below) });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [anchor, open]);
  return open ? place : null;
}

interface PanelProps {
  readonly anchor: HTMLElement | null;
  readonly catalog: readonly CatalogModel[];
  readonly exclude: ReadonlySet<string>;
  readonly selected: string | null;
  readonly onPick: (id: string) => void;
  readonly onClose: () => void;
  readonly listId: string;
}

/** The searchable list: a search box, provider chips and keyboard-friendly results. */
function PickerPanel({ anchor, catalog, exclude, selected, onPick, onClose, listId }: PanelProps) {
  const place = usePlace(anchor, true);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const providers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const model of catalog) if (!exclude.has(model.id)) counts.set(model.provider, (counts.get(model.provider) ?? 0) + 1);
    return [...counts].sort(([left], [right]) => left.localeCompare(right));
  }, [catalog, exclude]);
  const results = useMemo(() => matchModels(catalog, query, provider, exclude), [catalog, query, provider, exclude]);
  const shown = results.slice(0, SHOWN);

  useEffect(() => setActive(0), [query, provider]);
  useEffect(() => {
    const away = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || anchor?.contains(target)) return;
      onClose();
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [anchor, onClose]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const keys = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => Math.min(shown.length - 1, index + 1)); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => Math.max(0, index - 1)); }
    else if (event.key === "Enter") { event.preventDefault(); const pick = shown[active]; if (pick !== undefined) onPick(pick.id); }
    else if (event.key === "Escape") { event.preventDefault(); onClose(); }
  };

  if (place === null) return null;
  return createPortal(
    <div
      ref={panel}
      className="fixed z-[60] flex flex-col overflow-hidden rounded-2xl text-[var(--text-1)] card-solid card-elevated"
      style={{ left: place.left, width: place.width, top: place.top ?? undefined, bottom: place.bottom ?? undefined, maxHeight: place.maxHeight }}
    >
      <div className="border-b border-[var(--inner-border)] p-2">
        <label className="flex h-9 items-center gap-2 rounded-[var(--radius-control)] border border-[var(--inner-border)] bg-[var(--hover)] px-3 focus-within:border-[var(--accent)]">
          <Search size={14} className="shrink-0 text-[var(--text-3)]" aria-hidden="true" />
          <input
            ref={search}
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={shown[active] === undefined ? undefined : `${listId}-${active}`}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--text-3)]"
            placeholder="Search models, e.g. savant 1.4"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={keys}
          />
          {query !== "" && <button type="button" className="text-[var(--text-3)] hover:text-[var(--text-1)]" aria-label="Clear search" onClick={() => setQuery("")}><X size={14} /></button>}
        </label>
        {providers.length > 1 && (
          <div className="mt-2 flex gap-1 overflow-x-auto pb-0.5" role="group" aria-label="Provider">
            {([[null, providers.reduce((sum, [, count]) => sum + count, 0)], ...providers] as ReadonlyArray<readonly [string | null, number]>).map(([id, count]) => (
              <button
                key={id ?? "*"}
                type="button"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => { setProvider(id); search.current?.focus(); }}
                className={cn("shrink-0 rounded-full border px-2.5 py-1 text-xs transition-colors", provider === id ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]" : "border-[var(--inner-border)] text-[var(--text-2)] hover:text-[var(--text-1)]")}
              >
                {id ?? "All"} <span className="opacity-70">{count}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <ul ref={list} id={listId} role="listbox" className="min-h-0 flex-1 overflow-y-auto p-1">
        {shown.length === 0 && <li className="px-3 py-6 text-center text-sm text-[var(--text-3)]">No model matches “{query}”.</li>}
        {shown.map((model, index) => {
          const slash = model.id.indexOf("/");
          const isSelected = model.id === selected;
          return (
            <li
              key={model.id}
              id={`${listId}-${index}`}
              data-index={index}
              role="option"
              aria-selected={isSelected}
              onPointerEnter={() => setActive(index)}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => onPick(model.id)}
              className={cn("flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm", index === active && "bg-[var(--surface-hover)]", isSelected && "text-[var(--accent)]")}
            >
              <span className="min-w-0 flex-1 truncate">
                <span className="text-[var(--text-3)]">{slash > 0 ? model.id.slice(0, slash + 1) : ""}</span>
                <span className="font-medium">{slash > 0 ? model.id.slice(slash + 1) : model.id}</span>
              </span>
              {isSelected && <Check size={14} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />}
            </li>
          );
        })}
        {results.length > SHOWN && <li className="px-3 py-2 text-center text-xs text-[var(--text-3)]">{results.length - SHOWN} more, keep typing to narrow.</li>}
      </ul>
    </div>,
    document.body,
  );
}

interface TriggerProps {
  readonly id: string;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
  readonly listId: string;
  readonly className?: string;
  readonly anchorRef: (element: HTMLButtonElement | null) => void;
}

function Trigger({ id, open, onToggle, children, listId, className, anchorRef }: TriggerProps) {
  return (
    <button
      ref={anchorRef}
      id={id}
      type="button"
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      onClick={onToggle}
      onKeyDown={(event) => { if (event.key === "ArrowDown" && !open) { event.preventDefault(); onToggle(); } }}
      className={cn("flex h-10 w-full items-center gap-2 rounded-[var(--radius-control)] border border-[var(--inner-border)] bg-[var(--hover)] px-3 text-left text-sm text-[var(--text-1)] outline-none transition-colors hover:border-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]", className)}
    >
      {children}
    </button>
  );
}

/**
 * Picks one real model with search, provider chips and the keyboard.
 *
 * @param props.value Chosen model id, or "" for none.
 * @param props.catalog Active models.
 * @param props.onChange Called with the chosen id.
 */
export function ModelCombobox({ id, value, catalog, onChange }: { readonly id: string; readonly value: string; readonly catalog: readonly CatalogModel[]; readonly onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const listId = useId();
  const inactive = value !== "" && !catalog.some((model) => model.id === value);
  const slash = value.indexOf("/");
  return (
    <>
      <Trigger id={id} open={open} onToggle={() => setOpen((state) => !state)} listId={listId} anchorRef={setAnchor} className={inactive ? "border-[var(--orange)]" : undefined}>
        <span className="min-w-0 flex-1 truncate">
          {value === "" ? <span className="text-[var(--text-3)]">Choose a model</span> : (
            <>
              <span className="text-[var(--text-3)]">{slash > 0 ? value.slice(0, slash + 1) : ""}</span>
              <span>{slash > 0 ? value.slice(slash + 1) : value}</span>
              {inactive && <span className="ml-2 text-xs text-[var(--orange)]">not active</span>}
            </>
          )}
        </span>
        <ChevronDown size={14} className={cn("shrink-0 text-[var(--text-3)] transition-transform", open && "rotate-180")} aria-hidden="true" />
      </Trigger>
      {open && <PickerPanel anchor={anchor} catalog={catalog} exclude={EMPTY} selected={value} listId={listId} onClose={() => setOpen(false)} onPick={(pick) => { onChange(pick); setOpen(false); anchor?.focus(); }} />}
    </>
  );
}

const EMPTY: ReadonlySet<string> = new Set();

/**
 * Edits an ordered list of fallback models as removable chips, with a searchable add button.
 *
 * @param props.values Chosen fallbacks, in the order they are tried.
 * @param props.exclude Models that may not be added (the entry's own target).
 * @param props.max Most fallbacks allowed.
 */
export function FallbackPicker({ id, values, catalog, exclude, max, onChange }: { readonly id: string; readonly values: readonly string[]; readonly catalog: readonly CatalogModel[]; readonly exclude: string; readonly max: number; readonly onChange: (values: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const listId = useId();
  const taken = useMemo(() => new Set([...values, exclude]), [values, exclude]);
  const full = values.length >= max;
  return (
    <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-[var(--radius-control)] border border-[var(--inner-border)] bg-[var(--hover)] px-2 py-1.5">
      {values.map((value, index) => (
        <span key={value} className="inline-flex max-w-full items-center gap-1 rounded-lg border border-[var(--inner-border)] bg-[var(--surface-1)] py-0.5 pl-2 pr-1 text-xs">
          <span className="text-[var(--text-3)]">{index + 1}.</span>
          <span className="truncate">{value}</span>
          <button type="button" className="rounded p-0.5 text-[var(--text-3)] hover:text-[var(--text-1)]" aria-label={`Remove fallback ${value}`} onClick={() => onChange(values.filter((item) => item !== value))}><X size={12} /></button>
        </span>
      ))}
      {!full && (
        <button
          ref={setAnchor}
          id={id}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen((state) => !state)}
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-1)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        >
          <Plus size={12} aria-hidden="true" /> {values.length === 0 ? "Add fallback" : "Add"}
        </button>
      )}
      {full && <span className="px-1 text-xs text-[var(--text-3)]">Max {max}</span>}
      {open && !full && <PickerPanel anchor={anchor} catalog={catalog} exclude={taken} selected={null} listId={listId} onClose={() => setOpen(false)} onPick={(pick) => { onChange([...values, pick].slice(0, max)); setOpen(false); }} />}
    </div>
  );
}
