import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowRight, Check, Copy, Languages, Menu, Moon, Search, Send, Sun, X } from "lucide-react";

import { COPY, type Lang, type LandingCopy } from "./copy";
import { useLandingMotion } from "./motion";
import { RouterMark } from "./router-mark";

type Theme = "light" | "dark";

interface StorePackage {
  readonly id: string;
  readonly name: string;
  readonly priceIdr: number;
  readonly activeDays: number;
  readonly parallelRequests: number;
  readonly recommended: boolean;
  /** Missing on older servers, which only sold unlimited packages. */
  readonly kind?: "unlimited" | "token";
  readonly tokenQuota?: number | null;
  readonly fairUseDailyTokens?: number | null;
}

interface PublicStore {
  readonly packages: readonly StorePackage[];
  readonly botUrl: string | null;
  /** False while the console sits behind an access key, so the link would only 404. */
  readonly consoleLink?: boolean;
}

interface CatalogEntry {
  readonly id: string;
  readonly provider: string;
  readonly name: string | null;
  readonly contextTokens: number | null;
}

type CatalogState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly entries: readonly CatalogEntry[] };

type CodeTab = "curl" | "python" | "node";

const COLLAPSED_ROWS = 7;

function formatTokenAmount(value: number): string {
  if (value >= 1_000_000_000) return `${Math.round(value / 100_000_000) / 10}B`;
  if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`;
  if (value >= 1_000) return `${Math.round(value / 100) / 10}K`;
  return String(value);
}

function formatIdr(value: number): string {
  return `Rp${value.toLocaleString("id-ID")}`;
}

function formatContext(tokens: number): string {
  return tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M` : `${Math.round(tokens / 1000)}K`;
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Preferences are a convenience; private windows may refuse storage.
  }
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function useStore(): PublicStore {
  const [store, setStore] = useState<PublicStore>({ packages: [], botUrl: null });
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/v1/store", { signal: controller.signal })
      .then(async (response) => {
        if (response.ok) setStore((await response.json()) as PublicStore);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  return store;
}

function useCatalog(): { readonly state: CatalogState; readonly retry: () => void } {
  const [state, setState] = useState<CatalogState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    void fetch("/v1/catalog", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const body = (await response.json()) as { readonly data: readonly CatalogEntry[] };
        setState({ status: "ready", entries: body.data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: "error" });
      });
    return () => controller.abort();
  }, [attempt]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { state, retry };
}

