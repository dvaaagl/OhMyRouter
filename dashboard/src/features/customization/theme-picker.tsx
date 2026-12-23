import { Check, Palette as PaletteIcon, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";

import { Badge } from "../../components/ui/badge";
import { Card, CardHeader } from "../../components/ui/card";
import { PALETTES, usePalette, type Palette } from "../../lib/palette";

/** Follows the light/dark switch so the previews match what the page shows. */
function useDarkMode(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setDark(root.classList.contains("dark")));
    setDark(root.classList.contains("dark"));
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/** A miniature of the console in this theme: plain ground, one pane, a chart in the accent. */
function Preview({ palette, dark }: { readonly palette: Palette; readonly dark: boolean }) {
  const [page, , , , accent] = dark ? palette.dark : palette.light;
  const pane = dark ? `color-mix(in srgb, ${page} 93%, white)` : "#ffffff";
  const line = dark ? "rgba(255,255,255,0.16)" : "rgba(15,23,42,0.12)";
  return (
    <div aria-hidden="true" className="flex h-[104px] gap-3 overflow-hidden rounded-[12px] p-3" style={{ background: page }}>
      <div className="w-[18%] space-y-1.5 pt-1">
        <div className="h-1.5 rounded-full" style={{ background: dark ? "#f3f4f6" : "#0d1017" }} />
        <div className="h-1.5 rounded-full" style={{ background: line }} />
        <div className="h-1.5 w-2/3 rounded-full" style={{ background: line }} />
      </div>
      <div className="flex flex-1 flex-col justify-between rounded-[10px] p-2.5" style={{ background: pane }}>
        <div className="h-1.5 w-1/3 rounded-full" style={{ background: line }} />
        <div className="flex h-10 items-end gap-1">
          {[40, 65, 50, 85, 60, 95, 75, 100].map((height, index) => (
            <div key={index} className="w-full rounded-[2px]" style={{ height: `${height}%`, background: accent }} />
          ))}
        </div>
      </div>
    </div>
  );
}

const pointOf = (event: MouseEvent<HTMLElement>): { x: number; y: number } => {
  if (event.clientX !== 0 || event.clientY !== 0) return { x: event.clientX, y: event.clientY };
  const box = event.currentTarget.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
};

/** Header button: swap themes from any page without opening Customization. */
export function ThemeQuickSwitch() {
  const [current, setPalette] = usePalette();
  const dark = useDarkMode();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event): void => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label="Change theme"
        aria-expanded={open}
        aria-haspopup="menu"
        className="theme-switch-button grid h-10 w-10 place-items-center rounded-[var(--radius-control)] border border-[var(--inner-border)] bg-[var(--hover)] text-[var(--accent)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--active-pill)] active:scale-90"
      >
        <PaletteIcon size={17} />
      </button>
      {open && (
        <div role="menu" aria-label="Theme" className="popout-enter glass-2 absolute right-0 top-12 z-50 w-[248px] rounded-[16px] p-2">
          <div className="px-2 pb-1.5 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-3)]">Theme</div>
          {PALETTES.map((palette) => {
            const accent = (dark ? palette.dark : palette.light)[4];
            const selected = palette.id === current;
            return (
              <button
                key={palette.id}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={(event) => setPalette(palette.id, pointOf(event))}
                className={`flex w-full items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left text-[13px] transition-colors duration-150 ${selected ? "bg-[var(--accent-soft)] font-semibold text-[var(--text-1)]" : "text-[var(--text-2)] hover:bg-[var(--hover)] hover:text-[var(--text-1)]"}`}
              >
                <span aria-hidden="true" className="h-5 w-5 shrink-0 rounded-full" style={{ background: accent }} />
                <span className="min-w-0 flex-1 truncate">{palette.name}</span>
                {selected && <Check className="h-3.5 w-3.5 text-[var(--accent)]" strokeWidth={3} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Lets the admin swap the console's colors. Stored in this browser only. */
export function ThemePicker() {
  const [current, setPalette] = usePalette();
  const dark = useDarkMode();
  return (
    <Card density="comfortable" surface="elevated">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <CardHeader title="Theme" sub={`Pick the console's colors. Each theme has a light and a dark version; you are seeing the ${dark ? "dark" : "light"} one.`} icon={Sparkles} />
        <Badge tone="accent" className="shrink-0">{PALETTES.find((palette) => palette.id === current)?.name}</Badge>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3" role="radiogroup" aria-label="Theme">
        {PALETTES.map((palette) => {
          const selected = palette.id === current;
          return (
            <button
              key={palette.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={(event) => setPalette(palette.id, pointOf(event))}
              className={`group relative rounded-[16px] border p-2 text-left transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] ${selected ? "border-[var(--accent)] shadow-[0_0_0_3px_var(--accent-soft)]" : "border-[var(--inner-border)] hover:border-[var(--border-strong)]"}`}
            >
              <Preview palette={palette} dark={dark} />
              <div className="flex items-start justify-between gap-2 px-1 pb-0.5 pt-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-1)]">
                    <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: (dark ? palette.dark : palette.light)[4] }} />
                    {palette.name}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-3)]">{palette.description}</div>
                </div>
                {selected && (
                  <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[var(--accent-fill)] text-[var(--accent-foreground)]">
                    <Check className="h-3 w-3" strokeWidth={3} />
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </Card>
  );
}
