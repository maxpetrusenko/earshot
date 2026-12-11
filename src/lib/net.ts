import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import tls from "node:tls";

/**
 * Hosts on this machine, the LAN or the tailnet. An HTTP proxy (NODE_USE_ENV_PROXY with a
 * credential-injecting proxy, for example) cannot reach these, so requests to them go direct.
 */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || h.endsWith(".local") || h.endsWith(".ts.net") || h.endsWith(".localhost")) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}

/** Trust the OS store as well as Node's bundle: Tailscale certificates use a newer Let's Encrypt chain. */
function trustedCAs(): string[] | undefined {
  try {
    return [...tls.getCACertificates("default"), ...tls.getCACertificates("system")];
  } catch {
    return undefined;
  }
}

const directAgents = { http: new http.Agent(), https: new https.Agent({ ca: trustedCAs() }) };

function directFetch(url: URL, init: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const agent = url.protocol === "https:" ? directAgents.https : directAgents.http;
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => (headers[k] = v));
    const req = lib.request(url, { method: init.method ?? "GET", headers, agent, signal: init.signal ?? undefined }, (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(", ") : v);
      const status = res.statusCode ?? 502;
      // The body streams: a caller that reads it incrementally (SSE) sees data as it arrives.
      const body = [204, 205, 304].includes(status) ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
      resolve(new Response(body, { status, headers: h }));
    });
    req.on("error", reject);
    if (init.body !== undefined && init.body !== null) req.write(init.body as string);
    req.end();
  });
}

/**
 * Inside the Claude Code sandbox (SANDBOX_RUNTIME=1, proxy in http_proxy) a direct socket is refused
 * (connect EPERM). The sandbox proxy runs outside the sandbox and can reach the tailnet, so private
 * hosts go through it there; NODE_USE_ENV_PROXY makes fetch use it.
 */
export function viaSandboxProxy(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SANDBOX_RUNTIME === "1" && Boolean(env.http_proxy || env.HTTP_PROXY) && env.NODE_USE_ENV_PROXY === "1";
}

/** fetch, except private destinations skip any configured HTTP proxy (but not the sandbox proxy). */
export function netFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(input);
  return isPrivateHost(url.hostname) && !viaSandboxProxy() ? directFetch(url, init) : fetch(url, init);
}
