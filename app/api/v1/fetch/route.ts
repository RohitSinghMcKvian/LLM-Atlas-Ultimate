import { NextRequest } from "next/server";
import { lookup } from "node:dns/promises";
import { addressesArePublic } from "@/lib/mcp/url-guard";
import {
  clampChars,
  contentKind,
  FETCH_MAX_BYTES,
  FETCH_MAX_REDIRECTS,
  guardFetchUrl,
  htmlToText,
  truncateText,
  type FetchedPage,
} from "@/lib/web/fetch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Fetch one public web page and return its readable text (the agent's
 * `web_fetch`). Stateless: no cache, no cookies, nothing stored or logged.
 *
 * It is a server-side fetch of a model-chosen URL, so it is an SSRF primitive
 * unless every hop is checked. Each URL — the first and every redirect target —
 * passes the same two layers as the MCP proxy: host/literal-IP rules, then DNS
 * resolution checked across all returned addresses. Redirects are followed
 * manually so no hop skips the guard.
 */

const TIMEOUT_MS = 15_000;
const UA = "Mozilla/5.0 (compatible; AtlasFetch/1.0)";

function bad(error: string, status = 400) {
  return Response.json({ error }, { status });
}

async function hostIsPublic(hostname: string): Promise<boolean> {
  try {
    const records = await lookup(hostname, { all: true });
    return addressesArePublic(records.map((r) => r.address));
  } catch {
    return false;
  }
}

async function readCapped(res: Response): Promise<string | null> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > FETCH_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    buf.set(c, o);
    o += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(buf);
}

export async function POST(req: NextRequest) {
  let body: { url?: unknown; maxChars?: unknown };
  try {
    body = await req.json();
  } catch {
    return bad("Invalid JSON body");
  }
  const first = guardFetchUrl(String(body.url ?? ""));
  if (!first.ok || !first.url) return bad(first.reason ?? "Refused");
  const maxChars = clampChars(body.maxChars);

  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let target = first.url;
  try {
    for (let hop = 0; ; hop++) {
      if (!(await hostIsPublic(target.hostname))) {
        return bad("That host resolves to a private or loopback address, or could not be resolved.");
      }
      const res = await fetch(target, {
        headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5" },
        redirect: "manual",
        cache: "no-store",
        signal,
      });

      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        if (hop >= FETCH_MAX_REDIRECTS) return bad("Too many redirects.", 502);
        const next = guardFetchUrl(new URL(res.headers.get("location")!, target).href);
        if (!next.ok || !next.url) return bad(`Redirect refused: ${next.reason ?? "invalid target"}`, 502);
        await res.body?.cancel().catch(() => {});
        target = next.url;
        continue;
      }

      const contentType = res.headers.get("content-type") ?? "";
      const kind = contentKind(contentType);
      if (kind === "unsupported") {
        await res.body?.cancel().catch(() => {});
        return bad(`Unsupported content type: ${contentType.split(";")[0] || "unknown"}. Only HTML, text and JSON pages can be read.`, 415);
      }
      const raw = await readCapped(res);
      if (raw == null) return bad("Page is larger than 3 MB.", 502);

      let title = "";
      let text = raw;
      if (kind === "html") ({ title, text } = htmlToText(raw, target.href));
      else if (kind === "json") {
        try {
          text = JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
          /* leave raw */
        }
      }
      const cut = truncateText(text, maxChars);
      const page: FetchedPage = {
        url: first.url.href,
        finalUrl: target.href,
        status: res.status,
        title,
        contentType: contentType.split(";")[0],
        text: cut.text,
        truncated: cut.truncated,
        totalChars: text.length,
      };
      return Response.json(page);
    }
  } catch (e) {
    const name = (e as Error).name;
    return bad(name === "TimeoutError" || name === "AbortError" ? `Page did not respond within ${TIMEOUT_MS / 1000}s.` : "Could not reach that page.", 504);
  }
}
