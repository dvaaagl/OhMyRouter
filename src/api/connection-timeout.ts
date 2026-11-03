/** The part of the Bun server that controls one connection's idle timeout. */
export interface ConnectionTimeoutServer {
  timeout(request: Request, seconds: number): void;
}

/** Longest silence on a started stream: the upstream idle limit plus a margin, so a stalled client is still dropped. */
export const STREAM_CONNECTION_IDLE_SECONDS = 120;

const servers = new WeakMap<Request, ConnectionTimeoutServer>();

/**
 * Remembers which server owns a request, so later stages can change its idle timeout.
 *
 * @param request Incoming request.
 * @param server Server that accepted it.
 */
export function bindConnectionServer(request: Request, server: ConnectionTimeoutServer): void {
  servers.set(request, server);
}

/**
 * Turns off the idle timeout while the proxy waits for an upstream that has not sent anything yet.
 * Call it after authentication and the body read, so slow unauthenticated clients stay bounded.
 * The upstream connect, first-byte, and total timeouts still bound this wait.
 *
 * @param request Incoming request.
 */
export function holdConnectionForUpstream(request: Request): void {
  servers.get(request)?.timeout(request, 0);
}

/**
 * Restores an idle limit once the response is ready to be sent.
 *
 * @param request Incoming request.
 * @param seconds Idle limit.
 */
export function limitConnectionIdle(request: Request, seconds: number = STREAM_CONNECTION_IDLE_SECONDS): void {
  servers.get(request)?.timeout(request, seconds);
}
