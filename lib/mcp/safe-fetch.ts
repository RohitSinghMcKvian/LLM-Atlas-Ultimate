// Server-side fetch of a third-party URL for the MCP authorization flow, with
// the same two SSRF layers as the connector proxy: the URL guard (https only,
// no private/loopback/metadata literals, no credentials) and DNS resolution
// checked across every address. Redirects are refused, size and time capped.
// Server-only: imports node:dns.

import { lookup } from "node:dns/promises";
import { addressesArePublic, guardConnectorUrl } from "./url-guard";

const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 15_000;

export interface SafeResponse {
  status: number;
  headers: Headers;
  text: string;
}

export async function safeFetch(
  raw: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<SafeResponse | { error: string }> {
  const guard = guardConnectorUrl(raw);
  if (!guard.ok || !guard.url) return { error: guard.reason ?? "Refused URL." };
  try {
    const records = await lookup(guard.url.hostname, { all: true });
    if (!addressesArePublic(records.map((r) => r.address))) {
      return { error: `${guard.url.hostname} resolves to a private or loopback address.` };
    }
  } catch {
    return { error: `Could not resolve ${guard.url.hostname}.` };
  }
  try {
    const res = await fetch(guard.url, {
      method: init.method ?? "GET",
      headers: { accept: "application/json", ...init.headers },
      body: init.body,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    if (text.length > MAX_BYTES) return { error: "Response too large." };
    return { status: res.status, headers: res.headers, text };
  } catch (e) {
    const name = (e as Error).name;
    return { error: name === "TimeoutError" ? `${guard.url.hostname} did not respond in time.` : `Could not reach ${guard.url.hostname}.` };
  }
}

export function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
