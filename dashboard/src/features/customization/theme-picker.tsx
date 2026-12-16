import { Check, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";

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

/** A miniature of the console in this theme: ambient light, a glass card, a button. */
function Preview({ palette, dark }: { readonly palette: Palette; readonly dark: boolean }) {
  const [page, a, b, c, accent] = dark ? palette.dark : palette.light;
  const glass = dark ? "rgba(255,255,255,0.07)" : "rgba(255,255,255,0.55)";
  const rim = dark ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.9)";
  const line = dark ? "rgba(255,255,255,0.16)" : "rgba(15,23,42,0.12)";
  const glow = dark ? 0.55 : 0.6;
  const onAccent = palette.id === "graphite" && dark ? "#0a0a0a" : "#ffffff";
  return (
    <div
      aria-hidden="true"
      className="relative h-[104px] overflow-hidden rounded-[12px]"
      style={{
        background: `radial-gradient(70% 90% at 0% 0%, ${a}${Math.round(glow * 255).toString(16)}, transparent 70%), radial-gradient(70% 90% at 100% 0%, ${b}${Math.round(glow * 200).toString(16)}, transparent 70%), radial-gradient(80% 80% at 70% 120%, ${c}${Math.round(glow * 200).toString(16)}, transparent 70%), ${page}`,
      }}
    >
      <div className="absolute inset-y-3 left-3 w-[22%] rounded-[8px]" style={{ background: glass, border: `1px solid ${rim}`, backdropFilter: "blur(6px)" }}>
        <div className="mx-2 mt-2 h-1.5 rounded-full" style={{ background: accent }} />
        <div className="mx-2 mt-1.5 h-1.5 rounded-full" style={{ background: line }} />
        <div className="mx-2 mt-1.5 h-1.5 w-2/3 rounded-full" style={{ background: line }} />
      </div>
      <div className="absolute left-[calc(22%+1.25rem)] right-3 top-3 bottom-3 rounded-[8px] p-2" style={{ background: glass, border: `1px solid ${rim}`, backdropFilter: "blur(6px)" }}>
        <div className="h-1.5 w-1/2 rounded-full" style={{ background: line }} />
        <div className="mt-2 flex items-end gap-1">
          {[40, 65, 50, 85, 60, 95].map((height, index) => (
            <div key={index} className="w-full rounded-[2px]" style={{ height: height * 0.32, background: accent, opacity: 0.35 + index * 0.11 }} />
          ))}
        </div>
        <div className="absolute bottom-2 right-2 rounded-[5px] px-2 py-0.5 text-[8px] font-semibold" style={{ background: accent, color: onAccent, boxShadow: palette.id === "neon" && dark ? `0 0 10px ${accent}` : "none" }}>
          Save
        </div>
      </div>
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
              onClick={() => setPalette(palette.id)}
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
