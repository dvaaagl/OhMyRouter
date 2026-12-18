import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, Braces, Check, Copy, Cpu, GitBranch, KeyRound, Languages, Menu, MessageSquareCode, Moon, QrCode, Radio, Search, Send, ShieldCheck, Sparkles, Sun, Terminal, Workflow, X, Zap } from "lucide-react";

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
  /** Set on reseller plans; missing on older servers. */
  readonly resellerSlots?: number | null;
  readonly maxIps?: number | null;
}

/** Reseller plans are sold apart from the ordinary ones. */
const isReseller = (plan: StorePackage): boolean => typeof plan.resellerSlots === "number";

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
type AgentId = "claude" | "codex" | "opencode" | "cline";

const COLLAPSED_MODELS = 9;
const TOOLS = ["Claude Code", "Codex CLI", "OpenCode", "Cline", "Kilo Code", "Factory Droid", "Hermes Agent", "OpenAI SDK", "Anthropic SDK"];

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

function BuyButton({ t, botUrl, label, packageId, variant = "ink", extraClass }: { readonly t: LandingCopy; readonly botUrl: string | null; readonly label?: string; readonly packageId?: string; readonly variant?: "ink" | "glass" | "line"; readonly extraClass?: string }) {
  const url = botUrl === null ? null : packageId === undefined ? botUrl : `${botUrl}?start=buy_${packageId}`;
  const className = `btn btn-${variant}${extraClass === undefined ? "" : ` ${extraClass}`}`;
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

/** One headline line with a single word set in the dot-matrix accent face. */
function AccentLine({ parts }: { readonly parts: { readonly before: string; readonly accent: string; readonly after: string } }) {
  return (
    <>
      {parts.before}
      <span className="dot-word">{parts.accent}</span>
      {parts.after}
    </>
  );
}

/** Splits a sentence into words that light up one after another when their block is revealed. */
function Words({ text, from }: { readonly text: string; readonly from: number }) {
  const words = text.split(" ");
  return (
    <>
      {words.map((word, index) => (
        <span key={`${word}-${index}`} className="w" style={{ "--w": from + index } as CSSProperties}>{word}{index < words.length - 1 ? " " : ""}</span>
      ))}
    </>
  );
}

/** A slowly drifting colour field behind a glass pane. The field itself is decorative. */
function Field({ tone, children, className }: { readonly tone: "sky" | "lagoon" | "ember"; readonly children: ReactNode; readonly className?: string }) {
  return (
    <div className={`frame frame-${tone}${className === undefined ? "" : ` ${className}`}`}>
      <div className="field" aria-hidden="true">
        <i className="blob blob-a" />
        <i className="blob blob-b" />
        <i className="blob blob-c" />
        <span className="field-grid" />
      </div>
      {children}
    </div>
  );
}

interface AgentSpec {
  readonly id: AgentId;
  readonly name: string;
  readonly wire: string;
  readonly path: string;
  readonly file: string;
  readonly icon: ReactNode;
  readonly snippet: (origin: string, model: string, settings: string) => string;
}

const AGENTS: readonly AgentSpec[] = [
  {
    id: "claude",
    name: "Claude Code",
    wire: "Anthropic Messages",
    path: "/v1/messages",
    file: "terminal",
    icon: <Terminal size={16} aria-hidden="true" />,
    snippet: (origin, model) => `export ANTHROPIC_BASE_URL="${origin}"
export ANTHROPIC_AUTH_TOKEN="YOUR_API_KEY"
export ANTHROPIC_MODEL="${model}"

claude`,
  },
  {
    id: "codex",
    name: "Codex CLI",
    wire: "OpenAI Responses",
    path: "/v1/responses",
    file: "~/.codex/config.toml",
    icon: <Braces size={16} aria-hidden="true" />,
    snippet: (origin, model) => `model = "${model}"
model_provider = "ohmyrouter"

[model_providers.ohmyrouter]
name = "Oh My Router"
base_url = "${origin}/v1"
env_key = "OHMYROUTER_API_KEY"
wire_api = "responses"`,
  },
  {
    id: "opencode",
    name: "OpenCode",
    wire: "OpenAI Chat",
    path: "/v1/chat/completions",
    file: "opencode.json",
    icon: <Workflow size={16} aria-hidden="true" />,
    snippet: (origin, model) => `{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "ohmyrouter": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Oh My Router",
      "options": {
        "baseURL": "${origin}/v1",
        "apiKey": "{env:OHMYROUTER_API_KEY}"
      },
      "models": { "${model}": {} }
    }
  }
}`,
  },
  {
    id: "cline",
    name: "Cline",
    wire: "OpenAI Chat",
    path: "/v1/chat/completions",
    file: "settings",
    icon: <MessageSquareCode size={16} aria-hidden="true" />,
    snippet: (origin, model, settings) => `# ${settings}
API Provider   OpenAI Compatible
Base URL       ${origin}/v1
API Key        YOUR_API_KEY
Model ID       ${model}`,
  },
];

/** Which upstream answers on each replay of the trace: one reroute, a direct hit, then a double fallback. */
const SCENARIOS: ReadonlyArray<ReadonlyArray<{ readonly lane: string; readonly code: number; readonly ms: number }>> = [
  [{ lane: "A", code: 503, ms: 0 }, { lane: "B", code: 200, ms: 418 }],
  [{ lane: "A", code: 200, ms: 362 }],
  [{ lane: "A", code: 502, ms: 0 }, { lane: "B", code: 429, ms: 0 }, { lane: "C", code: 200, ms: 507 }],
];

/**
 * The route trace under the quickstart: the request goes out, a failing lane is struck through as
 * soon as the next lane is tried, and the answer streams. It replays with a different outcome,
 * pauses while off screen or in a hidden tab, and shows one finished trace under reduced motion.
 */
function RouteTrace({ t, agent, model }: { readonly t: LandingCopy; readonly agent: AgentSpec; readonly model: string }) {
  const node = useRef<HTMLOListElement | null>(null);
  const [scenario, setScenario] = useState(0);
  const [shown, setShown] = useState(Number.POSITIVE_INFINITY);
  const lanes = SCENARIOS[scenario % SCENARIOS.length] ?? SCENARIOS[0] ?? [];
  const total = lanes.length + 2;

  useEffect(() => {
    const element = node.current;
    if (element === null || typeof IntersectionObserver !== "function" || prefersReducedMotion()) return;
    let visible = false;
    let timer = 0;
    let count = 0;
    let cycle = 0;
    const observer = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
    });
    observer.observe(element);
    const later = (fn: () => void, ms: number): void => {
      timer = window.setTimeout(() => {
        if (!visible || document.visibilityState !== "visible") {
          later(fn, 400);
          return;
        }
        fn();
      }, ms);
    };
    const step = (): void => {
      const current = SCENARIOS[cycle % SCENARIOS.length] ?? [];
      if (count >= current.length + 2) {
        later(() => {
          cycle += 1;
          count = 0;
          setScenario(cycle);
          setShown(0);
          later(step, 420);
        }, 3600);
        return;
      }
      count += 1;
      setShown(count);
      later(step, count === 1 ? 520 : 760);
    };
    setScenario(0);
    setShown(0);
    later(step, 380);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [agent.id]);

  return (
    <ol className="trace" ref={node} aria-label={t.stage.trace}>
      <li className={shown >= 1 ? "trace-row is-in" : "trace-row"}>
        <span className="trace-verb">POST</span>
        <code className="trace-path">{agent.path}</code>
        <span className="trace-model">{model}</span>
      </li>
      {lanes.map((lane, index) => {
        const row = index + 2;
        const failed = lane.code !== 200;
        const struck = failed && shown > row;
        return (
          <li key={`${scenario}-${lane.lane}`} className={`trace-row${shown >= row ? " is-in" : ""}${failed ? " is-fail" : " is-ok"}${struck ? " is-struck" : ""}`}>
            <span className="trace-lane">{lane.lane}</span>
            <span className="trace-bar" aria-hidden="true"><i /></span>
            <span className="trace-code">{lane.code}</span>
            <span className="trace-note">{failed ? t.stage.reroute : `${lane.ms} ms`}</span>
          </li>
        );
      })}
      <li className={shown >= total ? "trace-row trace-stream is-in" : "trace-row trace-stream"}>
        <Radio size={13} aria-hidden="true" />
        <span>{t.stage.streaming}</span>
        <span className="trace-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>
      </li>
    </ol>
  );
}

