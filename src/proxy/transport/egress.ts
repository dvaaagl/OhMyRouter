import { AsyncLocalStorage } from "node:async_hooks";

/** Fetch signature accepted by the egress scope. */
export type EgressFetch = (url: string, init: RequestInit) => Promise<Response>;

const scope = new AsyncLocalStorage<EgressFetch>();

/**
 * Runs account work, such as model discovery or a token refresh, over that account's proxy.
 *
 * @param fetcher Proxy fetcher, or null for a direct connection.
 * @param run Work to run.
 * @returns The result of `run`.
 */
export function withEgressFetcher<T>(fetcher: EgressFetch | null, run: () => Promise<T>): Promise<T> {
  return fetcher === null ? run() : scope.run(fetcher, run);
}

/**
 * Fetches through the current account's proxy, or directly outside `withEgressFetcher`.
 *
 * @param input Request URL.
 * @param init Request options.
 * @returns The response.
 */
export function egressFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const fetcher = scope.getStore();
  if (fetcher === undefined) return fetch(input, init);
  const url = input instanceof Request ? input.url : String(input);
  return fetcher(url, init ?? {});
}
