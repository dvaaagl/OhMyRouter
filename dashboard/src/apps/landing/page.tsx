import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { ArrowRight, Check, Copy, KeyRound, Languages, Menu, Moon, QrCode, Radio, Route, Search, Send, Sun, Terminal, Waypoints, X } from "lucide-react";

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

function formatTokenAmount(value: number): string {
  if (value >= 1_000_000_000) return `${Math.round(value / 100_000_000) / 10}B`;
  if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`;
  if (value >= 1_000) return `${Math.round(value / 100) / 10}K`;
  return String(value);
}

interface PublicStore {
  readonly packages: readonly StorePackage[];
  readonly botUrl: string | null;
  /** False while the console sits behind an access key, so the link would only 404. */
  readonly consoleLink?: boolean;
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
type CodeTab = "curl" | "python" | "node";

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

const COLLAPSED_ROWS = 7;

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

function formatIdr(value: number): string {
  return `Rp${value.toLocaleString("id-ID")}`;
}

function formatContext(tokens: number): string {
  return tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M` : `${Math.round(tokens / 1000)}K`;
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

function BuyButton({ t, botUrl, label, packageId, quiet = false, extraClass }: { readonly t: LandingCopy; readonly botUrl: string | null; readonly label?: string; readonly packageId?: string; readonly quiet?: boolean; readonly extraClass?: string }) {
  const url = botUrl === null ? null : packageId === undefined ? botUrl : `${botUrl}?start=buy_${packageId}`;
  const className = `${quiet ? "btn btn-glass" : "btn btn-primary"}${extraClass === undefined ? "" : ` ${extraClass}`}`;
  if (url === null) {
    return (
      <button type="button" className={className} disabled title={t.buyUnset}>
        <Send size={15} aria-hidden="true" />
        {label ?? t.buyTelegram}
      </button>
    );
  }
  return (
    <a className={className} href={url} target="_blank" rel="noreferrer" {...(quiet ? {} : { "data-magnetic": "" })}>
      <Send size={15} aria-hidden="true" />
      {label ?? t.buyTelegram}
    </a>
  );
}

const MARQUEE = ["OpenAI SDK", "Anthropic SDK", "Claude Code", "Codex CLI", "Cline", "OpenCode", "Factory Droid", "Hermes Agent", "Kilo Code"];

const ROUTES = [
  { tail: "H440V92H490", y: 92, name: "A" },
  { tail: "H490", y: 200, name: "B" },
  { tail: "H440V308H490", y: 308, name: "C" },
] as const;
const ROUTE_MS = 4200;
const DOWN_MS = 1500;

/**
 * Cycles the illustrated active route so the fallback is visible: every few seconds the
 * current provider drops, flashes as down, and traffic moves to the next one. Pauses while the
 * figure is off screen or the tab is hidden; stays on the first route under reduced motion.
 */
function useFailover(target: RefObject<HTMLElement | null>): { readonly active: number; readonly down: number | null } {
  const [state, setState] = useState<{ readonly active: number; readonly down: number | null }>({ active: 0, down: null });
  useEffect(() => {
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (reduced?.matches === true) return;
    const node = target.current;
    let visible = true;
    let timer = 0;
    let clear = 0;
    const step = (): void => {
      if (visible && document.visibilityState === "visible") {
        setState((current) => ({ active: (current.active + 1) % ROUTES.length, down: current.active }));
        window.clearTimeout(clear);
        clear = window.setTimeout(() => setState((current) => ({ ...current, down: null })), DOWN_MS);
      }
      timer = window.setTimeout(step, ROUTE_MS);
    };
    timer = window.setTimeout(step, ROUTE_MS);
    // Turning reduced motion on mid-visit stops the cycle and returns to the first route.
    const onReduced = (event: MediaQueryListEvent): void => {
      if (!event.matches) return;
      window.clearTimeout(timer);
      window.clearTimeout(clear);
      setState({ active: 0, down: null });
    };
    reduced?.addEventListener?.("change", onReduced);
    const observer = node !== null && "IntersectionObserver" in window
      ? new IntersectionObserver((entries) => { visible = entries.some((entry) => entry.isIntersecting); })
      : null;
    if (node !== null) observer?.observe(node);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(clear);
      observer?.disconnect();
      reduced?.removeEventListener?.("change", onReduced);
    };
  }, [target]);
  return state;
}

