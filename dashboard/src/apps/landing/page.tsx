import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, ArrowUpRight, Check, Copy, Languages, Menu, Moon, Plus, Search, Send, Sun, X } from "lucide-react";

import { BrandMark } from "../../components/brand-logo";
import { COPY, type Lang, type LandingCopy } from "./copy";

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

function BuyButton({ t, botUrl, label, packageId, quiet = false }: { readonly t: LandingCopy; readonly botUrl: string | null; readonly label?: string; readonly packageId?: string; readonly quiet?: boolean }) {
  const url = botUrl === null ? null : packageId === undefined ? botUrl : `${botUrl}?start=buy_${packageId}`;
  const className = quiet ? "btn btn-quiet" : "btn btn-primary";
  if (url === null) {
    return (
      <button type="button" className={className} disabled title={t.buyUnset}>
        <Send size={15} aria-hidden="true" />
        {label ?? t.buyTelegram}
      </button>
    );
  }
  return (
    <a className={className} href={url} target="_blank" rel="noreferrer">
      <Send size={15} aria-hidden="true" />
      {label ?? t.buyTelegram}
    </a>
  );
}

const MARQUEE = ["OpenAI SDK", "Anthropic SDK", "Claude Code", "Codex CLI", "Cline", "OpenCode", "Factory Droid", "Hermes Agent", "Kilo Code"];

/** The gateway's mechanism as one picture: requests enter one endpoint and fail over between providers. */
function HeroVisual({ t }: { readonly t: LandingCopy }) {
  const v = t.visual;
  return (
    <figure className="flow">
      <div className="flow-bar">
        <span className="flow-title">{v.title}</span>
        <code>POST /v1/chat/completions</code>
      </div>
      <svg viewBox="0 0 640 400" role="img" aria-label={v.caption}>
        <path className="flow-line" d="M150 200H238" />
        <path className="flow-line flow-active" d="M402 200H440V92H490" />
        <path className="flow-line flow-spare" d="M402 200H490" />
        <path className="flow-line flow-spare" d="M402 200H440V308H490" />
        <path className="flow-pulse" d="M150 200H402H440V92H490" />

        <text className="flow-label" x="24" y="150">{v.clients}</text>
        <rect className="flow-node" x="24" y="170" width="126" height="60" rx="14" />
        <text className="flow-mono" x="87" y="206" textAnchor="middle">API key</text>

        <rect className="flow-hub" x="238" y="136" width="164" height="128" rx="26" />
        <g transform="translate(290 152) scale(.6)">
          <path d="M30 42 V70 H56" fill="none" stroke="currentColor" strokeWidth="12" />
          <circle cx="30" cy="27" r="15" fill="none" stroke="currentColor" strokeWidth="12" />
          <circle cx="72" cy="70" r="17" fill="#FF5B1F" />
        </g>
        <text className="flow-hub-text" x="320" y="240" textAnchor="middle">Oh My Omop</text>

        <text className="flow-label" x="490" y="34">{v.providers}</text>
        <rect className="flow-node is-primary" x="490" y="62" width="126" height="60" rx="14" />
        <text className="flow-mono" x="553" y="98" textAnchor="middle">A</text>
        <rect className="flow-node" x="490" y="170" width="126" height="60" rx="14" />
        <text className="flow-mono" x="553" y="206" textAnchor="middle">B</text>
        <rect className="flow-node" x="490" y="278" width="126" height="60" rx="14" />
        <text className="flow-mono" x="553" y="314" textAnchor="middle">C</text>
      </svg>
      <figcaption>
        <span className="flow-key"><i className="key-primary" />{v.primary}</span>
        <span className="flow-key"><i className="key-spare" />{v.fallback}</span>
        <span className="flow-note">{v.caption}</span>
      </figcaption>
    </figure>
  );
}

/**
 * Drives the page's motion through CSS variables on one frame loop: pointer position for the
 * glass sheen, and scroll position and velocity for parallax and motion blur.
 */
function useGlassMotion(): void {
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const root = document.documentElement;
    // backdrop-filter: url() only renders in Chromium; other browsers keep the plain frosted blur.
    if ("userAgentData" in navigator) root.dataset.glassDistort = "on";
    let frame = 0;
    let lastY = window.scrollY;
    let blur = 0;
    const tick = (): void => {
      const y = window.scrollY;
      const target = Math.min(7, Math.abs(y - lastY) * 0.09);
      lastY = y;
      blur += (target - blur) * 0.22;
      if (blur < 0.05) blur = 0;
      root.style.setProperty("--scroll-y", String(Math.round(y)));
      root.style.setProperty("--scroll-blur", `${blur.toFixed(2)}px`);
      frame = blur > 0 || target > 0 ? requestAnimationFrame(tick) : 0;
    };
    const wake = (): void => {
      if (frame === 0) frame = requestAnimationFrame(tick);
    };
    const onPointer = (event: PointerEvent): void => {
      root.style.setProperty("--px", `${event.clientX}px`);
      root.style.setProperty("--py", `${event.clientY}px`);
    };
    window.addEventListener("scroll", wake, { passive: true });
    window.addEventListener("pointermove", onPointer, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", wake);
      window.removeEventListener("pointermove", onPointer);
      delete root.dataset.glassDistort;
    };
  }, []);
}