function useCopy(): { readonly copied: string | null; readonly copy: (key: string, text: string) => void } {
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const timer = window.setTimeout(() => setCopied(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = useCallback((key: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => setCopied(key)).catch(() => undefined);
  }, []);
  return { copied, copy };
}

function BuyButton({ t, botUrl, label, packageId, outline = false, extraClass }: { readonly t: LandingCopy; readonly botUrl: string | null; readonly label?: string; readonly packageId?: string; readonly outline?: boolean; readonly extraClass?: string }) {
  const url = botUrl === null ? null : packageId === undefined ? botUrl : `${botUrl}?start=buy_${packageId}`;
  const className = `${outline ? "btn btn-line" : "btn btn-ink"}${extraClass === undefined ? "" : ` ${extraClass}`}`;
  const body = (
    <>
      <Send size={15} aria-hidden="true" />
      <span>{label ?? t.buyTelegram}</span>
    </>
  );
  if (url === null) {
    return <button type="button" className={className} disabled title={t.buyUnset}>{body}</button>;
  }
  return <a className={className} href={url} target="_blank" rel="noreferrer">{body}</a>;
}

/** Thin bars for a decorative barcode; fixed so every render prints the same strip. */
const BARS = (() => {
  const bars: Array<{ readonly x: number; readonly w: number }> = [];
  let seed = 11;
  let x = 0;
  while (x < 236) {
    seed = (seed * 9301 + 49297) % 233280;
    const w = 1 + Math.floor((seed / 233280) * 3.4);
    bars.push({ x, w });
    seed = (seed * 9301 + 49297) % 233280;
    x += w + 1 + Math.floor((seed / 233280) * 2.6);
  }
  return bars;
})();

function Barcode({ className }: { readonly className?: string }) {
  return (
    <svg className={className === undefined ? "barcode" : `barcode ${className}`} viewBox="0 0 240 40" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {BARS.map((bar) => <rect key={bar.x} x={bar.x + 2} y="0" width={bar.w} height="40" />)}
    </svg>
  );
}

type ReceiptLine =
  | { readonly kind: "brand" }
  | { readonly kind: "center"; readonly text: string }
  | { readonly kind: "rule"; readonly double?: boolean }
  | { readonly kind: "kv"; readonly k: string; readonly v: string; readonly strong?: boolean }
  | { readonly kind: "label"; readonly text: string }
  | { readonly kind: "route"; readonly name: string; readonly code: string; readonly down: boolean }
  | { readonly kind: "barcode" }
  | { readonly kind: "note"; readonly text: string };

/** Which provider fails on each printed receipt: one failover, a direct hit, then a double fallback. */
const SCENARIOS: ReadonlyArray<ReadonlyArray<{ readonly name: string; readonly code: string; readonly down: boolean }>> = [
  [{ name: "provider A", code: "503", down: true }, { name: "provider B", code: "200", down: false }],
  [{ name: "provider A", code: "200", down: false }],
  [{ name: "provider A", code: "502", down: true }, { name: "provider B", code: "503", down: true }, { name: "provider C", code: "200", down: false }],
];

function receiptLines(t: LandingCopy, scenario: number, model: string, host: string, stamp: string, unlimited: boolean): readonly ReceiptLine[] {
  const r = t.receipt;
  const routes = SCENARIOS[scenario % SCENARIOS.length] ?? SCENARIOS[0] ?? [];
  return [
    { kind: "brand" },
    { kind: "center", text: host },
    { kind: "rule" },
    { kind: "kv", k: r.heading, v: stamp },
    { kind: "kv", k: "POST", v: "/v1/chat/completions" },
    { kind: "kv", k: "model", v: model },
    { kind: "kv", k: "stream", v: "true" },
    ...(unlimited ? [{ kind: "kv", k: "token", v: t.pricing.tokens } as const] : []),
    { kind: "rule" },
    { kind: "label", text: r.route },
    ...routes.map((route): ReceiptLine => ({ kind: "route", name: route.name, code: route.code, down: route.down })),
    { kind: "rule", double: true },
    { kind: "kv", k: r.status, v: `200 ${r.ok}`, strong: true },
    { kind: "rule" },
    { kind: "barcode" },
    { kind: "note", text: t.visual.caption },
  ];
}

/** How long the head lingers on a line: route lines wait on the upstream, the rest print fast. */
function lineDelay(line: ReceiptLine): number {
  if (line.kind === "route") return 720;
  if (line.kind === "barcode") return 260;
  return 120;
}

const HOLD_MS = 4200;
const TEAR_MS = 650;

/**
 * The signature: a till printer that prints one request receipt line by line. A provider that
 * fails is struck through the moment the next route prints, then the receipt is torn off and the
 * next request prints. Pauses off screen or in a hidden tab; reduced motion shows one finished receipt.
 */
function ReceiptPrinter({ t, model, unlimited }: { readonly t: LandingCopy; readonly model: string; readonly unlimited: boolean }) {
  const stage = useRef<HTMLDivElement | null>(null);
  const lens = useRef<HTMLDivElement | null>(null);
  const [scenario, setScenario] = useState(0);
  const [printed, setPrinted] = useState(Number.POSITIVE_INFINITY);
  const [torn, setTorn] = useState(false);
  const [printing, setPrinting] = useState(false);
  const host = window.location.host || "router.ohmyomop.biz.id";
  const stamp = useMemo(() => {
    const now = new Date();
    const pad = (value: number): string => String(value).padStart(2, "0");
    return `#${String(1040 + scenario).padStart(5, "0")} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  }, [scenario]);
  const lines = receiptLines(t, scenario, model, host, stamp, unlimited);
  const linesRef = useRef(lines);
  linesRef.current = lines;

  useEffect(() => {
    const node = stage.current;
    if (node === null || typeof IntersectionObserver !== "function" || prefersReducedMotion()) return;
    let visible = false;
    let timer = 0;
    let count = 0;
    let cycle = 0;
    const observer = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
    });
    observer.observe(node);
    const schedule = (fn: () => void, ms: number): void => {
      timer = window.setTimeout(() => {
        if (!visible || document.visibilityState !== "visible") {
          schedule(fn, 400);
          return;
        }
        fn();
      }, ms);
    };
    const printNext = (): void => {
      const current = linesRef.current;
      if (count >= current.length) {
        setPrinting(false);
        schedule(() => {
          setTorn(true);
          timer = window.setTimeout(() => {
            cycle += 1;
            count = 0;
            setScenario(cycle);
            setPrinted(0);
            setTorn(false);
            setPrinting(true);
            schedule(printNext, 380);
          }, TEAR_MS);
        }, HOLD_MS);
        return;
      }
      count += 1;
      setPrinted(count);
      schedule(printNext, lineDelay(current[count - 1] ?? { kind: "brand" }));
    };
    setPrinted(0);
    setPrinting(true);
    schedule(printNext, 500);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  const follow = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const box = stage.current?.getBoundingClientRect();
    const glass = lens.current;
    if (box === undefined || glass === null || event.pointerType !== "mouse") return;
    glass.classList.add("is-follow");
    glass.style.setProperty("--lx", `${Math.round(event.clientX - box.left - glass.offsetWidth / 2)}px`);
    glass.style.setProperty("--ly", `${Math.round(event.clientY - box.top - glass.offsetHeight / 2)}px`);
  };
  const release = (): void => lens.current?.classList.remove("is-follow");

  const routeRows = lines.flatMap((line, index) => (line.kind === "route" ? [index] : []));
  return (
    <figure className="till" aria-label={t.receipt.printing}>
      <div className="till-stage" ref={stage} onPointerMove={follow} onPointerLeave={release}>
        <div className={torn ? "paper paper-receipt is-torn" : "paper paper-receipt"} key={scenario}>
          {lines.map((line, index) => {
            if (index >= printed) return null;
            const nextRoute = routeRows.find((row) => row > index);
            const struck = line.kind === "route" && line.down && (nextRoute === undefined ? printed > index + 1 : printed > nextRoute);
            const key = `${scenario}-${index}`;
            switch (line.kind) {
              case "brand":
                return <div key={key} className="rl rl-brand"><RouterMark size={26} /><strong>OH MY ROUTER</strong></div>;
              case "center":
                return <div key={key} className="rl rl-center">{line.text}</div>;
              case "rule":
                return <div key={key} className={line.double ? "rl rl-rule is-double" : "rl rl-rule"} aria-hidden="true" />;
              case "kv":
                return <div key={key} className={line.strong ? "rl rl-kv is-strong" : "rl rl-kv"}><span>{line.k}</span><span>{line.v}</span></div>;
              case "label":
                return <div key={key} className="rl rl-label">{line.text}</div>;
              case "route":
                return (
                  <div key={key} className={struck ? "rl rl-route is-struck" : line.down ? "rl rl-route is-down" : "rl rl-route is-ok"}>
                    <span>{line.name}</span>
                    <i aria-hidden="true" />
                    <span>{line.code} {line.down ? t.receipt.failed : t.receipt.ok}</span>
                  </div>
                );
              case "barcode":
                return <div key={key} className="rl rl-barcode"><Barcode /></div>;
              case "note":
                return <div key={key} className="rl rl-note">{line.text}</div>;
            }
          })}
        </div>
        <div className="lens" ref={lens} data-lg="" data-lg-band="10" data-lg-strength="7" aria-hidden="true" />
      </div>
      <div className={printing ? "printer is-printing" : "printer"} aria-hidden="true">
        <span className="printer-slot" />
        <span className="printer-led" />
        <span className="printer-name">OMR-80</span>
      </div>
    </figure>
  );
}

const TOOLS = ["Claude Code", "Cline", "OpenCode", "Codex CLI", "Kilo Code", "Factory Droid", "Hermes Agent", "OpenAI SDK", "Anthropic SDK"];

function Itemization({ t, botUrl }: { readonly t: LandingCopy; readonly botUrl: string | null }) {
  const f = t.features;
  const handle = botUrl?.match(/t\.me\/([\w_]+)/)?.[1];
  const items = [
    { title: f.compat.title, body: f.compat.body, value: ["/v1/chat/completions", "/v1/responses", "/v1/messages"] },
    { title: f.failover.title, body: f.failover.body, value: ["A  503", "B  200"] },
    { title: f.stream.title, body: f.stream.body, value: ['"stream": true'] },
    { title: f.qris.title, body: f.qris.body, value: ["QRIS"] },
    { title: f.telegram.title, body: f.telegram.body, value: [handle === undefined ? "Telegram" : `@${handle}`] },
    { title: f.tools.title, body: f.tools.body, value: ["Claude Code", "Cline", "OpenCode"] },
  ];
  return (
    <section className="section" id="fitur">
      <div className="section-head"><h2>{f.title}</h2><p className="lede">{f.body}</p></div>
      <ol className="items" data-reveal="">
        {items.map((item, index) => (
          <li key={item.title} className="item" style={{ "--i": index } as CSSProperties}>
            <h3>{item.title}</h3>
            <p>{item.body}</p>
            <span className="item-value">
              {item.value.map((value, row) => (
                <code key={value} className={index === 1 && row === 0 ? "is-struck" : undefined}>{value}</code>
              ))}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function CatalogReceipt({ t, state, retry }: { readonly t: LandingCopy; readonly state: CatalogState; readonly retry: () => void }) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const { copied, copy } = useCopy();
  const entries = state.status === "ready" ? state.entries : [];
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === "") return entries;
    return entries.filter((entry) => `${entry.id} ${entry.provider} ${entry.name ?? ""}`.toLowerCase().includes(needle));
  }, [entries, query]);
  const visible = expanded || query.trim() !== "" ? filtered : filtered.slice(0, COLLAPSED_ROWS);

  return (
    <section className="section section-catalog" id="model">
      <div className="catalog" data-reveal="">
        <div className="catalog-copy">
          <h2>{t.catalog.title}</h2>
          <p className="lede">{t.catalog.body}</p>
          <label className="search">
            <Search size={16} aria-hidden="true" />
            <span className="sr-only">{t.catalog.search}</span>
            <input type="search" value={query} placeholder={t.catalog.search} onChange={(event) => setQuery(event.target.value)} />
          </label>
        </div>
        <div className="paper paper-list">
          <div className="list-head" aria-hidden="true"><span>MODEL ID</span><span>{t.catalog.context.toUpperCase()}</span></div>
          {state.status === "loading" && <p className="list-state" role="status">{t.catalog.loading}</p>}
          {state.status === "error" && (
            <div className="list-state" role="alert">
              <p>{t.catalog.error}</p>
              <button type="button" className="btn btn-paper btn-small" onClick={retry}>{t.catalog.retry}</button>
            </div>
          )}
          {state.status === "ready" && entries.length === 0 && <p className="list-state">{t.catalog.empty}</p>}
          {state.status === "ready" && entries.length > 0 && filtered.length === 0 && <p className="list-state">{t.catalog.noMatch}</p>}
          {visible.length > 0 && (
            <ul className="list-rows">
              {visible.map((entry) => (
                <li key={entry.id}>
                  <button type="button" className="list-row" onClick={() => copy(entry.id, entry.id)} title={t.catalog.copyHint}>
                    <span className="list-id">{entry.id}</span>
                    <i aria-hidden="true" />
                    {entry.contextTokens !== null && <span className="list-meta">{formatContext(entry.contextTokens)} {t.catalog.context}</span>}
                    <span className="list-copy" aria-live="polite">
                      {copied === entry.id ? <><Check size={14} aria-hidden="true" />{t.catalog.copied}</> : <Copy size={14} aria-label={t.catalog.copyHint} />}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {state.status === "ready" && entries.length > 0 && (
            <div className="list-foot">
              <span>{t.catalog.count(visible.length, entries.length)}</span>
              {!expanded && query.trim() === "" && entries.length > COLLAPSED_ROWS
                ? <button type="button" className="link-button" onClick={() => setExpanded(true)}>{t.catalog.showAll(entries.length)}</button>
                : <span>{t.catalog.copyHint}</span>}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Pricing({ t, store, perToken }: { readonly t: LandingCopy; readonly store: PublicStore; readonly perToken: boolean }) {
  return (
    <section className="section" id="harga">
      <div className="section-head"><h2>{perToken ? t.pricing.title : t.pricing.titleUnlimited}</h2><p className="lede">{t.pricing.body}</p></div>
      <div className="rail" aria-hidden="true"><span /></div>
      <div className="slips" data-reveal="">
        {store.packages.map((plan, index) => (
          <article key={plan.id} className={plan.recommended ? "paper slip is-recommended" : "paper slip"} style={{ "--i": index, "--days": plan.activeDays } as CSSProperties}>
            <header className="slip-head">
              <h3>{plan.name}</h3>
              {plan.recommended && <span className="stamp">{t.pricing.recommended}</span>}
            </header>
            <p className="slip-price">{formatIdr(plan.priceIdr)}</p>
            <dl className="slip-rows">
              <div><dt>{t.pricing.quota}</dt><dd>{plan.kind === "token" && typeof plan.tokenQuota === "number" ? t.pricing.tokenBalance(formatTokenAmount(plan.tokenQuota)) : typeof plan.fairUseDailyTokens === "number" ? t.pricing.fairUse(formatTokenAmount(plan.fairUseDailyTokens)) : t.pricing.tokens}</dd></div>
              <div><dt>{t.pricing.active}</dt><dd>{plan.activeDays} {t.pricing.days}</dd></div>
              <div><dt>{t.pricing.parallel}</dt><dd>{plan.parallelRequests}</dd></div>
            </dl>
            <div className="days" aria-hidden="true">
              <span className="days-ruler" />
              <span className="days-label">{plan.activeDays} {t.pricing.days}</span>
            </div>
            <BuyButton t={t} botUrl={store.botUrl} packageId={plan.id} outline={!plan.recommended} />
          </article>
        ))}
      </div>
      <p className="fineprint">{perToken ? t.pricing.note : t.pricing.noteUnlimited}{store.botUrl === null ? ` ${t.pricing.unset}` : ""}</p>
    </section>
  );
}

function codeSamples(baseUrl: string, prompt: string): Readonly<Record<CodeTab, string>> {
  const escaped = prompt.replace(/"/g, '\\"');
  return {
    curl: `curl ${baseUrl}/chat/completions \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "MODEL_ID",
    "stream": true,
    "messages": [{ "role": "user", "content": "${escaped}" }]
  }'`,
    python: `from openai import OpenAI

client = OpenAI(base_url="${baseUrl}", api_key="YOUR_API_KEY")

reply = client.chat.completions.create(
    model="MODEL_ID",
    messages=[{"role": "user", "content": "${escaped}"}],
)
print(reply.choices[0].message.content)`,
    node: `import OpenAI from "openai";

const client = new OpenAI({ baseURL: "${baseUrl}", apiKey: "YOUR_API_KEY" });

const reply = await client.chat.completions.create({
  model: "MODEL_ID",
  messages: [{ role: "user", content: "${escaped}" }],
});
console.log(reply.choices[0].message.content);`,
  };
}

/** Types a block of code out once it scrolls into view; the whole text stays readable to assistive tech. */
function TypedCode({ text }: { readonly text: string }) {
  const ref = useRef<HTMLPreElement | null>(null);
  const [shown, setShown] = useState(text.length);
  useEffect(() => {
    const node = ref.current;
    if (node === null || typeof IntersectionObserver !== "function" || prefersReducedMotion()) return;
    setShown(0);
    let timer = 0;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      let count = 0;
      const step = (): void => {
        count = Math.min(text.length, count + 2);
        setShown(count);
        if (count < text.length) timer = window.setTimeout(step, 22);
      };
      step();
    }, { threshold: 0.5 });
    observer.observe(node);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [text]);
  return (
    <pre ref={ref} tabIndex={0} aria-label={text}>
      <code aria-hidden="true">{text.slice(0, shown)}<span className={shown < text.length ? "caret is-typing" : "caret"} /></code>
    </pre>
  );
}

