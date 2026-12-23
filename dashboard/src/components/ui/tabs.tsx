import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { cn } from "../../lib/cn";

/** A segmented control. One thumb slides between the segments, so the eye follows the change. */
export function Tabs({
  tabs,
  value,
  onChange,
  panelId,
  ariaLabel,
}: {
  tabs: { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
  panelId?: string;
  ariaLabel?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    const thumb = thumbRef.current;
    if (!list || !thumb) return;
    const place = (): void => {
      const active = list.querySelector<HTMLElement>('[aria-selected="true"]');
      thumb.style.opacity = active ? "1" : "0";
      if (!active) return;
      thumb.style.width = `${active.offsetWidth}px`;
      thumb.style.height = `${active.offsetHeight}px`;
      thumb.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
      // On a phone the row scrolls sideways; keep the chosen segment in view.
      if (list.scrollWidth > list.clientWidth) list.scrollTo?.({ left: active.offsetLeft - (list.clientWidth - active.offsetWidth) / 2, behavior: "smooth" });
    };
    place();
    // The first position is set without travelling; only a later change of segment slides.
    const frame = requestAnimationFrame(() => thumb.setAttribute("data-ready", ""));
    if (typeof ResizeObserver === "undefined") return () => cancelAnimationFrame(frame);
    const observer = new ResizeObserver(place);
    observer.observe(list);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [value, tabs]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const index = tabs.findIndex((tab) => tab.id === value);
    const next = tabs[(index + step + tabs.length) % tabs.length];
    if (!next) return;
    onChange(next.id);
    listRef.current?.querySelector<HTMLElement>(`[id="${next.id}-tab"]`)?.focus();
  };

  return (
    <div ref={listRef} className="segmented" role="tablist" aria-label={ariaLabel} onKeyDown={onKeyDown}>
      <span ref={thumbRef} className="segmented-thumb" aria-hidden="true" />
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          id={`${tab.id}-tab`}
          role="tab"
          aria-selected={value === tab.id}
          aria-controls={panelId}
          tabIndex={value === tab.id ? 0 : -1}
          onClick={() => onChange(tab.id)}
          className={cn(
            "relative shrink-0 whitespace-nowrap rounded-[9px] px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--focus-ring)]",
            value === tab.id ? "text-[var(--text-1)]" : "text-[var(--text-2)] hover:text-[var(--text-1)]"
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
