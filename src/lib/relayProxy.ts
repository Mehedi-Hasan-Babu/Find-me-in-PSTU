import { timingSafeEqual } from "node:crypto";

type UpstreamConfig =
  | { kind: "local" }
  | { kind: "invalid"; message: string }
  | { kind: "proxy"; origin: string; secret: string };

function upstreamConfig(): UpstreamConfig {
  const upstream = process.env.RELAY_UPSTREAM_URL?.trim();
  const secret = process.env.RELAY_UPSTREAM_SECRET?.trim();

  if (!upstream && !secret) {
    if (process.env.VERCEL === "1") {
      return {
        kind: "invalid",
        message: "Vercel requires RELAY_UPSTREAM_URL and RELAY_UPSTREAM_SECRET to use a shared relay.",
      };
    }
    return { kind: "local" };
  }
  if (!upstream || !secret) {
    return {
      kind: "invalid",
      message: "RELAY_UPSTREAM_URL and RELAY_UPSTREAM_SECRET must both be configured.",
    };
  }

  try {
    const url = new URL(upstream);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    ) {
      return {
        kind: "invalid",
        message: "RELAY_UPSTREAM_URL must be an HTTP(S) origin without a path or credentials.",
      };
    }

    return { kind: "proxy", origin: url.origin, secret };
  } catch {
    return {
      kind: "invalid",
      message: "RELAY_UPSTREAM_URL must be a valid HTTP(S) origin.",
    };
  }
}

function errorResponse(message: string, status: number): Response {
  return Response.json(
    { error: message },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** Forward Vercel API traffic to the single process that owns relay state. */
export async function forwardRelayRequest(
  request: Request,
  path: "/api/relay" | "/api/relay/stream" | "/api/presence",
): Promise<Response | null> {
  const config = upstreamConfig();
  if (config.kind === "local") return null;
  if (config.kind === "invalid") return errorResponse(config.message, 503);

  const incomingUrl = new URL(request.url);
  const targetUrl = new URL(path, `${config.origin}/`);
  targetUrl.search = incomingUrl.search;

  const headers = new Headers();
  for (const name of [
    "authorization",
    "content-type",
    "accept",
    "x-forwarded-for",
    "x-real-ip",
  ]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("x-relay-proxy-secret", config.secret);

  const init: RequestInit = {
    method: request.method,
    headers,
    cache: "no-store",
    signal: request.signal,
  };

  try {
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = await request.arrayBuffer();
    }
    const upstream = await fetch(targetUrl, init);
    const responseHeaders = new Headers();
    for (const name of ["content-type", "cache-control", "retry-after", "x-accel-buffering"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    if (!responseHeaders.has("cache-control")) {
      responseHeaders.set("cache-control", "no-store");
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    console.error("[relay-proxy] Upstream request failed.", error);
    return errorResponse("The relay service is unavailable. Please retry shortly.", 502);
  }
}

/** Restrict the single relay service to requests forwarded by the Vercel app. */
export function authorizeRelayServiceRequest(request: Request): Response | null {
  const expected = process.env.RELAY_SERVICE_SECRET?.trim();
  if (!expected) return null;

  const provided = request.headers.get("x-relay-proxy-secret");
  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided ?? "");
  if (
    providedBytes.length !== expectedBytes.length ||
    !timingSafeEqual(providedBytes, expectedBytes)
  ) {
    return errorResponse("Relay proxy authorization is misconfigured.", 503);
  }
  return null;
}
