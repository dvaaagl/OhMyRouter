import { useEffect, useRef, useState, type ReactNode } from "react";

import { reducedMotion } from "./motion";

/** Deterministic QR-like pattern: three finder squares and seeded data cells. Decorative only. */
export const QR_CELLS = (() => {
  const size = 21;
  const cells: Array<{ readonly x: number; readonly y: number }> = [];
  const finder = (x: number, y: number): boolean => {
    for (const [fx, fy] of [[0, 0], [14, 0], [0, 14]] as const) {
      const dx = x - fx;
      const dy = y - fy;
      if (dx >= 0 && dx < 7 && dy >= 0 && dy < 7) return dx === 0 || dx === 6 || dy === 0 || dy === 6 || (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4);
    }
    return false;
  };
  const inFinder = (x: number, y: number): boolean => (x < 8 && y < 8) || (x > 12 && y < 8) || (x < 8 && y > 12);
  let seed = 29;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      seed = (seed * 9301 + 49297) % 233280;
      if (inFinder(x, y) ? finder(x, y) : seed / 233280 > 0.52) cells.push({ x, y });
    }
  }
  return cells;
})();

const TOKENS = /("[^"\n]*"|'[^'\n]*')|((?<!:)\/\/.*|^\s*#.*)|\b(export|import|from|const|new|await|for|in|of|print|curl|claude|codex)\b/gm;

/** Colours strings, comments and keywords in a snippet; the text itself is unchanged. */
export function Tinted({ code }: { readonly code: string }) {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const match of code.matchAll(TOKENS)) {
    parts.push(code.slice(end, match.index));
    const kind = match[1] !== undefined ? "str" : match[2] !== undefined ? "rem" : "key";
    parts.push(<span key={match.index} className={kind}>{match[0]}</span>);
    end = match.index + match[0].length;
  }
  return <>{parts}{code.slice(end)}</>;
}

/** Types the streaming sample out while it is on screen, then starts over. Readable in full to assistive tech. */
export function StreamLine({ text }: { readonly text: string }) {
  const node = useRef<HTMLParagraphElement | null>(null);
  const [shown, setShown] = useState(text.length);
  useEffect(() => {
    const element = node.current;
    if (element === null || typeof IntersectionObserver !== "function" || reducedMotion()) return;
    let visible = false;
    let count = 0;
    let timer = 0;
    const observer = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
    });
    observer.observe(element);
    const tick = (): void => {
      if (visible && document.visibilityState === "visible") {
        count = count >= text.length + 40 ? 0 : count + 2;
        setShown(Math.min(count, text.length));
      }
      timer = window.setTimeout(tick, 45);
    };
    setShown(0);
    tick();
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [text]);
  return (
    <p className="stream-line" ref={node} aria-label={text}>
      <span aria-hidden="true">{text.slice(0, shown)}</span>
      <span className={shown < text.length ? "caret is-typing" : "caret"} aria-hidden="true" />
    </p>
  );
}
