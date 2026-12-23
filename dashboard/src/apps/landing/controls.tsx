import { useLayoutEffect, useRef, useState } from "react";
import { Check, Copy, Send } from "lucide-react";

import type { LandingCopy } from "./copy";

interface BuyButtonProps {
  readonly t: LandingCopy;
  readonly botUrl: string | null;
  readonly label?: string;
  readonly packageId?: string;
  readonly variant?: "blue" | "clear";
  readonly extraClass?: string;
}

/** Opens the Telegram bot, straight on a package when one is given; disabled until a bot is set. */
export function BuyButton({ t, botUrl, label, packageId, variant = "blue", extraClass }: BuyButtonProps) {
  const className = `btn btn-${variant}${extraClass === undefined ? "" : ` ${extraClass}`}`;
  const body = (
    <>
      <Send size={15} aria-hidden="true" />
      <span>{label ?? t.buyTelegram}</span>
    </>
  );
  if (botUrl === null) return <button type="button" className={className} disabled title={t.buyUnset}>{body}</button>;
  return <a className={className} href={packageId === undefined ? botUrl : `${botUrl}?start=buy_${packageId}`} target="_blank" rel="noreferrer">{body}</a>;
}

/** A copy button that confirms in place. */
export function CopyButton({ t, done, onCopy }: { readonly t: LandingCopy; readonly done: boolean; readonly onCopy: () => void }) {
  return (
    <button type="button" className="copy" onClick={onCopy}>
      {done ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      <span aria-live="polite">{done ? t.stage.copied : t.stage.copy}</span>
    </button>
  );
}

interface PickerProps {
  readonly label: string;
  readonly value: string;
  readonly options: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly onChange: (id: string) => void;
  readonly panelId: string;
}

/** Tabs with one glass thumb that slides and stretches to the chosen option. */
export function Picker({ label, value, options, onChange, panelId }: PickerProps) {
  const list = useRef<HTMLDivElement | null>(null);
  const [thumb, setThumb] = useState({ x: 0, width: 0 });
  useLayoutEffect(() => {
    const node = list.current;
    if (node === null) return;
    const place = (): void => {
      const active = node.querySelector<HTMLElement>('[aria-selected="true"]');
      if (active !== null) setThumb({ x: active.offsetLeft, width: active.offsetWidth });
    };
    place();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(place);
    observer.observe(node);
    return () => observer.disconnect();
  }, [value]);

  const move = (step: number): void => {
    const index = options.findIndex((option) => option.id === value);
    const next = options[(index + step + options.length) % options.length];
    if (next === undefined) return;
    onChange(next.id);
    list.current?.querySelector<HTMLElement>(`[data-id="${next.id}"]`)?.focus();
  };

  return (
    <div
      className="picker"
      role="tablist"
      aria-label={label}
      ref={list}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") move(1);
        if (event.key === "ArrowLeft") move(-1);
      }}
    >
      <i className="picker-thumb" aria-hidden="true" style={{ transform: `translateX(${thumb.x}px)`, width: thumb.width }} />
      {options.map((option) => (
        <button key={option.id} type="button" role="tab" data-id={option.id} aria-selected={option.id === value} aria-controls={panelId} tabIndex={option.id === value ? 0 : -1} onClick={() => onChange(option.id)}>
          {option.name}
        </button>
      ))}
    </div>
  );
}
