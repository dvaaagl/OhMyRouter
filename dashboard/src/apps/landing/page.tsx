import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight, Languages, Menu, Moon, Sun, X } from "lucide-react";

import { Catalog } from "./catalog";
import { BuyButton, CopyButton, useThumb } from "./controls";
import { COPY, type Lang } from "./copy";
import { formatIdr, isReseller, readStored, useCatalog, useCopy, useStore, writeStored } from "./data";
import { Features } from "./features";
import { useLandingMotion } from "./motion";
import { BuySteps, Pricing } from "./pricing";
import { Quickstart } from "./quickstart";
import { RouterMark } from "./router-mark";

type Theme = "light" | "dark";
const THEME_COLOR: Readonly<Record<Theme, string>> = { light: "#f1f4fa", dark: "#05070c" };

/** Follows which section the reader is in, for the navigation's glass thumb. */
function useSection(ids: string): string | null {
  const [current, setCurrent] = useState<string | null>(null);
  useEffect(() => {
    if (typeof IntersectionObserver !== "function") return;
    const seen = new Set<string>();
    const order = ids.split(" ");
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) seen.add(entry.target.id);
          else seen.delete(entry.target.id);
        }
        setCurrent(order.find((id) => seen.has(id)) ?? null);
      },
      { rootMargin: "-45% 0px -50% 0px" },
    );
    for (const id of order) {
      const node = document.getElementById(id);
      if (node !== null) observer.observe(node);
    }
    return () => observer.disconnect();
  }, [ids]);
  return current;
}

/**
 * The public sales page. One light world runs behind everything: requests fan into the glass
 * router mark, then flow under every pane to the closing mark. On top of it sit the working
 * quickstart, a failover board to break, the live catalog, live packages, and the FAQ.
 *
 * @returns The full landing page.
 */
