import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  Activity,
  ArrowUpRight,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  Languages,
  LogOut,
  Moon,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  ShieldAlert,
  Sun,
  Unlock,
} from "lucide-react";

import { RouterMark } from "../landing/router-mark";
import { AccountApiError, accountApi, type AccountIps, type AccountModels, type AccountOrders, type AccountOverview, type AccountRequest, type AccountUsage } from "./api";
import { ACCOUNT_COPY, type AccountCopy, type AccountLang } from "./copy";

type Tab = "overview" | "requests" | "models" | "setup" | "orders" | "security";
const TABS: readonly Tab[] = ["overview", "requests", "models", "setup", "orders", "security"];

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

/** 1234 → "1.234", 1_200_000 → "1,2M" in Indonesian; English uses its own separators. */
function compact(value: number, lang: AccountLang): string {
  return new Intl.NumberFormat(lang === "id" ? "id-ID" : "en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

function whole(value: number, lang: AccountLang): string {
  return value.toLocaleString(lang === "id" ? "id-ID" : "en-US");
}

function dateTime(iso: string, lang: AccountLang): string {
  return new Date(iso).toLocaleString(lang === "id" ? "id-ID" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

function day(iso: string, lang: AccountLang): string {
  return new Date(iso).toLocaleDateString(lang === "id" ? "id-ID" : "en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** Time left as "12d 4h" / "12h 4j". */
function timeLeft(iso: string, lang: AccountLang, now: number): string {
  const ms = Math.max(0, Date.parse(iso) - now);
  const days = Math.floor(ms / 86_400_000);
  const hours = Math.floor((ms % 86_400_000) / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  const [d, h, m] = lang === "id" ? ["h", "j", "m"] : ["d", "h", "m"];
  if (days > 0) return `${days}${d} ${hours}${h}`;
  return `${hours}${h} ${minutes}${m}`;
}

function useCopy(): [string | null, (id: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = useCallback((id: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(id);
      window.setTimeout(() => setCopied((current) => (current === id ? null : current)), 1600);
    });
  }, []);
  return [copied, copy];
}

/** Loads one portal resource and reloads it when `deps` change. */
function useResource<T>(load: () => Promise<T>, deps: readonly unknown[], onSignedOut: () => void): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    load()
      .then((value) => { if (live) setData(value); })
      .catch((cause: unknown) => {
        if (!live) return;
        if (cause instanceof AccountApiError && cause.status === 401) onSignedOut();
        else setError(cause instanceof Error ? cause.message : "error");
      });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, reload: () => setTick((value) => value + 1) };
}

/* ——— Login ——— */

function LoginView({ t, onSignedIn, notice }: { readonly t: AccountCopy; readonly onSignedIn: () => void; readonly notice: string | null }) {
  const [key, setKey] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [botUrl, setBotUrl] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/v1/store", { signal: controller.signal })
      .then(async (response) => { if (response.ok) setBotUrl(((await response.json()) as { botUrl?: string | null }).botUrl ?? null); })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (key.trim().length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await accountApi.login(key.trim());
      setKey("");
      onSignedIn();
    } catch (cause) {
      setError(cause instanceof AccountApiError && cause.status === 429 ? t.login.limited : cause instanceof AccountApiError && cause.status === 401 ? t.login.invalid : t.errors.generic);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="acct-login" id="konten">
      <div className="acct-login-card">
        <a href="/" className="acct-brand" aria-label={t.login.home}>
          <RouterMark size={28} />
          <strong>Oh My Router</strong>
        </a>
        <h1 className="acct-login-title">
          {t.login.title[0]} <span className="dots">{t.login.title[1]}</span> {t.login.title[2]}
        </h1>
        <p className="acct-login-lede">{t.login.lede}</p>
        {notice !== null && <p className="acct-flash" role="status">{notice}</p>}
        <form onSubmit={(event) => void submit(event)} className="acct-login-form">
          <label htmlFor="acct-key">{t.login.label}</label>
          <div className="acct-key-input">
            <KeyRound size={16} aria-hidden="true" />
            <input
              id="acct-key"
              name="api-key"
              type={visible ? "text" : "password"}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder={t.login.placeholder}
              value={key}
              onChange={(event) => setKey(event.target.value)}
              aria-invalid={error !== null}
              aria-describedby={error !== null ? "acct-key-error" : "acct-key-note"}
            />
            <button type="button" className="acct-ghost" onClick={() => setVisible((value) => !value)} aria-label={visible ? t.login.hide : t.login.show}>
              {visible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
            </button>
          </div>
          {error !== null && <p id="acct-key-error" className="acct-error" role="alert">{error}</p>}
          <button type="submit" className="acct-primary" disabled={busy || key.trim().length === 0}>
            {busy ? t.login.busy : t.login.submit}
          </button>
          <p id="acct-key-note" className="acct-muted">{t.login.note}</p>
        </form>
        {botUrl !== null && (
          <p className="acct-login-foot">
            {t.login.noKey} <a href={botUrl} target="_blank" rel="noreferrer">{t.login.buy} <ArrowUpRight size={13} aria-hidden="true" /></a>
          </p>
        )}
      </div>
    </main>
  );
}

/* ——— Overview ——— */

function StatusPill({ t, state }: { readonly t: AccountCopy; readonly state: AccountOverview["status"]["state"] }) {
  return <span className={`acct-pill is-${state}`}><i aria-hidden="true" />{t.state[state]}</span>;
}

function Meter({ value, max, tone }: { readonly value: number; readonly max: number; readonly tone: "ok" | "warn" | "danger" }) {
  const pct = max <= 0 ? 0 : Math.min(100, (value / max) * 100);
  return (
    <div className={`acct-meter is-${tone}`} role="meter" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

function UsageChart({ t, lang, usage }: { readonly t: AccountCopy; readonly lang: AccountLang; readonly usage: AccountUsage }) {
  const peak = Math.max(1, ...usage.series.map((point) => point.inputTokens + point.outputTokens));
  const total = usage.series.reduce((sum, point) => sum + point.inputTokens + point.outputTokens, 0);
  const requests = usage.series.reduce((sum, point) => sum + point.requests, 0);
  const rejected = usage.series.reduce((sum, point) => sum + point.rejected, 0);
  if (total === 0 && requests === 0) return <p className="acct-empty">{t.usage.empty}</p>;
  return (
    <div className="acct-chart-wrap">
      <p className="acct-chart-sum">
        <strong className="dots">{compact(total, lang)}</strong> {t.usage.tokens} · {whole(requests, lang)} {t.stats.requests}
        {rejected > 0 && <> · <span className="acct-warn-ink">{whole(rejected, lang)} {t.usage.rejected}</span></>}
      </p>
      <ol className={`acct-chart days-${usage.days}`}>
        {usage.series.map((point) => {
          const input = point.inputTokens;
          const output = point.outputTokens;
          const height = ((input + output) / peak) * 100;
          const label = `${point.day}: ${whole(input + output, lang)} ${t.usage.tokens}, ${whole(point.requests, lang)} ${t.stats.requests}`;
          return (
            <li key={point.day} title={label} aria-label={label}>
              <span className="acct-bar" style={{ height: `${Math.max(height, input + output > 0 ? 2 : 0)}%` }}>
                <span className="acct-bar-out" style={{ height: input + output === 0 ? 0 : `${(output / (input + output)) * 100}%` }} />
              </span>
              <span className="acct-bar-day">{point.day.slice(8)}</span>
            </li>
          );
        })}
      </ol>
      {usage.models.length > 0 && (
        <div className="acct-models-split">
          <h3>{t.usage.byModel}</h3>
          <ul>
            {usage.models.map((model) => (
              <li key={model.model}>
                <code>{model.model}</code>
                <span className="acct-split-bar"><span style={{ width: `${(model.tokens / Math.max(1, usage.models[0]?.tokens ?? 1)) * 100}%` }} /></span>
                <span className="acct-num">{compact(model.tokens, lang)}</span>
                {model.errors > 0 && <span className="acct-num acct-warn-ink">{model.errors} {t.usage.errors}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function NewKeyDialog({ t, secret, onClose }: { readonly t: AccountCopy; readonly secret: string; readonly onClose: () => void }) {
  const [copied, copy] = useCopy();
  return (
    <div className="acct-dialog-back" role="presentation">
      <div className="acct-dialog" role="dialog" aria-modal="true" aria-labelledby="acct-newkey-title">
        <h2 id="acct-newkey-title">{t.key.newKeyTitle}</h2>
        <p>{t.key.newKeyBody}</p>
        <div className="acct-secret">
          <code>{secret}</code>
          <button type="button" className="acct-chip" onClick={() => copy("new", secret)}>
            {copied === "new" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} {copied === "new" ? t.key.copied : t.key.copy}
          </button>
        </div>
        <button type="button" className="acct-primary" onClick={onClose}>{t.key.done}</button>
      </div>
    </div>
  );
}

function Overview({ t, lang, me, reload, onSignedOut }: { readonly t: AccountCopy; readonly lang: AccountLang; readonly me: AccountOverview; readonly reload: () => void; readonly onSignedOut: () => void }) {
  const [days, setDays] = useState(7);
  const usage = useResource(() => accountApi.usage(days), [days], onSignedOut);
  const [secret, setSecret] = useState<string | null>(null);
  const [rotated, setRotated] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [copied, copy] = useCopy();
  const now = Date.now();
  const state = me.status.state;
  const canManage = me.key.managed && state !== "expired";

  const run = async (id: string, action: () => Promise<unknown>, ok?: (value: unknown) => string | null): Promise<boolean> => {
    setBusy(id);
    setMessage(null);
    try {
      const value = await action();
      const text = ok?.(value) ?? null;
      if (text !== null) setMessage({ tone: "ok", text });
      reload();
      return true;
    } catch (cause) {
      if (cause instanceof AccountApiError && cause.status === 401) onSignedOut();
      else setMessage({ tone: "bad", text: cause instanceof Error ? cause.message : t.errors.generic });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const quota = me.quota;
  const quotaTone = quota.left !== null && quota.total !== null && quota.left / Math.max(1, quota.total) < 0.2 ? (quota.left === 0 ? "danger" : "warn") : "ok";
  const dailyTone = quota.dailyBudget !== null && quota.usedToday >= quota.dailyBudget * 0.8 ? (quota.usedToday >= quota.dailyBudget ? "danger" : "warn") : "ok";

  return (
    <>
      {me.alerts.length > 0 && (
        <ul className="acct-alerts">
          {me.alerts.map((alert) => (
            <li key={alert.code} className={`is-${alert.level}`}>
              <ShieldAlert size={16} aria-hidden="true" />
              <span>{t.alerts[alert.code as keyof AccountCopy["alerts"]] ?? alert.code}</span>
              {(alert.code === "expired" || alert.code === "expiring") && me.links.botUrl !== null && (
                <a className="acct-chip" href={me.links.botUrl} target="_blank" rel="noreferrer">{t.key.renew} <ArrowUpRight size={13} aria-hidden="true" /></a>
              )}
            </li>
          ))}
        </ul>
      )}

      <section className="acct-hero" aria-labelledby="acct-key-name">
        <div className="acct-hero-main">
          <div className="acct-hero-meta">
            <StatusPill t={t} state={state} />
            {me.key.plan !== null && <span className="acct-tag">{t.key.plan} {me.key.plan}</span>}
            {me.key.trial && <span className="acct-tag is-trial">{t.key.trial}</span>}
            {!me.key.managed && <span className="acct-tag">{t.key.adminKey}</span>}
          </div>
          {renaming === null ? (
            <h1 id="acct-key-name" className="acct-key-name">{me.key.name || me.key.prefix}</h1>
          ) : (
            <form
              className="acct-rename"
              onSubmit={(event) => {
                event.preventDefault();
                void run("rename", () => accountApi.rename(renaming)).then((done) => { if (done) setRenaming(null); });
              }}
            >
              <label className="sr-only" htmlFor="acct-rename">{t.key.renamePrompt}</label>
              <input id="acct-rename" maxLength={32} value={renaming} onChange={(event) => setRenaming(event.target.value)} autoFocus />
              <button type="submit" className="acct-chip" disabled={busy !== null}>{t.key.save}</button>
              <button type="button" className="acct-chip is-quiet" onClick={() => setRenaming(null)}>{t.key.cancel}</button>
            </form>
          )}
          <div className="acct-secret">
            <code>{secret ?? `${me.key.prefix}${"•".repeat(24)}`}</code>
            {secret === null ? (
              <button type="button" className="acct-chip" disabled={busy !== null} onClick={() => void run("reveal", async () => setSecret((await accountApi.reveal()).key))}>
                <Eye size={14} aria-hidden="true" /> {t.key.reveal}
              </button>
            ) : (
              <>
                <button type="button" className="acct-chip" onClick={() => copy("key", secret)}>
                  {copied === "key" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} {copied === "key" ? t.key.copied : t.key.copy}
                </button>
                <button type="button" className="acct-chip is-quiet" onClick={() => setSecret(null)}><EyeOff size={14} aria-hidden="true" /> {t.key.hideKey}</button>
              </>
            )}
          </div>
          <p className="acct-muted">
            {t.key.lastUsed}: {me.key.lastUsedAt === null ? t.key.never : dateTime(me.key.lastUsedAt, lang)}
          </p>
        </div>
        <div className="acct-hero-clock">
          {me.period === null ? (
            <p className="acct-clock-label">{t.key.noPeriod}</p>
          ) : me.period.expired ? (
            <>
              <p className="acct-clock dots is-ended">00</p>
              <p className="acct-clock-label">{t.key.ended} {day(me.period.expiresAt, lang)}</p>
            </>
          ) : (
            <>
              <p className="acct-clock dots">{timeLeft(me.period.expiresAt, lang, now)}</p>
              <p className="acct-clock-label">{t.key.left} · {t.key.ends} {day(me.period.expiresAt, lang)}</p>
            </>
          )}
        </div>
      </section>

      {state === "suspended" && (
        <section className="acct-suspend">
          <div>
            <h2>{t.state.suspended}</h2>
            {me.status.suspendReason !== null && <p><strong>{t.key.reason}:</strong> {me.status.suspendReason}{me.status.suspendDetail ? ` · ${me.status.suspendDetail}` : ""}</p>}
            <p className="acct-muted">{t.key.unbanLeft(me.status.selfUnbanLeft)}</p>
          </div>
          {me.key.managed && me.status.selfUnbanLeft > 0 && (
            <button type="button" className="acct-primary" disabled={busy !== null} onClick={() => void run("unban", () => accountApi.unban())}>
              <Unlock size={15} aria-hidden="true" /> {t.key.unban}
            </button>
          )}
        </section>
      )}

      <div className="acct-actions" role="group" aria-label="Key">
        <button type="button" className="acct-action" disabled={busy !== null || state === "expired"} onClick={() => void run("test", () => accountApi.test(null), (value) => t.key.testOk((value as { model: string }).model, (value as { ms: number }).ms))}>
          <FlaskConical size={16} aria-hidden="true" /> {busy === "test" ? t.key.testing : t.key.test}
        </button>
        {canManage && (
          <>
            {state === "paused" ? (
              <button type="button" className="acct-action" disabled={busy !== null} onClick={() => void run("resume", () => accountApi.resume())}><Play size={16} aria-hidden="true" /> {t.key.resume}</button>
            ) : state === "active" ? (
              <button type="button" className="acct-action" disabled={busy !== null} onClick={() => void run("pause", () => accountApi.pause())}><Pause size={16} aria-hidden="true" /> {t.key.pause}</button>
            ) : null}
            <button type="button" className="acct-action" disabled={busy !== null} onClick={() => setRenaming(me.key.name)}><Pencil size={16} aria-hidden="true" /> {t.key.rename}</button>
            <button
              type="button"
              className="acct-action is-danger"
              disabled={busy !== null}
              onClick={() => {
                if (!window.confirm(t.key.rotateConfirm)) return;
                void run("rotate", async () => {
                  const result = await accountApi.rotate();
                  setSecret(null);
                  setRotated(result.key);
                });
              }}
            >
              <RefreshCw size={16} aria-hidden="true" /> {t.key.rotate}
            </button>
          </>
        )}
        {me.links.botUrl !== null && me.key.managed && (
          <a className="acct-action is-accent" href={me.links.botUrl} target="_blank" rel="noreferrer">{t.key.renew} <ArrowUpRight size={15} aria-hidden="true" /></a>
        )}
      </div>
      {message !== null && <p className={`acct-flash is-${message.tone}`} role="status">{message.text}</p>}

      <section className="acct-stats">
        <article className="acct-card">
          <h2>{t.stats.quota}</h2>
          {quota.kind === "token" && quota.total !== null ? (
            <>
              <p className="acct-big"><span className="dots">{compact(quota.left ?? 0, lang)}</span> <small>{t.stats.left}</small></p>
              <Meter value={quota.used} max={quota.total} tone={quotaTone} />
              <p className="acct-muted">{compact(quota.used, lang)} {t.stats.used} / {compact(quota.total, lang)}</p>
            </>
          ) : (
            <>
              <p className="acct-big"><span className="dots">∞</span> <small>{t.stats.unlimited}</small></p>
              <p className="acct-muted">{t.stats.unlimitedBody}</p>
            </>
          )}
        </article>
        <article className="acct-card">
          <h2>{t.stats.today}</h2>
          <p className="acct-big"><span className="dots">{compact(quota.usedToday, lang)}</span> <small>{t.usage.tokens}</small></p>
          {quota.dailyBudget !== null && <Meter value={quota.usedToday} max={quota.dailyBudget} tone={dailyTone} />}
          <p className="acct-muted">
            {whole(quota.requestsToday, lang)} {t.stats.requests}
            {quota.dailyBudget !== null && <> · {t.stats.dailyBudget} {compact(quota.dailyBudget, lang)}</>}
          </p>
        </article>
        <article className="acct-card">
          <h2>{t.stats.limits}</h2>
          <dl className="acct-limits">
            <div><dt>{t.stats.rpm}</dt><dd>{me.limits.rpm ?? t.stats.none}</dd></div>
            <div><dt>{t.stats.concurrent}</dt><dd>{me.limits.concurrent ?? t.stats.none}</dd></div>
            <div><dt>{t.stats.ips}</dt><dd>{me.limits.maxIps ?? t.stats.none}</dd></div>
            <div><dt>{t.stats.input}</dt><dd>{me.limits.maxInputTokens === null ? t.stats.none : compact(me.limits.maxInputTokens, lang)}</dd></div>
          </dl>
        </article>
      </section>

      <section className="acct-card acct-usage">
        <header className="acct-card-head">
          <h2>{t.usage.title}</h2>
          <div className="acct-seg" role="group" aria-label={t.usage.title}>
            {[7, 30].map((value) => (
              <button key={value} type="button" aria-pressed={days === value} onClick={() => setDays(value)}>{t.usage.days(value)}</button>
            ))}
          </div>
        </header>
        {usage.data === null ? <div className="acct-skeleton" /> : <UsageChart t={t} lang={lang} usage={usage.data} />}
      </section>

      {rotated !== null && <NewKeyDialog t={t} secret={rotated} onClose={() => { setRotated(null); setMessage({ tone: "ok", text: t.key.rotated }); }} />}
    </>
  );
}

/* ——— Requests ——— */

function statusTone(status: number): string {
  if (status >= 500) return "danger";
  if (status >= 400) return "warn";
  return "ok";
}

function RequestsView({ t, lang, onSignedOut }: { readonly t: AccountCopy; readonly lang: AccountLang; readonly onSignedOut: () => void }) {
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [rows, setRows] = useState<AccountRequest[] | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (from: number | null, reset: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const page = await accountApi.requests(from, errorsOnly);
      setRows((current) => (reset || current === null ? page.rows : [...current, ...page.rows]));
      setCursor(page.nextCursor);
    } catch (cause) {
      if (cause instanceof AccountApiError && cause.status === 401) onSignedOut();
      else setError(t.errors.generic);
    } finally {
      setLoading(false);
    }
  }, [errorsOnly, onSignedOut, t.errors.generic]);

  useEffect(() => { void load(null, true); }, [load]);

  return (
    <section className="acct-card">
      <header className="acct-card-head">
        <div>
          <h2>{t.requests.title}</h2>
          <p className="acct-muted">{t.requests.note}</p>
        </div>
        <div className="acct-head-tools">
          <label className="acct-toggle">
            <input type="checkbox" checked={errorsOnly} onChange={(event) => setErrorsOnly(event.target.checked)} />
            <span>{t.requests.errorsOnly}</span>
          </label>
          <a className="acct-chip" href="/account/api/export.csv" download><Download size={14} aria-hidden="true" /> {t.requests.export}</a>
        </div>
      </header>
      {error !== null && <p className="acct-error">{error}</p>}
      {rows === null ? (
        <div className="acct-skeleton" />
      ) : rows.length === 0 ? (
        <p className="acct-empty">{t.requests.empty}</p>
      ) : (
        <div className="acct-table-wrap">
          <table className="acct-table">
            <thead>
              <tr>
                <th scope="col">{t.requests.time}</th>
                <th scope="col">{t.requests.model}</th>
                <th scope="col">{t.requests.status}</th>
                <th scope="col" className="num">{t.requests.tokens}</th>
                <th scope="col" className="num">{t.requests.speed}</th>
                <th scope="col">{t.requests.client}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="nowrap">{dateTime(row.at, lang)}</td>
                  <td><code>{row.model}</code></td>
                  <td>
                    <span className={`acct-code is-${statusTone(row.status)}`}>{row.status}</span>
                    {row.error !== null && <span className="acct-err-kind">{row.error}</span>}
                  </td>
                  <td className="num">{whole(row.inputTokens, lang)} / {whole(row.outputTokens, lang)}{row.cachedTokens > 0 && <small className="acct-muted"> · {compact(row.cachedTokens, lang)} cache</small>}</td>
                  <td className="num">{row.durationMs === null ? "—" : `${(row.durationMs / 1000).toFixed(1)}s`}{row.ttftMs !== null && <small className="acct-muted"> · {row.ttftMs}ms</small>}</td>
                  <td className="acct-client">{row.client ?? "—"}<small className="acct-muted">{row.ip ?? ""}</small></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cursor !== null && (
        <button type="button" className="acct-chip acct-more" disabled={loading} onClick={() => void load(cursor, false)}>{t.requests.more}</button>
      )}
    </section>
  );
}

/* ——— Models ——— */

function ModelsView({ t, onSignedOut }: { readonly t: AccountCopy; readonly onSignedOut: () => void }) {
  const { data } = useResource<AccountModels>(() => accountApi.models(), [], onSignedOut);
  const [copied, copy] = useCopy();
  return (
    <section className="acct-card">
      <header className="acct-card-head">
        <div>
          <h2>{t.models.title}</h2>
          <p className="acct-muted">{t.models.lede}</p>
        </div>
      </header>
      {data === null ? (
        <div className="acct-skeleton" />
      ) : data.models.length === 0 ? (
        <p className="acct-empty">{t.models.empty}</p>
      ) : (
        <ul className="acct-model-list">
          {data.models.map((model) => (
            <li key={model.id}>
              <span className={`acct-dot is-${model.state}`} aria-hidden="true" />
              <code>{model.id}</code>
              <span className="acct-muted">{t.models[model.state]}</span>
              <button type="button" className="acct-ghost" aria-label={`${t.models.copy} ${model.id}`} onClick={() => copy(model.id, model.id)}>
                {copied === model.id ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ——— Setup ——— */

type AgentId = "claude" | "codex" | "opencode" | "cline" | "curl";

const AGENTS: ReadonlyArray<{ readonly id: AgentId; readonly name: string; readonly file: string; readonly snippet: (origin: string, model: string, settings: string) => string }> = [
  {
    id: "claude",
    name: "Claude Code",
    file: "terminal",
    snippet: (origin, model) => `export ANTHROPIC_BASE_URL="${origin}"
export ANTHROPIC_AUTH_TOKEN="YOUR_API_KEY"
export ANTHROPIC_MODEL="${model}"

claude`,
  },
  {
    id: "codex",
    name: "Codex CLI",
    file: "~/.codex/config.toml",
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
    file: "opencode.json",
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
    file: "settings",
    snippet: (origin, model, settings) => `# ${settings}
API Provider   OpenAI Compatible
Base URL       ${origin}/v1
API Key        YOUR_API_KEY
Model ID       ${model}`,
  },
  {
    id: "curl",
    name: "curl",
    file: "terminal",
    snippet: (origin, model) => `curl ${origin}/v1/chat/completions \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"${model}","messages":[{"role":"user","content":"hello"}]}'`,
  },
];

function SetupView({ t, me, onSignedOut }: { readonly t: AccountCopy; readonly me: AccountOverview; readonly onSignedOut: () => void }) {
  const { data } = useResource<AccountModels>(() => accountApi.models(), [], onSignedOut);
  const [agent, setAgent] = useState<AgentId>("claude");
  const [copied, copy] = useCopy();
  const origin = me.links.baseUrl;
  const model = data?.models[0]?.id ?? "MODEL_ID";
  const spec = AGENTS.find((item) => item.id === agent) ?? AGENTS[0]!;
  const code = spec.snippet(origin, model, t.setup.settings);
  return (
    <section className="acct-card">
      <header className="acct-card-head">
        <div>
          <h2>{t.setup.title}</h2>
          <p className="acct-muted">{t.setup.lede}</p>
        </div>
      </header>
      <div className="acct-base">
        <span>{t.setup.baseUrl}</span>
        <code>{origin}/v1</code>
        <button type="button" className="acct-ghost" aria-label={`${t.key.copy} ${t.setup.baseUrl}`} onClick={() => copy("base", `${origin}/v1`)}>
          {copied === "base" ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </button>
      </div>
      <div className="acct-seg acct-agents" role="tablist" aria-label={t.setup.title}>
        {AGENTS.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={agent === item.id} onClick={() => setAgent(item.id)}>{item.name}</button>
        ))}
      </div>
      <figure className="acct-code-block">
        <figcaption>
          <span>{spec.file}</span>
          <button type="button" className="acct-chip is-dark" onClick={() => copy("snippet", code)}>
            {copied === "snippet" ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} {copied === "snippet" ? t.key.copied : t.key.copy}
          </button>
        </figcaption>
        <pre><code>{code}</code></pre>
      </figure>
      <p className="acct-muted">{t.setup.keyNote}</p>
    </section>
  );
}

/* ——— Orders ——— */

function OrdersView({ t, lang, me, onSignedOut }: { readonly t: AccountCopy; readonly lang: AccountLang; readonly me: AccountOverview; readonly onSignedOut: () => void }) {
  const { data } = useResource<AccountOrders>(() => accountApi.orders(), [], onSignedOut);
  return (
    <section className="acct-card">
      <header className="acct-card-head">
        <div>
          <h2>{t.orders.title}</h2>
          <p className="acct-muted">{t.orders.lede}</p>
        </div>
        {me.links.botUrl !== null && me.key.managed && (
          <a className="acct-chip is-accent" href={me.links.botUrl} target="_blank" rel="noreferrer">{t.key.renew} <ArrowUpRight size={13} aria-hidden="true" /></a>
        )}
      </header>
      {data === null ? (
        <div className="acct-skeleton" />
      ) : data.rows.length === 0 ? (
        <p className="acct-empty">{t.orders.empty}</p>
      ) : (
        <div className="acct-table-wrap">
          <table className="acct-table">
            <thead>
              <tr>
                <th scope="col">{t.orders.date}</th>
                <th scope="col">{t.orders.plan}</th>
                <th scope="col" className="num">{t.orders.amount}</th>
                <th scope="col">{t.orders.status}</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((order) => (
                <tr key={order.id}>
                  <td className="nowrap">{order.createdAt === null ? "—" : day(order.createdAt, lang)}</td>
                  <td>
                    {order.plan} <small className="acct-muted">· {order.days}{lang === "id" ? " hari" : " days"} · {order.renewal ? t.orders.renewal : t.orders.purchase}</small>
                  </td>
                  <td className="num">Rp{whole(order.amountIdr, "id")}</td>
                  <td><span className={`acct-code is-${order.status === "paid" ? "ok" : order.status.startsWith("awaiting") || order.status === "fulfilling" ? "warn" : "muted"}`}>{t.orders.statuses[order.status] ?? order.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/* ——— Security ——— */

function SecurityView({ t, lang, canManage, onSignedOut }: { readonly t: AccountCopy; readonly lang: AccountLang; readonly canManage: boolean; readonly onSignedOut: () => void }) {
  const { data, reload } = useResource<AccountIps>(() => accountApi.ips(), [], onSignedOut);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const unbind = async (ip: string | null) => {
    if (!window.confirm(t.security.unbindConfirm(ip))) return;
    setBusy(ip ?? "*");
    setMessage(null);
    try {
      const result = await accountApi.unbindIp(ip);
      setMessage({ tone: "ok", text: t.security.unbound(result.removed, result.left) });
      reload();
    } catch (cause) {
      if (cause instanceof AccountApiError && cause.status === 401) onSignedOut();
      else setMessage({ tone: "bad", text: cause instanceof Error ? cause.message : t.errors.generic });
    } finally {
      setBusy(null);
    }
  };
  const noUnbinds = data !== null && data.unbindsLeft === 0;
  return (
    <>
      <section className="acct-card">
        <header className="acct-card-head">
          <div>
            <h2>{t.security.activeTitle}</h2>
            <p className="acct-muted">{data === null ? "" : t.security.activeLede(data.active.length, data.maxIps)}</p>
          </div>
          {canManage && data !== null && data.active.length > 1 && (
            <button type="button" className="acct-chip" disabled={busy !== null || noUnbinds} onClick={() => void unbind(null)}>
              <Unlock size={14} aria-hidden="true" /> {t.security.unbindAll}
            </button>
          )}
        </header>
        {data === null ? (
          <div className="acct-skeleton" />
        ) : data.active.length === 0 ? (
          <p className="acct-empty">{t.security.activeEmpty}</p>
        ) : (
          <div className="acct-table-wrap">
            <table className="acct-table">
              <thead>
                <tr>
                  <th scope="col">{t.security.ip}</th>
                  <th scope="col">{t.security.lastSeen}</th>
                  {canManage && <th scope="col" className="num"><span className="sr-only">{t.security.unbind}</span></th>}
                </tr>
              </thead>
              <tbody>
                {data.active.map((row) => (
                  <tr key={row.ip}>
                    <td><code>{row.ip}</code></td>
                    <td className="nowrap">{dateTime(row.lastSeen, lang)}</td>
                    {canManage && (
                      <td className="num">
                        <button type="button" className="acct-chip is-quiet" disabled={busy !== null || noUnbinds} onClick={() => void unbind(row.ip)} aria-label={`${t.security.unbind} ${row.ip}`}>
                          <Unlock size={14} aria-hidden="true" /> {t.security.unbind}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {canManage && data !== null && <p className="acct-muted">{t.security.unbindLeft(data.unbindsLeft, data.unbindDaily)}</p>}
        {message !== null && <p className={`acct-flash is-${message.tone}`} role="status">{message.text}</p>}
      </section>
      <section className="acct-card">
        <header className="acct-card-head">
          <div>
            <h2>{t.security.title}</h2>
            <p className="acct-muted">{t.security.lede(data?.maxIps ?? null)}</p>
          </div>
        </header>
        {data === null ? (
          <div className="acct-skeleton" />
        ) : data.rows.length === 0 ? (
          <p className="acct-empty">{t.security.empty}</p>
        ) : (
          <div className="acct-table-wrap">
            <table className="acct-table">
              <thead>
                <tr>
                  <th scope="col">{t.security.ip}</th>
                  <th scope="col">{t.security.lastSeen}</th>
                  <th scope="col" className="num">{t.security.requests}</th>
                  <th scope="col">{t.security.clients}</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.ip}>
                    <td><code>{row.ip}</code></td>
                    <td className="nowrap">{dateTime(row.lastSeen, lang)}</td>
                    <td className="num">{whole(row.requests, lang)}</td>
                    <td>{row.clients.length === 0 ? "—" : row.clients.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <aside className="acct-card acct-leak">
        <ShieldAlert size={18} aria-hidden="true" />
        <div>
          <h2>{t.security.leakTitle}</h2>
          <p className="acct-muted">{t.security.leakBody}</p>
        </div>
      </aside>
    </>
  );
}

/* ——— Shell ——— */

function tabFromHash(): Tab {
  const hash = window.location.hash.replace("#", "") as Tab;
  return TABS.includes(hash) ? hash : "overview";
}

/** The customer portal at `/account`: sign in with an API key, then see and manage that key. */
export function AccountPage() {
  const [lang, setLang] = useState<AccountLang>(() => (readStored("omop.lang") === "en" ? "en" : "id"));
  const [theme, setTheme] = useState<"light" | "dark">(() => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"));
  const [session, setSession] = useState<"checking" | "out" | "in">("checking");
  const [notice, setNotice] = useState<string | null>(null);
  const [me, setMe] = useState<AccountOverview | null>(null);
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const t = ACCOUNT_COPY[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    writeStored("omop.lang", lang);
  }, [lang]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const wasIn = useRef(false);
  useEffect(() => { wasIn.current = session === "in"; }, [session]);

  const signedOut = useCallback(() => {
    if (wasIn.current) setNotice(ACCOUNT_COPY[readStored("omop.lang") === "en" ? "en" : "id"].errors.signedOut);
    setMe(null);
    setSession("out");
  }, []);

  const refresh = useCallback(() => {
    accountApi
      .me()
      .then((value) => { setMe(value); setSession("in"); })
      .catch((cause: unknown) => {
        if (cause instanceof AccountApiError && cause.status === 401) signedOut();
        else setSession((current) => (current === "checking" ? "out" : current));
      });
  }, [signedOut]);

  useEffect(() => { refresh(); }, [refresh]);

  const tools = useMemo<ReactNode>(() => (
    <>
      <button type="button" className="acct-tool" aria-label={t.top.lang} onClick={() => setLang(lang === "id" ? "en" : "id")}>
        <Languages size={15} aria-hidden="true" /><span>{lang === "id" ? "ID" : "EN"}</span>
      </button>
      <button type="button" className="acct-tool" aria-label={theme === "dark" ? t.top.toLight : t.top.toDark} onClick={() => { const next = theme === "dark" ? "light" : "dark"; writeStored("omop.theme", next); setTheme(next); }}>
        {theme === "dark" ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
      </button>
    </>
  ), [lang, theme, t]);

  if (session === "checking") {
    return <div className="acct" aria-busy="true"><div className="acct-boot"><RouterMark size={36} /></div></div>;
  }

  if (session === "out" || me === null) {
    return (
      <div className="acct">
        <div className="acct-login-tools">{tools}</div>
        <LoginView t={t} notice={notice} onSignedIn={() => { setNotice(null); setTab("overview"); window.history.replaceState(null, "", "/account"); refresh(); }} />
      </div>
    );
  }

  const go = (next: Tab) => {
    setTab(next);
    window.history.replaceState(null, "", next === "overview" ? "/account" : `/account#${next}`);
  };

  return (
    <div className="acct">
      <header className="acct-top">
        <a href="/" className="acct-brand" aria-label="Oh My Router">
          <RouterMark size={24} />
          <strong>Oh My Router</strong>
        </a>
        <nav className="acct-tabs" aria-label="Account">
          {TABS.map((item) => (
            <button key={item} type="button" aria-current={tab === item ? "page" : undefined} onClick={() => go(item)}>
              {item === "overview" && <Activity size={14} aria-hidden="true" />}
              {t.tabs[item]}
            </button>
          ))}
        </nav>
        <div className="acct-top-tools">
          {tools}
          <button
            type="button"
            className="acct-tool"
            aria-label={t.top.logout}
            onClick={() => { void accountApi.logout().finally(() => { setMe(null); setSession("out"); }); }}
          >
            <LogOut size={15} aria-hidden="true" /><span className="acct-hide-sm">{t.top.logout}</span>
          </button>
        </div>
      </header>
      <main className="acct-main" id="konten">
        {tab === "overview" && <Overview t={t} lang={lang} me={me} reload={refresh} onSignedOut={signedOut} />}
        {tab === "requests" && <RequestsView t={t} lang={lang} onSignedOut={signedOut} />}
        {tab === "models" && <ModelsView t={t} onSignedOut={signedOut} />}
        {tab === "setup" && <SetupView t={t} me={me} onSignedOut={signedOut} />}
        {tab === "orders" && <OrdersView t={t} lang={lang} me={me} onSignedOut={signedOut} />}
        {tab === "security" && <SecurityView t={t} lang={lang} canManage={me.key.managed && me.status.state !== "expired"} onSignedOut={signedOut} />}
      </main>
    </div>
  );
}