/** The hero's working surface: pick an agent, copy its exact config, watch a request route. */
function Quickstart({ t, model }: { readonly t: LandingCopy; readonly model: string }) {
  const [agentId, setAgentId] = useState<AgentId>("claude");
  const { copied, copy } = useCopy();
  const agent = AGENTS.find((item) => item.id === agentId) ?? AGENTS[0];
  if (agent === undefined) return null;
  const origin = window.location.origin;
  const host = window.location.host || "router.ohmyomop.biz.id";
  const snippet = agent.snippet(origin, model, t.stage.settings);

  return (
    <div className="win" data-sheen="" data-lg="" data-lg-band="22" data-lg-strength="30">
      <div className="win-bar">
        <span className="win-lights" aria-hidden="true"><i /><i /><i /></span>
        <span className="win-title">{host} <b>/</b> quickstart</span>
        <span className="win-wire">{agent.wire}</span>
      </div>
      <div className="win-body">
        <div className="agents" role="tablist" aria-label={t.stage.agents}>
          <span className="win-label">{t.stage.agents}</span>
          {AGENTS.map((item) => (
            <button key={item.id} type="button" role="tab" aria-selected={item.id === agentId} className={item.id === agentId ? "agent is-active" : "agent"} onClick={() => setAgentId(item.id)}>
              <span className={`agent-icon agent-${item.id}`}>{item.icon}</span>
              <span className="agent-text">
                <strong>{item.name}</strong>
                <small>{item.path}</small>
              </span>
            </button>
          ))}
        </div>
        <div className="win-main">
          <div className="snippet">
            <div className="snippet-bar">
              <span className="win-label">{t.stage.file} · <code>{agent.file}</code></span>
              <button type="button" className="chip-button chip-dark" onClick={() => copy(agent.id, snippet)}>
                {copied === agent.id ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                <span>{copied === agent.id ? t.stage.copied : t.stage.copy}</span>
              </button>
            </div>
            <pre tabIndex={0}><code>{snippet}</code></pre>
          </div>
          <div className="trace-wrap">
            <span className="win-label">{t.stage.trace}</span>
            <RouteTrace t={t} agent={agent} model={model} />
            <p className="trace-caption">{t.stage.caption}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Deterministic QR-like pattern: three finder squares and seeded data cells. Decorative only. */
const QR_CELLS = (() => {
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

/** Types the streaming sample out while it is on screen, then starts over. Readable in full to assistive tech. */
function StreamLine({ text }: { readonly text: string }) {
  const node = useRef<HTMLParagraphElement | null>(null);
  const [shown, setShown] = useState(text.length);
  useEffect(() => {
    const element = node.current;
    if (element === null || typeof IntersectionObserver !== "function" || prefersReducedMotion()) return;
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

function Features({ t, botUrl }: { readonly t: LandingCopy; readonly botUrl: string | null }) {
  const f = t.features;
  const handle = botUrl?.match(/t\.me\/([\w_]+)/)?.[1];
  return (
    <section className="section" id="fitur">
      <header className="section-head">
        <span className="kicker">{t.kicker.features}</span>
        <h2>{f.title}</h2>
        <p className="lede">{f.body}</p>
      </header>
      <ul className="bento">
        <li className="feature span-3" data-reveal="" data-sheen="" style={{ "--i": 0 } as CSSProperties}>
          <span className="feature-icon tone-blue"><Cpu size={18} aria-hidden="true" /></span>
          <h3>{f.compat.title}</h3>
          <p>{f.compat.body}</p>
          <div className="viz viz-endpoints" aria-hidden="true">
            {[["POST", "/v1/chat/completions", "OpenAI Chat"], ["POST", "/v1/responses", "OpenAI Responses"], ["POST", "/v1/messages", "Anthropic"]].map(([verb, path, wire], index) => (
              <span key={path} className="endpoint-row" style={{ "--d": index } as CSSProperties}>
                <b>{verb}</b><code>{path}</code><small>{wire}</small><Check size={13} />
              </span>
            ))}
          </div>
        </li>
        <li className="feature span-3" data-reveal="" data-sheen="" style={{ "--i": 1 } as CSSProperties}>
          <span className="feature-icon tone-teal"><GitBranch size={18} aria-hidden="true" /></span>
          <h3>{f.failover.title}</h3>
          <p>{f.failover.body}</p>
          <div className="viz viz-lanes" aria-hidden="true">
            <span className="lane lane-down"><b>A</b><i /><code>503</code></span>
            <span className="lane lane-up"><b>B</b><i><em /></i><code>200</code></span>
            <span className="lane lane-idle"><b>C</b><i /><code>—</code></span>
          </div>
        </li>
        <li className="feature span-2" data-reveal="" data-sheen="" style={{ "--i": 2 } as CSSProperties}>
          <span className="feature-icon tone-sun"><Zap size={18} aria-hidden="true" /></span>
          <h3>{f.stream.title}</h3>
          <p>{f.stream.body}</p>
          <div className="viz viz-stream"><StreamLine text={f.stream.sample} /></div>
        </li>
        <li className="feature span-2" data-reveal="" data-sheen="" style={{ "--i": 3 } as CSSProperties}>
          <span className="feature-icon tone-ember"><QrCode size={18} aria-hidden="true" /></span>
          <h3>{f.qris.title}</h3>
          <p>{f.qris.body}</p>
          <div className="viz viz-qr" aria-hidden="true">
            <svg viewBox="0 0 21 21" shapeRendering="crispEdges">
              {QR_CELLS.map((cell) => <rect key={`${cell.x}-${cell.y}`} x={cell.x} y={cell.y} width="1" height="1" />)}
            </svg>
            <i className="qr-scan" />
          </div>
        </li>
        <li className="feature span-2" data-reveal="" data-sheen="" style={{ "--i": 4 } as CSSProperties}>
          <span className="feature-icon tone-sky"><Send size={18} aria-hidden="true" /></span>
          <h3>{f.telegram.title}</h3>
          <p>{f.telegram.body}</p>
          <div className="viz viz-chat" aria-hidden="true">
            <span className="bubble bubble-in"><Check size={12} />{f.telegram.paid}</span>
            <span className="bubble bubble-in">{f.telegram.key}<code>omp-••••••••••••</code></span>
            <small>{handle === undefined ? "Telegram" : `@${handle}`}</small>
          </div>
        </li>
        <li className="feature span-6 feature-tools" data-reveal="" data-sheen="" style={{ "--i": 5 } as CSSProperties}>
          <div className="tools-copy">
            <span className="feature-icon tone-violet"><Terminal size={18} aria-hidden="true" /></span>
            <div>
              <h3>{f.tools.title}</h3>
              <p>{f.tools.body}</p>
            </div>
          </div>
          <div className="marquee" aria-label={f.tools.title}>
            <ul className="marquee-track">
              {[...TOOLS, ...TOOLS].map((tool, index) => <li key={`${tool}-${index}`} aria-hidden={index >= TOOLS.length ? "true" : undefined}>{tool}</li>)}
            </ul>
          </div>
        </li>
      </ul>
    </section>
  );
}

/** A stable hue per provider name, so the same provider keeps its colour across visits. */
function providerHue(provider: string): number {
  let hash = 7;
  for (const char of provider) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

function Catalog({ t, state, retry }: { readonly t: LandingCopy; readonly state: CatalogState; readonly retry: () => void }) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const { copied, copy } = useCopy();
  const entries = state.status === "ready" ? state.entries : [];
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle === "") return entries;
    return entries.filter((entry) => `${entry.id} ${entry.provider} ${entry.name ?? ""}`.toLowerCase().includes(needle));
  }, [entries, query]);
  const visible = expanded || query.trim() !== "" ? filtered : filtered.slice(0, COLLAPSED_MODELS);

  return (
    <section className="section section-framed" id="model">
      <Field tone="lagoon">
        <div className="pane" data-sheen="" data-lg="" data-lg-band="18" data-lg-strength="22">
          <div className="pane-head">
            <div>
              <span className="kicker"><span className="live-dot" aria-hidden="true" />{t.kicker.catalog}</span>
              <h2>{t.catalog.title}</h2>
              <p className="lede">{t.catalog.body}</p>
            </div>
            <label className="search">
              <Search size={16} aria-hidden="true" />
              <span className="sr-only">{t.catalog.search}</span>
              <input type="search" value={query} placeholder={t.catalog.search} onChange={(event) => setQuery(event.target.value)} />
            </label>
          </div>
          {state.status === "loading" && (
            <ul className="models" aria-busy="true" aria-label={t.catalog.loading}>
              {[0, 1, 2].map((index) => <li key={index} className="model is-skeleton" />)}
            </ul>
          )}
          {state.status === "error" && (
            <div className="pane-state" role="alert">
              <p>{t.catalog.error}</p>
              <button type="button" className="btn btn-line btn-small" onClick={retry}>{t.catalog.retry}</button>
            </div>
          )}
          {state.status === "ready" && entries.length === 0 && <p className="pane-state">{t.catalog.empty}</p>}
          {state.status === "ready" && entries.length > 0 && filtered.length === 0 && <p className="pane-state">{t.catalog.noMatch}</p>}
          {visible.length > 0 && (
            <ul className="models">
              {visible.map((entry) => (
                <li key={`${entry.provider}/${entry.id}`}>
                  <button type="button" className="model" onClick={() => copy(entry.id, entry.id)} title={t.catalog.copyHint} style={{ "--hue": providerHue(entry.provider) } as CSSProperties}>
                    <span className="model-top">
                      <span className="model-glyph" aria-hidden="true" />
                      <span className="model-provider">{entry.provider}</span>
                      {entry.contextTokens !== null && <span className="model-ctx">{formatContext(entry.contextTokens)} {t.catalog.context}</span>}
                    </span>
                    <strong className="model-id">{entry.id}</strong>
                    <span className="model-copy" aria-live="polite">
                      {copied === entry.id ? <><Check size={13} aria-hidden="true" />{t.catalog.copied}</> : <><Copy size={13} aria-hidden="true" />{t.stage.copy} ID</>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {state.status === "ready" && entries.length > 0 && (
            <div className="pane-foot">
              <span>{t.catalog.count(visible.length, entries.length)}</span>
              {!expanded && query.trim() === "" && entries.length > COLLAPSED_MODELS && (
                <button type="button" className="link-button" onClick={() => setExpanded(true)}>{t.catalog.showAll(entries.length)} <ArrowRight size={13} aria-hidden="true" /></button>
              )}
            </div>
          )}
        </div>
      </Field>
    </section>
  );
}

function Pricing({ t, store, perToken }: { readonly t: LandingCopy; readonly store: PublicStore; readonly perToken: boolean }) {
  const plans = store.packages.filter((plan) => !isReseller(plan));
  const resellerPlans = store.packages.filter(isReseller);
  const longest = Math.max(1, ...plans.map((plan) => plan.activeDays));
  const longestReseller = Math.max(1, ...resellerPlans.map((plan) => plan.activeDays));
  return (
    <section className="section section-framed" id="harga">
      <Field tone="ember">
        <div className="pane" data-sheen="" data-lg="" data-lg-band="18" data-lg-strength="22">
          <div className="pane-head">
            <div>
              <span className="kicker">{t.kicker.pricing}</span>
              <h2>{perToken ? t.pricing.title : t.pricing.titleUnlimited}</h2>
              <p className="lede">{t.pricing.body}</p>
            </div>
          </div>
          <div className="plans">
            {plans.length === 0 && [0, 1, 2].map((index) => <div key={index} className="plan is-skeleton" />)}
            {plans.map((plan, index) => (
              <article key={plan.id} className={plan.recommended ? "plan is-recommended" : "plan"} data-reveal="" data-sheen="" style={{ "--i": index } as CSSProperties}>
                <header className="plan-head">
                  <h3>{plan.name}</h3>
                  {plan.recommended && <span className="badge"><Sparkles size={12} aria-hidden="true" />{t.pricing.recommended}</span>}
                </header>
                <p className="plan-days">{plan.activeDays} {t.pricing.days}</p>
                <p className="plan-price">{formatIdr(plan.priceIdr)}</p>
                <span className="plan-meter" aria-hidden="true"><i style={{ width: `${Math.max(8, Math.round((plan.activeDays / longest) * 100))}%` }} /></span>
                <ul className="plan-rows">
                  <li><Check size={14} aria-hidden="true" />{plan.kind === "token" && typeof plan.tokenQuota === "number" ? t.pricing.tokenBalance(formatTokenAmount(plan.tokenQuota)) : typeof plan.fairUseDailyTokens === "number" ? t.pricing.fairUse(formatTokenAmount(plan.fairUseDailyTokens)) : `${t.pricing.quota}: ${t.pricing.tokens}`}</li>
                  <li><Check size={14} aria-hidden="true" />{t.pricing.active} {plan.activeDays} {t.pricing.days}</li>
                  <li><Check size={14} aria-hidden="true" />{t.pricing.parallel}: {plan.parallelRequests}</li>
                </ul>
                <BuyButton t={t} botUrl={store.botUrl} packageId={plan.id} variant={plan.recommended ? "ink" : "line"} />
              </article>
            ))}
          </div>
          {resellerPlans.length > 0 && (
            <div className="reseller" id="reseller">
              <span className="kicker">{t.pricing.reseller.kicker}</span>
              <h3 className="steps-title">{t.pricing.reseller.title}</h3>
              <p className="lede">{t.pricing.reseller.body}</p>
              <div className="plans">
                {resellerPlans.map((plan, index) => (
                  <article key={plan.id} className={plan.recommended ? "plan is-recommended" : "plan"} data-reveal="" data-sheen="" style={{ "--i": index } as CSSProperties}>
                    <header className="plan-head">
                      <h3>{plan.name}</h3>
                      {plan.recommended && <span className="badge"><Sparkles size={12} aria-hidden="true" />{t.pricing.recommended}</span>}
                    </header>
                    <p className="plan-days">{plan.activeDays} {t.pricing.days}</p>
                    <p className="plan-price">{formatIdr(plan.priceIdr)}</p>
                    <span className="plan-meter" aria-hidden="true"><i style={{ width: `${Math.max(8, Math.round((plan.activeDays / longestReseller) * 100))}%` }} /></span>
                    <ul className="plan-rows">
                      <li><Check size={14} aria-hidden="true" />{t.pricing.reseller.slots(plan.resellerSlots ?? 0)}</li>
                      {typeof plan.maxIps === "number" && <li><Check size={14} aria-hidden="true" />{t.pricing.reseller.ips(plan.maxIps)}</li>}
                      <li><Check size={14} aria-hidden="true" />{t.pricing.reseller.noNotice}</li>
                      <li><Check size={14} aria-hidden="true" />{t.pricing.quota}: {t.pricing.tokens} · {t.pricing.parallel}: {plan.parallelRequests}</li>
                      <li><Check size={14} aria-hidden="true" />{t.pricing.reseller.term}</li>
                    </ul>
                    <BuyButton t={t} botUrl={store.botUrl} packageId={plan.id} variant={plan.recommended ? "ink" : "line"} />
                  </article>
                ))}
              </div>
            </div>
          )}
          <div className="steps" id="beli">
            <span className="kicker">{t.kicker.buy}</span>
            <h3 className="steps-title">{t.buy.title}</h3>
            <ol>
              {t.buy.steps.map((step, index) => (
                <li key={step.title} className="step" data-reveal="" style={{ "--i": index } as CSSProperties}>
                  <span className="step-no">0{index + 1}</span>
                  <h4>{step.title}</h4>
                  <p>{step.body}</p>
                </li>
              ))}
            </ol>
          </div>
          <p className="note">{perToken ? t.pricing.note : t.pricing.noteUnlimited}{store.botUrl === null ? ` ${t.pricing.unset}` : ""}</p>
        </div>
      </Field>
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

function Guide({ t }: { readonly t: LandingCopy }) {
  const [tab, setTab] = useState<CodeTab>("curl");
  const { copied, copy } = useCopy();
  const baseUrl = `${window.location.origin}/v1`;
  const samples = codeSamples(baseUrl, t.guide.prompt);
  const endpoints = [
    { label: t.guide.baseUrl, value: baseUrl, copyable: true },
    { label: t.guide.openai, value: "POST /v1/chat/completions", copyable: false },
    { label: t.guide.anthropic, value: "POST /v1/messages", copyable: false },
    { label: t.guide.streaming, value: t.guide.streamingValue, copyable: false },
  ];

  return (
    <section className="section" id="panduan">
      <header className="section-head">
        <span className="kicker">{t.kicker.guide}</span>
        <h2>{t.guide.title}</h2>
        <p className="lede">{t.guide.body}</p>
      </header>
      <div className="guide" data-reveal="">
        <div className="terminal">
          <div className="terminal-bar">
            <div role="tablist" aria-label={t.nav.guide} className="tabs">
              {(["curl", "python", "node"] as const).map((name) => (
                <button key={name} type="button" role="tab" aria-selected={tab === name} className={tab === name ? "is-active" : ""} onClick={() => setTab(name)}>
                  {name === "curl" ? "cURL" : name === "python" ? "Python" : "Node"}
                </button>
              ))}
            </div>
            <button type="button" className="chip-button chip-dark" onClick={() => copy("sample", samples[tab])}>
              {copied === "sample" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
              <span>{copied === "sample" ? t.guide.copied : t.guide.copy}</span>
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
                  <button type="button" className="chip-button" onClick={() => copy("base", endpoint.value)}>
                    {copied === "base" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                    <span>{copied === "base" ? t.guide.copied : t.guide.copy}</span>
                  </button>
                )}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

/**
 * The public sales page. An editorial page where the product sits on drifting colour fields
 * under sharp liquid glass: a working quickstart in the hero (agent picker, exact config, a
 * request rerouting), the live catalog, packages from the store, the integration guide and FAQ.
 *
 * @returns The full landing page.
 */
export function LandingPage() {
  const [lang, setLang] = useState<Lang>(() => (readStored("omop.lang") === "en" ? "en" : "id"));
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"));
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const t = COPY[lang];
  const store = useStore();
  const catalog = useCatalog();
  const cheapest = store.packages.filter((plan) => !isReseller(plan)).reduce<StorePackage | undefined>((low, plan) => (low === undefined || plan.priceIdr < low.priceIdr ? plan : low), undefined);
  const maxParallel = store.packages.filter((plan) => !isReseller(plan)).reduce((high, plan) => Math.max(high, plan.parallelRequests), 0);
  const perToken = store.packages.some((plan) => plan.kind === "token");
  const liveCount = catalog.state.status === "ready" ? catalog.state.entries.length : null;
  const liveModel = catalog.state.status === "ready" ? catalog.state.entries[0]?.id : undefined;
  useLandingMotion(root);

  useEffect(() => {
    document.documentElement.lang = lang;
    writeStored("omop.lang", lang);
  }, [lang]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute("content", theme === "dark" ? "#0a0b0f" : "#f4f3ee");
  }, [theme]);

  const navItems: ReadonlyArray<{ readonly href: string; readonly label: string; readonly count?: number | null }> = [
    { href: "#fitur", label: lang === "id" ? "Fitur" : "Features" },
    { href: "#model", label: t.nav.models, count: liveCount },
    { href: "#harga", label: t.nav.pricing },
    { href: "#panduan", label: t.nav.guide },
    { href: "#faq", label: t.nav.faq },
  ];
  const spec = [
    cheapest === undefined ? null : t.spec.from(formatIdr(cheapest.priceIdr)),
    maxParallel > 0 ? t.spec.parallel(maxParallel) : null,
    t.spec.qris,
    t.spec.telegram,
  ].filter((item): item is string => item !== null);

  return (
    <div className="landing" ref={root}>
      <a className="skip-link" href="#konten">{t.a11y.skip}</a>
      <header className="site-header">
        <div className="bar">
          <a href="#konten" className="brand" aria-label="Oh My Router">
            <RouterMark size={26} />
            <strong>Oh My Router</strong>
          </a>
          <nav className={menuOpen ? "site-nav is-open" : "site-nav"} data-lg="" data-lg-band="12" data-lg-strength="18">
            {navItems.map((item) => (
              <a key={item.href} href={item.href} onClick={() => setMenuOpen(false)}>
                {item.label}
                {typeof item.count === "number" && <span className="nav-count">{item.count}</span>}
              </a>
            ))}
            {store.consoleLink === true && <a href="/console/login">{t.nav.console}</a>}
            <a href="/account" className="nav-account">{t.nav.account}</a>
          </nav>
          <div className="site-actions">
            <button type="button" className="tool" aria-label={t.a11y.lang} onClick={() => setLang(lang === "id" ? "en" : "id")}>
              <Languages size={15} aria-hidden="true" />
              <span>{lang === "id" ? "ID" : "EN"}</span>
            </button>
            <button type="button" className="tool" aria-label={theme === "dark" ? t.a11y.toLight : t.a11y.toDark} onClick={() => { const next = theme === "dark" ? "light" : "dark"; writeStored("omop.theme", next); setTheme(next); }}>
              {theme === "dark" ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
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
          <a className="live-pill" href="#model">
            <span className="live-dot" aria-hidden="true" />
            <span className="live-tag">LIVE</span>
            <span>{liveCount === null ? t.footer.status : t.live(liveCount)}</span>
            <ArrowRight size={13} aria-hidden="true" />
          </a>
          <h1 className="hero-title">
            <span className="hero-line">{t.heroTitle[0]}</span>
            <span className="hero-line"><AccentLine parts={t.heroAccent} /></span>
          </h1>
          <p className="hero-for">
            <span>{t.heroFor}</span>
            {AGENTS.map((agent) => (
              <span key={agent.id} className="tool-chip"><span className={`agent-icon agent-${agent.id}`}>{agent.icon}</span>{agent.name}</span>
            ))}
          </p>
          <p className="hero-lead">{t.heroLead}</p>
          <div className="hero-actions">
            <BuyButton t={t} botUrl={store.botUrl} />
            <a className="btn btn-glass" href="#model"><span>{t.heroModels}</span><ArrowRight size={15} aria-hidden="true" /></a>
          </div>
          <p className="hero-spec">{spec.map((item, index) => <span key={item}>{index > 0 && <i aria-hidden="true">·</i>}{item}</span>)}</p>
        </section>

        <section className="stage" aria-label="Quickstart">
          <Field tone="sky" className="frame-hero">
            <Quickstart t={t} model={liveModel ?? "MODEL_ID"} />
          </Field>
          <div className="works">
            <span>{t.stage.works}</span>
            <ul>{TOOLS.map((tool) => <li key={tool}>{tool}</li>)}</ul>
          </div>
        </section>

        <section className="statement" data-reveal="">
          <p>
            <span className="glyph tone-blue"><KeyRound size={22} aria-hidden="true" /></span>
            <Words text={t.statement[0]} from={0} />{" "}
            <span className="glyph tone-ember"><QrCode size={22} aria-hidden="true" /></span>
            <Words text={t.statement[1]} from={8} />{" "}
            <span className="glyph tone-sky"><Send size={22} aria-hidden="true" /></span>
            <Words text={t.statement[2]} from={12} />{" "}
            <span className="glyph tone-teal"><ShieldCheck size={22} aria-hidden="true" /></span>
            <span className="statement-soft"><Words text={t.statement[3]} from={17} /></span>
          </p>
        </section>

        <Features t={t} botUrl={store.botUrl} />

        <Catalog t={t} state={catalog.state} retry={catalog.retry} />

        <Pricing t={t} store={store} perToken={perToken} />

        <Guide t={t} />

        <section className="section" id="faq">
          <header className="section-head">
            <span className="kicker">{t.kicker.faq}</span>
            <h2>{t.faq.title}</h2>
          </header>
          <div className="faq">
            <div className="faq-list">
              {t.faq.items.map((item, index) => (
                <details key={item.q} open={index === 0}>
                  <summary>{item.q}</summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
            <aside className="errors">
              <h3>{t.faq.errorsTitle}</h3>
              <dl>
                {t.faq.errors.map((item) => (
                  <div key={item.code}><dt>{item.code}</dt><dd>{item.text}</dd></div>
                ))}
              </dl>
            </aside>
          </div>
        </section>

        <section className="closing" data-reveal="">
          <h2><AccentLine parts={t.closingAccent} /></h2>
          <p>{t.closing.body}</p>
          <div className="hero-actions">
            <BuyButton t={t} botUrl={store.botUrl} />
            <a className="btn btn-glass" href="#panduan"><span>{t.heroGuide}</span><ArrowUpRight size={15} aria-hidden="true" /></a>
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="footer-brand">
          <span className="brand"><RouterMark size={22} /><strong>Oh My Router</strong></span>
          <p>{t.footer.tagline}</p>
          <p className={liveCount === null ? "status" : "status is-up"}><span className="live-dot" aria-hidden="true" />{liveCount === null ? t.footer.statusDown : t.footer.status}</p>
        </div>
        <nav className="footer-col" aria-label={t.footer.product}>
          <h4>{t.footer.product}</h4>
          {navItems.map((item) => <a key={item.href} href={item.href}>{item.label}</a>)}
        </nav>
        <nav className="footer-col" aria-label={t.footer.start}>
          <h4>{t.footer.start}</h4>
          {store.botUrl !== null && <a href={store.botUrl} target="_blank" rel="noreferrer">{t.buyTelegram} <ArrowUpRight size={12} aria-hidden="true" /></a>}
          <a href="#beli">{t.nav.buy}</a>
          <a href="/llms.txt">llms.txt</a>
          {store.consoleLink === true && <a href="/console/login">{t.nav.console}</a>}
          <a href="/account">{t.nav.account}</a>
        </nav>
        <p className="footer-rights">© {new Date().getFullYear()} {t.footer.rights} · OpenAI &amp; Anthropic compatible</p>
      </footer>
    </div>
  );
}
