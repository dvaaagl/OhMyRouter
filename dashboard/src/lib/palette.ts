import { useCallback, useEffect, useState } from "react";

/** Color themes for the console. Each one restyles the same tokens in light and dark mode. */
export type PaletteId = "indigo" | "aurora" | "sunset" | "ocean" | "neon" | "graphite";

export interface Palette {
  readonly id: PaletteId;
  readonly name: string;
  readonly description: string;
  /** Preview colors: page, three ambient glows and the accent, for light then dark. */
  readonly light: readonly [string, string, string, string, string];
  readonly dark: readonly [string, string, string, string, string];
}

export const PALETTES: readonly Palette[] = [
  { id: "indigo", name: "Indigo Glass", description: "The original. Cool sky glass with an indigo accent.", light: ["#e4eaf4", "#6398ff", "#b28cff", "#40d6c4", "#4f46e5"], dark: ["#05060a", "#6366f1", "#22d3ee", "#d946ef", "#8f8aff"] },
  { id: "aurora", name: "Aurora", description: "Northern lights. Emerald and teal drifting into violet.", light: ["#e4f1ee", "#10b981", "#22d3ee", "#8b5cf6", "#059669"], dark: ["#020d0b", "#10b981", "#06b6d4", "#8b5cf6", "#34d399"] },
  { id: "sunset", name: "Sunset", description: "Warm golden hour. Coral, amber and a rose glow.", light: ["#f7ece5", "#fb923c", "#f43f5e", "#facc15", "#ea580c"], dark: ["#110705", "#f97316", "#e11d48", "#a855f7", "#fb923c"] },
  { id: "ocean", name: "Deep Ocean", description: "Calm and focused. Sky blue over deep navy.", light: ["#e3edf8", "#0ea5e9", "#2563eb", "#06b6d4", "#0284c7"], dark: ["#020713", "#2563eb", "#06b6d4", "#0ea5e9", "#38bdf8"] },
  { id: "neon", name: "Neon Night", description: "Cyberpunk. Magenta and cyan with glowing buttons.", light: ["#f2eaf9", "#ec4899", "#22d3ee", "#a855f7", "#c026d3"], dark: ["#06020e", "#ec4899", "#22d3ee", "#a855f7", "#e879f9"] },
  { id: "graphite", name: "Graphite", description: "Monochrome and minimal. No color, only contrast.", light: ["#ececee", "#ffffff", "#a1a1aa", "#d4d4d8", "#18181b"], dark: ["#050505", "#3f3f46", "#27272a", "#52525b", "#fafafa"] },
];

const STORAGE_KEY = "omop.palette";
const EVENT = "omop:palette";

function isPalette(value: string | null): value is PaletteId {
  return PALETTES.some((palette) => palette.id === value);
}

/** The stored theme, or the original one. */
export function readPalette(): PaletteId {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isPalette(stored) ? stored : "indigo";
  } catch {
    return "indigo";
  }
}

/** Applies a theme to the page. The original theme needs no attribute. */
export function applyPalette(id: PaletteId): void {
  const root = document.documentElement;
  if (id === "indigo") root.removeAttribute("data-palette");
  else root.setAttribute("data-palette", id);
}

/** The current theme and a setter that stores it and applies it everywhere at once. */
export function usePalette(): [PaletteId, (id: PaletteId, origin?: { readonly x: number; readonly y: number }) => void] {
  const [palette, setPaletteState] = useState<PaletteId>(readPalette);
  useEffect(() => {
    const sync = (): void => setPaletteState(readPalette());
    window.addEventListener(EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  const setPalette = useCallback((id: PaletteId, origin?: { readonly x: number; readonly y: number }): void => {
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // Private mode: the theme still applies for this visit.
    }
    const root = document.documentElement;
    const commit = (): void => {
      applyPalette(id);
      setPaletteState(id);
      window.dispatchEvent(new Event(EVENT));
    };
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = document.startViewTransition?.bind(document);
    if (start === undefined || reduced) {
      root.setAttribute("data-palette-fade", "");
      commit();
      window.setTimeout(() => root.removeAttribute("data-palette-fade"), 450);
      return;
    }
    // The new theme spreads out in a circle from where it was picked.
    const x = origin?.x ?? window.innerWidth / 2;
    const y = origin?.y ?? 0;
    root.style.setProperty("--reveal-x", `${x}px`);
    root.style.setProperty("--reveal-y", `${y}px`);
    root.style.setProperty("--reveal-r", `${Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))}px`);
    root.dataset.paletteReveal = "on";
    void start(commit).finished.finally(() => {
      delete root.dataset.paletteReveal;
    });
  }, []);
  return [palette, setPalette];
}