export function LandingPage() {
  const [lang, setLang] = useState<Lang>(() => (readStored("omop.lang") === "en" ? "en" : "id"));
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === "dark" ? "dark" : "light"));
  const [menuOpen, setMenuOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const { copied, copy } = useCopy();
  const t = COPY[lang];
  const store = useStore();
  const catalog = useCatalog();
  const plans = store.packages.filter((plan) => !isReseller(plan));
  const cheapest = plans.length === 0 ? null : Math.min(...plans.map((plan) => plan.priceIdr));
  const perToken = store.packages.some((plan) => plan.kind === "token");
  const entries = catalog.state.status === "ready" ? catalog.state.entries : null;
  const section = useSection("panduan fitur model harga beli faq");
  const baseUrl = `${window.location.origin}/v1`;
  const nav = useRef<HTMLElement | null>(null);
  const thumb = useThumb(nav, "[aria-current]", `${section} ${lang}`);
  useLandingMotion(root);

  useEffect(() => {
    document.documentElement.lang = lang;
    writeStored("omop.lang", lang);
  }, [lang]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.setAttribute("content", THEME_COLOR[theme]);
  }, [theme]);

  const navItems = [
    { id: "panduan", label: t.nav.guide },
    { id: "fitur", label: t.nav.features },
    { id: "model", label: t.nav.models },
    { id: "harga", label: t.nav.pricing },
    { id: "faq", label: t.nav.faq },
  ];
  const switchTheme = (): void => {
    const next = theme === "dark" ? "light" : "dark";
    writeStored("omop.theme", next);
    setTheme(next);
  };

  return (
    <div className="landing" ref={root}>
      <div className="world-wrap" aria-hidden="true"><canvas className="world" /></div>
      <a className="skip-link" href="#konten">{t.a11y.skip}</a>

      <header className="site-header">
        <div className={menuOpen ? "bar is-open" : "bar"} data-lg="" data-lg-band="16" data-lg-strength="34">
          <a href="#konten" className="brand" aria-label="Oh My Router"><RouterMark size={24} /><strong>Oh My Router</strong></a>
          <nav className="site-nav" id="site-nav" ref={nav}>
            <i className="nav-thumb" aria-hidden="true" style={thumb} />
            {navItems.map((item) => (
              <a key={item.id} href={`#${item.id}`} aria-current={section === item.id ? "true" : undefined} onClick={() => setMenuOpen(false)}>{item.label}</a>
            ))}
            {store.consoleLink === true && <a href="/console/login">{t.nav.console}</a>}
            <a href="/account">{t.nav.account}</a>
          </nav>
          <div className="site-actions">
            <button type="button" className="tool" aria-label={t.a11y.lang} onClick={() => setLang(lang === "id" ? "en" : "id")}><Languages size={16} aria-hidden="true" /><span>{lang === "id" ? "ID" : "EN"}</span></button>
            <button type="button" className="tool" aria-label={theme === "dark" ? t.a11y.toLight : t.a11y.toDark} onClick={switchTheme}>{theme === "dark" ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}</button>
            <BuyButton t={t} botUrl={store.botUrl} label="Telegram" extraClass="header-buy" />
            <button type="button" className="tool menu-toggle" aria-label={t.a11y.menu} aria-expanded={menuOpen} aria-controls="site-nav" onClick={() => setMenuOpen((open) => !open)}>{menuOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}</button>
          </div>
        </div>
      </header>

      <main id="konten">
        <section className="hero">
          <div className="hero-mark" data-mark="" aria-hidden="true"><RouterMark size={400} /></div>
          <div className="hero-copy" data-quiet="">
            <h1><span>{t.heroTitle[0]}</span> <span>{t.heroTitle[1]}</span></h1>
            <p>{t.heroLead}</p>
            <div className="actions">
              <BuyButton t={t} botUrl={store.botUrl} />
              <a className="btn btn-clear" href="#panduan"><span>{t.heroGuide}</span><ArrowDown size={16} aria-hidden="true" /></a>
            </div>
          </div>
          <div className="hero-dock pane" data-glass="26">
            <div className="dock-url"><span>{t.guide.baseUrl}</span><code>{baseUrl}</code><CopyButton t={t} done={copied === "base"} onCopy={() => copy("base", baseUrl)} /></div>
            <a href="#model">{entries === null ? t.heroModels : t.live(entries.length)}</a>
            <a href="#harga">{cheapest === null ? t.nav.pricing : t.heroPrice(formatIdr(cheapest), perToken)}</a>
          </div>
        </section>

        <Quickstart t={t} models={entries?.map((entry) => entry.id) ?? []} />
        <Features t={t} />
        <Catalog t={t} state={catalog.state} retry={catalog.retry} />
        <Pricing t={t} store={store} perToken={perToken} />
        <BuySteps t={t} store={store} />

        <section className="section faq" id="faq">
          <header className="head" data-quiet=""><h2>{t.faq.title}</h2></header>
          <div className="pane faq-pane" data-glass="32">
            <div className="faq-list">
              {t.faq.items.map((item, index) => (
                <details key={item.q} open={index === 0}><summary>{item.q}</summary><p>{item.a}</p></details>
              ))}
            </div>
            <aside className="errors">
              <h3>{t.faq.errorsTitle}</h3>
              <dl>{t.faq.errors.map((item) => <div key={item.code}><dt>{item.code}</dt><dd>{item.text}</dd></div>)}</dl>
            </aside>
          </div>
        </section>

        <section className="closing">
          <div className="closing-mark" data-mark="" aria-hidden="true"><RouterMark size={260} /></div>
          <div data-quiet="">
            <h2>{t.closing.title}</h2>
            <p>{t.closing.body}</p>
          </div>
          <div className="actions"><BuyButton t={t} botUrl={store.botUrl} /></div>
        </section>
      </main>

      <div className="buy-bar">
        <span>{cheapest === null ? t.nav.pricing : t.heroPrice(formatIdr(cheapest), perToken)}</span>
        <BuyButton t={t} botUrl={store.botUrl} label="Telegram" />
      </div>

      <footer className="site-footer">
        <div className="pane" data-glass="32">
          <div className="footer-brand">
            <span className="brand"><RouterMark size={24} /><strong>Oh My Router</strong></span>
            <p>{t.footer.tagline}</p>
            <p className={entries === null ? "status" : "status is-up"}>{entries === null ? t.footer.statusDown : t.footer.status}</p>
          </div>
          <nav aria-label={t.footer.product}>
            <h3>{t.footer.product}</h3>
            {navItems.map((item) => <a key={item.id} href={`#${item.id}`}>{item.label}</a>)}
          </nav>
          <nav aria-label={t.footer.start}>
            <h3>{t.footer.start}</h3>
            {store.botUrl !== null && <a href={store.botUrl} target="_blank" rel="noreferrer">{t.buyTelegram}<ArrowUpRight size={14} aria-hidden="true" /></a>}
            <a href="#beli">{t.nav.buy}</a>
            <a href="/llms.txt">llms.txt</a>
            {store.consoleLink === true && <a href="/console/login">{t.nav.console}</a>}
            <a href="/account">{t.nav.account}</a>
          </nav>
          <p className="rights">© {new Date().getFullYear()} {t.footer.rights}</p>
        </div>
      </footer>
    </div>
  );
}
