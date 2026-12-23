import type { CSSProperties } from "react";
import { Check } from "lucide-react";

import { BuyButton } from "./controls";
import type { LandingCopy } from "./copy";
import { formatIdr, formatTokenAmount, isReseller, type PublicStore, type StorePackage } from "./data";
import { QR_CELLS } from "./visuals";

function allowance(t: LandingCopy, plan: StorePackage): string {
  if (plan.kind === "token" && typeof plan.tokenQuota === "number") return t.pricing.tokenBalance(formatTokenAmount(plan.tokenQuota));
  if (typeof plan.fairUseDailyTokens === "number") return t.pricing.fairUse(formatTokenAmount(plan.fairUseDailyTokens));
  return `${t.pricing.quota}: ${t.pricing.tokens}`;
}

/** What the price works out to per day, or per million tokens for a token balance. */
function unitPrice(t: LandingCopy, plan: StorePackage): string {
  if (plan.kind === "token" && typeof plan.tokenQuota === "number" && plan.tokenQuota > 0) return t.pricing.perMillion(formatIdr(Math.round(plan.priceIdr / (plan.tokenQuota / 1_000_000))));
  return t.pricing.perDay(formatIdr(Math.round(plan.priceIdr / Math.max(1, plan.activeDays))));
}

/** Packages read live from the store: one price board, then the reseller table. */
export function Pricing({ t, store, perToken }: { readonly t: LandingCopy; readonly store: PublicStore; readonly perToken: boolean }) {
  const plans = store.packages.filter((plan) => !isReseller(plan));
  const resellers = store.packages.filter(isReseller);
  const r = t.pricing.reseller;
  return (
    <section className="section" id="harga">
      <header className="head" data-quiet="">
        <h2>{perToken ? t.pricing.title : t.pricing.titleUnlimited}</h2>
        <p>{t.pricing.body}</p>
      </header>
      <div className="pane prices" data-glass="32" style={{ "--n": Math.max(1, plans.length || 4) } as CSSProperties}>
        {plans.length === 0 && [0, 1, 2, 3].map((index) => <div key={index} className="price is-loading" />)}
        {plans.map((plan) => (
          <article key={plan.id} className={plan.recommended ? "price is-pick" : "price"}>
            <h3>{plan.name}</h3>
            {plan.recommended && <span className="pick">{t.pricing.recommended}</span>}
            <div className="cost">
              <p className="amount">{formatIdr(plan.priceIdr)}</p>
              <p className="unit">{unitPrice(t, plan)}</p>
            </div>
            <ul>
              <li>{t.pricing.active} {plan.activeDays} {t.pricing.days}</li>
              <li>{allowance(t, plan)}</li>
              <li>{t.pricing.parallel}: {plan.parallelRequests}</li>
            </ul>
            <BuyButton t={t} botUrl={store.botUrl} packageId={plan.id} variant={plan.recommended ? "blue" : "clear"} />
          </article>
        ))}
      </div>
      <p className="note" data-quiet="">{perToken ? t.pricing.note : t.pricing.noteUnlimited}{store.botUrl === null ? ` ${t.pricing.unset}` : ""}</p>

      {resellers.length > 0 && (
        <div className="reseller" id="reseller">
          <header className="head" data-quiet="">
            <h2>{r.title}</h2>
            <p>{r.body}</p>
          </header>
          <div className="pane sellers" data-glass="32">
            {resellers.map((plan) => (
              <article key={plan.id} className="seller">
                <h3>{plan.name}{plan.recommended && <span className="pick">{t.pricing.recommended}</span>}</h3>
                <p>
                  <span>{r.slots(plan.resellerSlots ?? 0)}</span>
                  {typeof plan.maxIps === "number" && <span>{r.ips(plan.maxIps)}</span>}
                </p>
                <p>
                  <span>{t.pricing.active} {plan.activeDays} {t.pricing.days}</span>
                  <span>{t.pricing.parallel}: {plan.parallelRequests}</span>
                </p>
                <p className="amount">{formatIdr(plan.priceIdr)}</p>
                <BuyButton t={t} botUrl={store.botUrl} packageId={plan.id} variant={plan.recommended ? "blue" : "clear"} />
              </article>
            ))}
            <p className="seller-foot">{t.pricing.quota}: {t.pricing.tokens}. {r.noNotice}. {r.term}.</p>
          </div>
        </div>
      )}
    </section>
  );
}

/** Buying in chat, shown as the three things the buyer actually sees. */
export function BuySteps({ t, store }: { readonly t: LandingCopy; readonly store: PublicStore }) {
  const names = store.packages.filter((plan) => !isReseller(plan)).slice(0, 3).map((plan) => plan.name);
  const scenes = [
    <div key="pick" className="scene scene-pick">{(names.length > 0 ? names : [t.pricing.tokens]).map((name, index) => <span key={name} className={index === 1 ? "is-on" : ""}>{name}</span>)}</div>,
    <div key="qr" className="scene scene-qr">
      <svg viewBox="0 0 21 21" shapeRendering="crispEdges">{QR_CELLS.map((cell) => <rect key={`${cell.x}-${cell.y}`} x={cell.x} y={cell.y} width="1" height="1" />)}</svg>
    </div>,
    <div key="chat" className="scene scene-chat">
      <span><Check size={13} />{t.features.telegram.paid}</span>
      <span>{t.features.telegram.key}<code>omp-••••••••</code></span>
    </div>,
  ];
  return (
    <section className="section" id="beli">
      <header className="head" data-quiet="">
        <h2>{t.buy.title}</h2>
        <p>{t.buy.body}</p>
      </header>
      <ol className="steps">
        {t.buy.steps.map((step, index) => (
          <li key={step.title} data-reveal="" style={{ "--i": index } as CSSProperties}>
            <div className="step-scene" aria-hidden="true">{scenes[index]}</div>
            <div className="step-copy" data-quiet="">
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