function Guide({ t }: { readonly t: LandingCopy }) {
  const [tab, setTab] = useState<CodeTab>("curl");
  const { copied, copy } = useCopy();
  const origin = window.location.origin;
  const baseUrl = `${origin}/v1`;
  const samples = codeSamples(baseUrl, t.guide.prompt);
  const claude = `export ANTHROPIC_BASE_URL="${origin}"\nexport ANTHROPIC_AUTH_TOKEN="YOUR_API_KEY"\nclaude`;
  const endpoints = [
    { label: t.guide.baseUrl, value: baseUrl, copyable: true },
    { label: t.guide.openai, value: "POST /v1/chat/completions", copyable: false },
    { label: t.guide.anthropic, value: "POST /v1/messages", copyable: false },
    { label: t.guide.streaming, value: t.guide.streamingValue, copyable: false },
  ];

  return (
    <section className="section" id="panduan">
      <div className="section-head"><h2>{t.guide.title}</h2><p className="lede">{t.guide.body}</p></div>
      <div className="guide">
        <div className="terminal">
          <div className="terminal-bar">
            <div role="tablist" aria-label={t.nav.guide} className="tabs">
              {(["curl", "python", "node"] as const).map((name) => (
                <button key={name} type="button" role="tab" aria-selected={tab === name} className={tab === name ? "is-active" : ""} onClick={() => setTab(name)}>
                  {name === "curl" ? "cURL" : name === "python" ? "Python" : "Node"}
                </button>
              ))}
            </div>
            <button type="button" className="link-button" onClick={() => copy("sample", samples[tab])}>
              {copied === "sample" ? t.guide.copied : t.guide.copy}
            </button>
          </div>
          <pre tabIndex={0}><code>{samples[tab]}</code></pre>
        </div>
        <dl className="paper endpoints">
          {endpoints.map((endpoint) => (
            <div key={endpoint.label}>
              <dt>{endpoint.label}</dt>
              <dd>
                <code>{endpoint.value}</code>
                {endpoint.copyable && (
                  <button type="button" className="link-button" onClick={() => copy("base", endpoint.value)}>
                    {copied === "base" ? t.guide.copied : t.guide.copy}
                  </button>
                )}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="claude">
        <div>
          <h3>{t.guide.claudeTitle}</h3>
          <p>{t.guide.claudeBody}</p>
        </div>
        <div className="terminal">
          <div className="terminal-bar">
            <span className="terminal-name">claude</span>
            <button type="button" className="link-button" onClick={() => copy("claude", claude)}>
              {copied === "claude" ? t.guide.copied : t.guide.copy}
            </button>
          </div>
          <TypedCode text={claude} />
        </div>
      </div>
    </section>
  );
}

/**
 * The public sales page as a till: a request receipt printing in the hero, an itemized feature
 * list, the live catalog printed on paper, package slips whose length follows their active days,
 * tear-off checkout coupons, the integration guide, and FAQ.
 *
 * @returns The full landing page.
 */
export function LandingPage() {
  const [lang, setLang] = useState<Lang>(() => (readStored("omop.lang") === "en" ? "en" : "id"));
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === "light" ? "light" : "dark"));
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const t = COPY[lang];
  const store = useStore();
  const catalog = useCatalog();
  const cheapest = store.packages[0];
  const perToken = store.packages.some((plan) => plan.kind === "token");
  const liveModel = catalog.state.status === "ready" ? catalog.state.entries[0]?.id : undefined;
  useLandingMotion(root);

  useEffect(() => {
    document.documentElement.lang = lang;
    writeStored("omop.lang", lang);
  }, [lang]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute("content", theme === "dark" ? "#050505" : "#e7e7ea");
  }, [theme]);

  const navItems = [
    { href: "#fitur", label: lang === "id" ? "Fitur" : "Features" },
    { href: "#model", label: t.nav.models },
    { href: "#harga", label: t.nav.pricing },
    { href: "#panduan", label: t.nav.guide },
    { href: "#faq", label: t.nav.faq },
  ];

  return (
    <div className="landing" ref={root}>
      <a className="skip-link" href="#konten">{t.a11y.skip}</a>
      <header className="site-header">
        <div className="bar" data-lg="" data-lg-band="16" data-lg-strength="26">
          <a href="#konten" className="brand" aria-label="Oh My Router">
            <RouterMark size={28} />
            <strong>Oh My Router</strong>
          </a>
          <nav className={menuOpen ? "site-nav is-open" : "site-nav"}>
            {navItems.map((item) => <a key={item.href} href={item.href} onClick={() => setMenuOpen(false)}>{item.label}</a>)}
            {store.consoleLink === true && <a href="/console/login">{t.nav.console}</a>}
          </nav>
          <div className="site-actions">
            <button type="button" className="tool" aria-label={t.a11y.lang} onClick={() => setLang(lang === "id" ? "en" : "id")}>
              <Languages size={16} aria-hidden="true" />
              <span>{lang === "id" ? "ID" : "EN"}</span>
            </button>
            <button type="button" className="tool" aria-label={theme === "dark" ? t.a11y.toLight : t.a11y.toDark} onClick={() => { const next = theme === "dark" ? "light" : "dark"; writeStored("omop.theme", next); setTheme(next); }}>
              {theme === "dark" ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
            </button>
            <BuyButton t={t} botUrl={store.botUrl} label="Telegram" extraClass="header-cta" />
            <button type="button" className="tool menu-toggle" aria-label={t.a11y.menu} aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
              {menuOpen ? <X size={16} aria-hidden="true" /> : <Menu size={16} aria-hidden="true" />}
            </button>
          </div>
        </div>
      </header>

      <main id="konten">
        <section className="hero">
          <div className="hero-copy">
            <h1>
              <span className="hero-line">{t.heroTitle[0]}</span>
              <span className="hero-line hero-line-2">{t.heroTitle[1]}</span>
            </h1>
            <p className="hero-body">{t.heroBody}</p>
            <div className="hero-actions">
              <BuyButton t={t} botUrl={store.botUrl} />
              <a className="btn btn-line" href="#panduan"><span>{t.heroGuide}</span><ArrowRight size={15} aria-hidden="true" /></a>
            </div>
            {cheapest !== undefined && <p className="hero-price">{t.heroPrice(formatIdr(cheapest.priceIdr), perToken)}</p>}
          </div>
          <ReceiptPrinter t={t} model={liveModel ?? "MODEL_ID"} unlimited={store.packages.length > 0 && !perToken} />
        </section>

        <section className="tools" aria-label={t.visual.marquee}>
          <span className="tools-label">{t.receipt.tools}</span>
          <ul>{TOOLS.map((tool) => <li key={tool}>{tool}</li>)}</ul>
        </section>

        <Itemization t={t} botUrl={store.botUrl} />

        <CatalogReceipt t={t} state={catalog.state} retry={catalog.retry} />

        <Pricing t={t} store={store} perToken={perToken} />

        <section className="section" id="beli">
          <div className="section-head"><h2>{t.buy.title}</h2><p className="lede">{t.buy.body}</p></div>
          <ol className="coupons" data-reveal="">
            {t.buy.steps.map((step, index) => (
              <li key={step.title} className="paper coupon" style={{ "--i": index } as CSSProperties}>
                <h3><span className="coupon-no">{index + 1}</span>{step.title}</h3>
                <p>{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <Guide t={t} />

        <section className="section" id="faq">
          <div className="section-head"><h2>{t.faq.title}</h2></div>
          <div className="faq">
            <div className="faq-list">
              {t.faq.items.map((item) => (
                <details key={item.q}>
                  <summary>{item.q}</summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
            <div className="paper errors">
              <h3>{t.faq.errorsTitle}</h3>
              <dl>
                {t.faq.errors.map((item) => (
                  <div key={item.code}><dt>{item.code}</dt><dd>{item.text}</dd></div>
                ))}
              </dl>
            </div>
          </div>
        </section>

        <section className="closing">
          <div className="perforation" aria-hidden="true"><span>{t.receipt.perforation}</span></div>
          <h2>{t.closing.title}</h2>
          <p>{t.closing.body}</p>
          <BuyButton t={t} botUrl={store.botUrl} />
          <div className="closing-end" aria-hidden="true">
            <Barcode className="barcode-wide" />
            <span>{t.receipt.thanks}</span>
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="brand">
          <RouterMark size={22} />
          <strong>Oh My Router</strong>
        </div>
        <p>{t.footer.tagline}</p>
        <p className="footer-rights">© {new Date().getFullYear()} {t.footer.rights}</p>
      </footer>
    </div>
  );
}