/** The gateway's mechanism as one picture: one key enters one hub and fails over between providers. */
function HeroVisual({ t }: { readonly t: LandingCopy }) {
  const v = t.visual;
  const figure = useRef<HTMLElement | null>(null);
  const { active, down } = useFailover(figure);
  const route = ROUTES[active] ?? ROUTES[0];
  return (
    <figure className="flow" ref={figure} data-lg="" data-lg-band="34" data-spot="">
      <div className="flow-bar">
        <span className="flow-title">{v.title}</span>
        <code>POST /v1/chat/completions</code>
      </div>
      <svg viewBox="0 0 640 400" role="img" aria-label={v.caption}>
        <defs>
          <linearGradient id="hub-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--hub-top)" />
            <stop offset="1" stopColor="var(--hub-bottom)" />
          </linearGradient>
          <radialGradient id="hub-light" cx="0.5" cy="0.5" r="0.5">
            <stop offset="0" stopColor="var(--hub-glow)" stopOpacity="0.55" />
            <stop offset="1" stopColor="var(--hub-glow)" stopOpacity="0" />
          </radialGradient>
          <filter id="trail-blur" x="-20%" y="-50%" width="140%" height="200%">
            <feGaussianBlur stdDeviation="5" />
          </filter>
        </defs>
        <ellipse key={`glow-${active}`} className="flow-hub-glow" cx="320" cy="206" rx="150" ry="120" fill="url(#hub-light)" />
        <path className="flow-line" d="M150 200H238" />
        {ROUTES.map((item, index) => (
          <path key={item.name} className={index === active ? "flow-line is-live" : index === down ? "flow-line is-down" : "flow-line is-spare"} d={`M402 200${item.tail}`} />
        ))}
        <path key={`trail-${active}`} className="flow-pulse flow-trail" d={`M150 200H402${route.tail}`} filter="url(#trail-blur)" />
        <path key={`pulse-${active}`} className="flow-pulse" d={`M150 200H402${route.tail}`} />

        <text className="flow-label" x="24" y="150">{v.clients}</text>
        <rect className="flow-node" x="24" y="170" width="126" height="60" rx="16" />
        <text className="flow-mono flow-key-label" x="87" y="206" textAnchor="middle">API key</text>

        <rect key={`hub-${active}`} className={down === null ? "flow-hub" : "flow-hub is-switching"} x="238" y="128" width="164" height="144" rx="30" />
        <path className="flow-hub-spec" d="M266 129.5H374" />
        <g transform="translate(286 146) scale(0.3)">
          <g fill="var(--mark)">
            <path d="M21.86 159.14 A98 98 0 0 1 100 2 C114 2 127 4 141 8 L113 54.83 A47 47 0 0 0 58.65 122.35 Z" />
            <path transform="matrix(0 -1 -1 0 200 200)" d="M21.86 159.14 A98 98 0 0 1 100 2 C114 2 127 4 141 8 L113 54.83 A47 47 0 0 0 58.65 122.35 Z" />
          </g>
          <circle fill="#00D6B0" cx="166" cy="34" r="28" />
        </g>
        <text className="flow-hub-text" x="320" y="250" textAnchor="middle">Oh My Router</text>

        <text className="flow-label" x="490" y="40">{v.providers}</text>
        {ROUTES.map((item, index) => (
          <g key={item.name} className={index === active ? "flow-provider is-live" : index === down ? "flow-provider is-down" : "flow-provider"}>
            <rect className="flow-node" x="490" y={item.y - 30} width="126" height="60" rx="16" />
            <circle className="flow-dot" cx="514" cy={item.y} r="6" />
            <text className="flow-mono" x="562" y={item.y + 6} textAnchor="middle">{item.name}</text>
          </g>
        ))}
      </svg>
      <figcaption>
        <span className={down === null ? "flow-status" : "flow-status is-down"}>
          <i aria-hidden="true" />
          {down === null ? `${v.routing}: Provider ${route.name}` : v.failover}
        </span>
        <span className="flow-key"><i className="key-primary" />{v.primary}</span>
        <span className="flow-key"><i className="key-spare" />{v.fallback}</span>
        <span className="flow-note">{v.caption}</span>
      </figcaption>
    </figure>
  );
}

