import { useCallback, useEffect, useState } from "react";

/** One package from the public store. */
export interface StorePackage {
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
export const isReseller = (plan: StorePackage): boolean => typeof plan.resellerSlots === "number";

/** What `/v1/store` returns. */
export interface PublicStore {
  readonly packages: readonly StorePackage[];
  readonly botUrl: string | null;
  /** False while the console sits behind an access key, so the link would only 404. */
  readonly consoleLink?: boolean;
}

/** One live model from `/v1/catalog`. */
export interface CatalogEntry {
  readonly id: string;
  readonly provider: string;
  readonly name: string | null;
  readonly contextTokens: number | null;
}

/** Loading state of the live catalog. */
export type CatalogState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | { readonly status: "ready"; readonly entries: readonly CatalogEntry[] };

/** Shortens a token count, for example 100000000 to 100M. */
export function formatTokenAmount(value: number): string {
  if (value >= 1_000_000_000) return `${Math.round(value / 100_000_000) / 10}B`;
  if (value >= 1_000_000) return `${Math.round(value / 100_000) / 10}M`;
  if (value >= 1_000) return `${Math.round(value / 100) / 10}K`;
  return String(value);
}

/** Formats a price in rupiah. */
export function formatIdr(value: number): string {
  return `Rp${value.toLocaleString("id-ID")}`;
}

/** Shortens a context window size. */
export function formatContext(tokens: number): string {
  return tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M` : `${Math.round(tokens / 1000)}K`;
}

/** Loads packages and the bot link; stays empty when the store cannot be read. */
export function useStore(): PublicStore {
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

/** Loads the live model catalog, with a retry for failures. */
export function useCatalog(): { readonly state: CatalogState; readonly retry: () => void } {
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

/** Clipboard copy that remembers which key was copied for a moment. */
export function useCopy(): { readonly copied: string | null; readonly copy: (key: string, text: string) => void } {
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

/** Reads a saved preference, or null when storage is refused. */
export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Saves a preference when storage allows it. */
export function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Preferences are a convenience; private windows may refuse storage.
  }
}