function Marquee({ label }: { readonly label: string }) {
  return (
    <section className="marquee" aria-label={label}>
      <ul className="sr-only">{MARQUEE.map((item) => <li key={item}>{item}</li>)}</ul>
      <div className="marquee-track" aria-hidden="true">
        {[...MARQUEE, ...MARQUEE].map((item, index) => (
          <span key={`${item}-${index}`}><Plus size={14} />{item}</span>
        ))}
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
    <div className="board" id="model">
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
          <button type="button" className="btn btn-quiet btn-small" onClick={() => setAttempt((value) => value + 1)}>{t.catalog.retry}</button>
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
      <div className="section-head"><h2>{t.guide.title}</h2><p className="lede">{t.guide.body}</p></div>
      <div className="guide-grid">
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
        <dl className="endpoints">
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
      <div className="claude-row">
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
          <pre tabIndex={0}><code>{claude}</code></pre>
        </div>
      </div>
    </section>
  );
}

/**
 * The public sales page: live catalog, packages, chat checkout, integration guide, and FAQ.
 *
 * @returns The full landing page.
 */
export function LandingPage() {
  const [lang, setLang] = useState<Lang>(() => (readStored("omop.lang") === "en" ? "en" : "id"));
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === "light" ? "light" : "dark"));
  const [menuOpen, setMenuOpen] = useState(false);
  const t = COPY[lang];
  const store = useStore();
  const cheapest = store.packages[0];
  useGlassMotion();

  useEffect(() => {
    document.documentElement.lang = lang;
    writeStored("omop.lang", lang);
  }, [lang]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0c0d0f" : "#f5f4ef");
  }, [theme]);

  const navItems = [
    { href: "#model", label: t.nav.models },
    { href: "#harga", label: t.nav.pricing },
    { href: "#beli", label: t.nav.buy },
    { href: "#panduan", label: t.nav.guide },
    { href: "#faq", label: t.nav.faq },
  ];

  return (
    <div className="landing">
      <div className="ambient" aria-hidden="true"><i /><i /><i /></div>
      <svg className="glass-defs" aria-hidden="true" focusable="false">
        <filter id="glass-distort" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.012 0.018" numOctaves="2" seed="7" result="noise" />
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="34" xChannelSelector="R" yChannelSelector="G" />
          <feGaussianBlur stdDeviation="14" />
        </filter>
      </svg>
      <a className="skip-link" href="#konten">{t.a11y.skip}</a>
      <header className="site-header">
        <div className="site-header-inner">
          <a href="#konten" className="brand" aria-label="Oh My Omop">
            <BrandMark size={34} />
            <span className="brand-text">
              <strong>Oh My Omop</strong>
              <small>ROUTER GATEWAY</small>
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
            <a className="btn btn-invert header-cta" href="#harga">{t.nav.pricing}<ArrowUpRight size={15} aria-hidden="true" /></a>
            <button type="button" className="icon-button menu-toggle" aria-label={t.a11y.menu} aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
              {menuOpen ? <X size={16} aria-hidden="true" /> : <Menu size={16} aria-hidden="true" />}
            </button>
          </div>
        </div>
      </header>

      <main id="konten">
        <section className="hero">
          <div className="hero-copy">
            <h1><span>{t.heroTitle[0]}</span> <em>{t.heroTitle[1]}</em></h1>
            <p className="hero-body">{t.heroBody}</p>
            <div className="hero-actions">
              <BuyButton t={t} botUrl={store.botUrl} />
              <a className="btn btn-quiet" href="#panduan">{t.heroGuide}<ArrowRight size={15} aria-hidden="true" /></a>
            </div>
            {cheapest !== undefined && <p className="hero-price">{t.heroPrice(formatIdr(cheapest.priceIdr))}</p>}
          </div>
          <HeroVisual t={t} />
        </section>

        <Marquee label={t.visual.marquee} />

        <section className="section section-catalog"><CatalogBoard t={t} /></section>

        <section className="section" id="harga">
          <div className="section-head"><h2>{t.pricing.title}</h2><p className="lede">{t.pricing.body}</p></div>
          <div className="plans">
            {store.packages.map((plan) => (
              <article key={plan.id} className={plan.recommended ? "plan is-recommended" : "plan"}>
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
          <p className="fineprint">{t.pricing.note}{store.botUrl === null ? ` ${t.pricing.unset}` : ""}</p>
        </section>

        <section className="section" id="beli">
          <div>
            <div className="section-head"><h2>{t.buy.title}</h2><p className="lede">{t.buy.body}</p></div>
            <ol className="steps">
              {t.buy.steps.map((step) => (
                <li key={step.title}>
                  <h3>{step.title}</h3>
                  <p>{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <Guide t={t} />

        <section className="section" id="faq">
          <div className="section-head"><h2>{t.faq.title}</h2></div>
          <div className="faq-grid">
            <div className="faq-list">
              {t.faq.items.map((item) => (
                <details key={item.q}>
                  <summary>{item.q}</summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
            <div className="errors">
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
          <h2>{t.closing.title}</h2>
          <p>{t.closing.body}</p>
          <BuyButton t={t} botUrl={store.botUrl} />
        </section>
      </main>

      <footer className="site-footer">
        <div className="site-footer-inner">
          <div className="brand">
            <BrandMark size={28} />
            <span className="brand-text"><strong>Oh My Omop</strong><small>ROUTER GATEWAY</small></span>
          </div>
          <p>{t.footer.tagline}</p>
          <p className="footer-rights">© {new Date().getFullYear()} {t.footer.rights}</p>
        </div>
      </footer>
    </div>
  );
}