function Marquee({ label }: { readonly label: string }) {
  return (
    <section className="marquee" aria-label={label}>
      <ul className="sr-only">{MARQUEE.map((item) => <li key={item}>{item}</li>)}</ul>
      <div className="marquee-track" aria-hidden="true">
        {[0, 1].map((copy) => (
          <div key={copy} className="marquee-set">
            {MARQUEE.map((item) => <span key={item}><Terminal size={15} />{item}</span>)}
          </div>
        ))}
      </div>
    </section>
  );
}

/** Types a block of code out once it scrolls into view; the whole text stays readable to assistive tech. */
function TypedCode({ text }: { readonly text: string }) {
  const ref = useRef<HTMLPreElement | null>(null);
  const [shown, setShown] = useState(text.length);
  useEffect(() => {
    const node = ref.current;
    if (node === null || typeof IntersectionObserver !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true) return;
    setShown(0);
    let timer = 0;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      let count = 0;
      const step = (): void => {
        count = Math.min(text.length, count + 2);
        setShown(count);
        if (count < text.length) timer = window.setTimeout(step, 24);
      };
      step();
    }, { threshold: 0.4 });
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

const QR_CELLS = (() => {
  // A fixed decorative pattern, not a payable code.
  const cells: Array<{ readonly x: number; readonly y: number }> = [];
  let seed = 7;
  for (let y = 0; y < 13; y += 1) {
    for (let x = 0; x < 13; x += 1) {
      const finder = (x < 4 && y < 4) || (x > 8 && y < 4) || (x < 4 && y > 8);
      seed = (seed * 9301 + 49297) % 233280;
      if (!finder && seed / 233280 > 0.52) cells.push({ x, y });
    }
  }
  return cells;
})();

function Features({ t }: { readonly t: LandingCopy }) {
  const f = t.features;
  const words = f.stream.sample.split(" ");
  return (
    <section className="section" id="fitur">
      <div className="section-head" data-reveal=""><h2>{f.title}</h2><p className="lede">{f.body}</p></div>
      <div className="bento">
        <article className="tile tile-compat" data-spot="" data-reveal="" data-play="" style={{ "--i": 0 } as CSSProperties}>
          <div className="tile-art" aria-hidden="true">
            <div className="compat-pills"><span>OpenAI</span><span>Anthropic</span></div>
            <div className="compat-endpoint">
              <code>POST</code>
              <span className="compat-cycle"><code>/v1/chat/completions</code><code>/v1/responses</code><code>/v1/messages</code></span>
            </div>
          </div>
          <Waypoints size={18} aria-hidden="true" className="tile-icon" />
          <h3>{f.compat.title}</h3>
          <p>{f.compat.body}</p>
        </article>
        <article className="tile tile-failover" data-spot="" data-reveal="" data-play="" style={{ "--i": 1 } as CSSProperties}>
          <div className="tile-art" aria-hidden="true">
            <div className="fo-row"><i className="fo-dot" /><i className="fo-dot" /><i className="fo-dot" /></div>
            <div className="fo-ring" />
          </div>
          <Route size={18} aria-hidden="true" className="tile-icon" />
          <h3>{f.failover.title}</h3>
          <p>{f.failover.body}</p>
        </article>
        <article className="tile tile-stream" data-spot="" data-reveal="" data-play="" style={{ "--i": 2 } as CSSProperties}>
          <div className="tile-art" aria-hidden="true">
            <p className="stream-text">
              {words.map((word, index) => <span key={`${word}-${index}`} style={{ "--w": index } as CSSProperties}>{word} </span>)}
            </p>
          </div>
          <Radio size={18} aria-hidden="true" className="tile-icon" />
          <h3>{f.stream.title}</h3>
          <p>{f.stream.body}</p>
        </article>
        <article className="tile tile-qris" data-spot="" data-reveal="" data-play="" style={{ "--i": 3 } as CSSProperties}>
          <div className="tile-art" aria-hidden="true">
            <div className="qr">
              <svg viewBox="0 0 13 13">
                <path d="M0 0h4v4H0zM1 1v2h2V1zM9 0h4v4H9zM10 1v2h2V1zM0 9h4v4H0zM1 10v2h2v-2z" fillRule="evenodd" />
                {QR_CELLS.map((cell) => <rect key={`${cell.x}-${cell.y}`} x={cell.x} y={cell.y} width="1" height="1" />)}
              </svg>
              <i className="qr-scan" />
            </div>
          </div>
          <QrCode size={18} aria-hidden="true" className="tile-icon" />
          <h3>{f.qris.title}</h3>
          <p>{f.qris.body}</p>
        </article>
        <article className="tile tile-telegram" data-spot="" data-reveal="" data-play="" style={{ "--i": 4 } as CSSProperties}>
          <div className="tile-art" aria-hidden="true">
            <div className="chat">
              <span className="bubble bubble-in"><Check size={13} />{f.telegram.paid}</span>
              <span className="bubble bubble-in">{f.telegram.key}: <code>sk-••••••••</code></span>
            </div>
          </div>
          <KeyRound size={18} aria-hidden="true" className="tile-icon" />
          <h3>{f.telegram.title}</h3>
          <p>{f.telegram.body}</p>
        </article>
        <article className="tile tile-tools" data-spot="" data-reveal="" data-play="" style={{ "--i": 5 } as CSSProperties}>
          <div className="tile-art" aria-hidden="true">
            <div className="tool-chips">
              {["Claude Code", "Cline", "OpenCode", "Codex CLI", "Kilo Code", "Droid"].map((name, index) => <span key={name} style={{ "--c": index } as CSSProperties}>{name}</span>)}
            </div>
          </div>
          <Terminal size={18} aria-hidden="true" className="tile-icon" />
          <h3>{f.tools.title}</h3>
          <p>{f.tools.body}</p>
        </article>
      </div>
    </section>
  );
}

function CatalogBoard({ t }: { readonly t: LandingCopy }) {
  const [state, setState] = useState<CatalogState>({ status: "loading" });
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { copied, copy } = useCopy();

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

  const entries = state.status === "ready" ? state.entries : [];
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === "") return entries;
    return entries.filter((entry) => `${entry.id} ${entry.provider} ${entry.name ?? ""}`.toLowerCase().includes(needle));
  }, [entries, query]);
  const visible = expanded || query.trim() !== "" ? filtered : filtered.slice(0, COLLAPSED_ROWS);

  return (
    <div className="board" id="model" data-spot="" data-reveal="">
      <div className="board-head">
        <div>
          <h2 className="board-title">{t.catalog.title}</h2>
          <p className="board-body">{t.catalog.body}</p>
        </div>
        <label className="board-search">
          <Search size={15} aria-hidden="true" />
          <span className="sr-only">{t.catalog.search}</span>
          <input type="search" value={query} placeholder={t.catalog.search} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </div>

      {state.status === "loading" && <p className="board-state" role="status">{t.catalog.loading}</p>}
      {state.status === "error" && (
        <div className="board-state" role="alert">
          <p>{t.catalog.error}</p>
          <button type="button" className="btn btn-glass btn-small" onClick={() => setAttempt((value) => value + 1)}>{t.catalog.retry}</button>
        </div>
      )}
      {state.status === "ready" && entries.length === 0 && <p className="board-state">{t.catalog.empty}</p>}
      {state.status === "ready" && entries.length > 0 && filtered.length === 0 && <p className="board-state">{t.catalog.noMatch}</p>}

      {visible.length > 0 && (
        <ul className="board-rows">
          {visible.map((entry) => (
            <li key={entry.id}>
              <button type="button" className="board-row" onClick={() => copy(entry.id, entry.id)} title={t.catalog.copyHint}>
                <span className="board-id">{entry.id}</span>
                {entry.contextTokens !== null && <span className="board-meta">{formatContext(entry.contextTokens)} {t.catalog.context}</span>}
                <span className="board-copy" aria-live="polite">
                  {copied === entry.id ? <><Check size={14} aria-hidden="true" />{t.catalog.copied}</> : <Copy size={14} aria-label={t.catalog.copyHint} />}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {state.status === "ready" && entries.length > 0 && (
        <div className="board-foot">
          <span>{t.catalog.count(visible.length, entries.length)}</span>
          {!expanded && query.trim() === "" && entries.length > COLLAPSED_ROWS
            ? <button type="button" className="link-button" onClick={() => setExpanded(true)}>{t.catalog.showAll(entries.length)}</button>
            : <span>{t.catalog.copyHint}</span>}
        </div>
      )}
    </div>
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
      <div className="section-head" data-reveal=""><h2>{t.guide.title}</h2><p className="lede">{t.guide.body}</p></div>
      <div className="guide-grid" data-reveal="">
        <div className="code-panel">
          <div className="code-bar">
            <div role="tablist" aria-label={t.nav.guide} className="code-tabs">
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
        <dl className="endpoints" data-spot="">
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
      <div className="claude-row" data-reveal="">
        <div>
          <h3>{t.guide.claudeTitle}</h3>
          <p>{t.guide.claudeBody}</p>
        </div>
        <div className="code-panel">
          <div className="code-bar">
            <span className="code-name">Claude Code</span>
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

/** Splits a headline line into words that rise in one after another. */
function Words({ text, offset = 0 }: { readonly text: string; readonly offset?: number }) {
  return (
    <>
      {text.split(" ").map((word, index) => (
        <span key={`${word}-${index}`} className="word" style={{ "--d": offset + index } as CSSProperties}>{word}{" "}</span>
      ))}
    </>
  );
}

/**
 * The public sales page: router-map hero, features, live catalog, packages, chat checkout,
 * integration guide, and FAQ, in sharp liquid glass.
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
  const cheapest = store.packages[0];
  const perToken = store.packages.some((plan) => plan.kind === "token");
  useLandingMotion(root);

  useEffect(() => {
    document.documentElement.lang = lang;
    writeStored("omop.lang", lang);
  }, [lang]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute("content", theme === "dark" ? "#05060a" : "#e4eaf4");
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
      <div className="ambient" aria-hidden="true"><i /><i /><i /></div>
      <div className="grid-floor" aria-hidden="true" />
      <a className="skip-link" href="#konten">{t.a11y.skip}</a>
      <header className="site-header">
        <div className="site-header-inner" data-lg="" data-lg-band="18" data-spot="">
          <a href="#konten" className="brand" aria-label="Oh My Router">
            <RouterMark size={30} />
            <span className="brand-text">
              <strong>Oh My Router</strong>
            </span>
          </a>
          <nav className={menuOpen ? "site-nav is-open" : "site-nav"}>
            {navItems.map((item) => <a key={item.href} href={item.href} onClick={() => setMenuOpen(false)}>{item.label}</a>)}
            {store.consoleLink === true && <a href="/console/login">{t.nav.console}</a>}
          </nav>
          <div className="site-actions">
            <button type="button" className="icon-button" aria-label={t.a11y.lang} onClick={() => setLang(lang === "id" ? "en" : "id")}>
              <Languages size={16} aria-hidden="true" />
              <span>{lang === "id" ? "ID" : "EN"}</span>
            </button>
            <button type="button" className="icon-button" aria-label={theme === "dark" ? t.a11y.toLight : t.a11y.toDark} onClick={() => { const next = theme === "dark" ? "light" : "dark"; writeStored("omop.theme", next); setTheme(next); }}>
              {theme === "dark" ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
            </button>
            <BuyButton t={t} botUrl={store.botUrl} label="Telegram" extraClass="header-cta" />
            <button type="button" className="icon-button menu-toggle" aria-label={t.a11y.menu} aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
              {menuOpen ? <X size={16} aria-hidden="true" /> : <Menu size={16} aria-hidden="true" />}
            </button>
          </div>
        </div>
      </header>

      <main id="konten">
        <section className="hero">
          <div className="hero-copy">
            <h1>
              <span className="hero-line"><Words text={t.heroTitle[0]} /></span>
              <span className="hero-line hero-accent"><Words text={t.heroTitle[1]} offset={2} /></span>
            </h1>
            <p className="hero-body">{t.heroBody}</p>
            <div className="hero-actions">
              <BuyButton t={t} botUrl={store.botUrl} />
              <a className="btn btn-glass" href="#panduan">{t.heroGuide}<ArrowRight size={15} aria-hidden="true" /></a>
            </div>
            {cheapest !== undefined && <p className="hero-price">{t.heroPrice(formatIdr(cheapest.priceIdr), perToken)}</p>}
          </div>
          <div className="hero-stage" data-tilt="">
            <HeroVisual t={t} />
          </div>
        </section>

        <Marquee label={t.visual.marquee} />

        <Features t={t} />

        <section className="section section-catalog"><CatalogBoard t={t} /></section>

        <section className="section" id="harga">
          <div className="section-head" data-reveal=""><h2>{perToken ? t.pricing.title : t.pricing.titleUnlimited}</h2><p className="lede">{t.pricing.body}</p></div>
          <div className="plans">
            {store.packages.map((plan, index) => (
              <article key={plan.id} className={plan.recommended ? "plan is-recommended" : "plan"} data-spot="" data-reveal="" style={{ "--i": index } as CSSProperties}>
                <div className="plan-top">
                  <h3>{plan.name}</h3>
                  {plan.recommended && <span className="plan-flag">{t.pricing.recommended}</span>}
                </div>
                <p className="plan-price">{formatIdr(plan.priceIdr)}</p>
                <dl>
                  <div><dt>{t.pricing.quota}</dt><dd>{plan.kind === "token" && typeof plan.tokenQuota === "number" ? t.pricing.tokenBalance(formatTokenAmount(plan.tokenQuota)) : typeof plan.fairUseDailyTokens === "number" ? t.pricing.fairUse(formatTokenAmount(plan.fairUseDailyTokens)) : t.pricing.tokens}</dd></div>
                  <div><dt>{t.pricing.active}</dt><dd>{plan.activeDays} {t.pricing.days}</dd></div>
                  <div><dt>{t.pricing.parallel}</dt><dd>{plan.parallelRequests}</dd></div>
                </dl>
                <BuyButton t={t} botUrl={store.botUrl} packageId={plan.id} quiet={!plan.recommended} />
              </article>
            ))}
          </div>
          <p className="fineprint">{perToken ? t.pricing.note : t.pricing.noteUnlimited}{store.botUrl === null ? ` ${t.pricing.unset}` : ""}</p>
        </section>

        <section className="section" id="beli">
          <div className="section-head" data-reveal=""><h2>{t.buy.title}</h2><p className="lede">{t.buy.body}</p></div>
          <ol className="steps" data-reveal="">
            {t.buy.steps.map((step, index) => (
              <li key={step.title} style={{ "--i": index } as CSSProperties}>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <Guide t={t} />

        <section className="section" id="faq">
          <div className="section-head" data-reveal=""><h2>{t.faq.title}</h2></div>
          <div className="faq-grid">
            <div className="faq-list" data-reveal="">
              {t.faq.items.map((item) => (
                <details key={item.q}>
                  <summary>{item.q}</summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
            <div className="errors" data-spot="" data-reveal="">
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
          <div className="closing-stage" data-reveal="">
            <div className="closing-logo" aria-hidden="true"><RouterMark size={420} /></div>
            <div className="closing-card" data-lg="" data-lg-band="40" data-spot="">
              <h2>{t.closing.title}</h2>
              <p>{t.closing.body}</p>
              <BuyButton t={t} botUrl={store.botUrl} />
            </div>
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="site-footer-inner">
          <div className="brand">
            <RouterMark size={26} />
            <span className="brand-text"><strong>Oh My Router</strong></span>
          </div>
          <p>{t.footer.tagline}</p>
          <p className="footer-rights">© {new Date().getFullYear()} {t.footer.rights}</p>
        </div>
      </footer>
    </div>
  );
}
