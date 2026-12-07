// Web page fetching for the agent — the analogue of Claude's web_fetch tool.
//
// Research used to cite search *snippets* only, so a claim was only as good as
// the two sentences a search engine chose to show. This module holds the pure
// half of fetching a page: URL validation (reusing the connector SSRF guard),
// content-type policy and an HTML → readable-text conversion. The route in
// app/api/v1/fetch does the network half.

import { guardConnectorUrl, type UrlGuardResult } from "@/lib/mcp/url-guard";

/** Characters of page text returned by default, and the ceiling a caller may ask for. */
export const FETCH_DEFAULT_CHARS = 20_000;
export const FETCH_MAX_CHARS = 60_000;
/** Raw bytes read from the upstream before giving up. */
export const FETCH_MAX_BYTES = 3 * 1024 * 1024;
export const FETCH_MAX_REDIRECTS = 5;

/**
 * Validate a page URL. Same host rules as connectors (no loopback, private,
 * link-local or metadata addresses, no credentials), but plain http is allowed:
 * the connector guard insists on https because it forwards a bearer token, and
 * a page fetch forwards nothing.
 */
export function guardFetchUrl(raw: string): UrlGuardResult {
  let url: URL;
  try {
    url = new URL(String(raw).trim());
  } catch {
    return { ok: false, reason: "Not a valid URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "Only http and https URLs can be fetched." };
  }
  // Run the shared host rules against an https copy, then hand back the original.
  const probe = new URL(url.href);
  probe.protocol = "https:";
  const res = guardConnectorUrl(probe.href);
  if (!res.ok) return { ok: false, reason: res.reason?.replace(/connector /gi, "") };
  url.hash = "";
  return { ok: true, url };
}

export type ContentKind = "html" | "text" | "json" | "unsupported";

export function contentKind(contentType: string): ContentKind {
  const t = contentType.toLowerCase().split(";")[0].trim();
  if (t === "text/html" || t === "application/xhtml+xml") return "html";
  if (t === "application/json" || t.endsWith("+json")) return "json";
  if (t.startsWith("text/") || t === "application/xml" || t.endsWith("+xml") || t === "") return "text";
  return "unsupported";
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–",
  hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™",
  middot: "·", bull: "•", laquo: "«", raquo: "»",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return NAMED_ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Elements whose whole subtree is noise for reading purposes. */
const DROP = ["script", "style", "noscript", "svg", "template", "iframe", "canvas", "head", "nav", "footer", "form", "button", "select"];

export interface PageText {
  title: string;
  text: string;
}

/**
 * HTML → readable Markdown-ish text. Not a DOM parser (none on the server
 * without a dependency); a sequence of regex passes that is good enough for
 * articles and docs, and never executes anything. Prefers <main>/<article>
 * when present, so site chrome doesn't crowd out the content.
 */
export function htmlToText(html: string, baseUrl?: string): PageText {
  let h = html.replace(/<!--[\s\S]*?-->/g, "");
  const titleMatch = h.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, " ").trim()) : "";

  for (const tag of DROP) {
    h = h.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi"), " ");
    h = h.replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi"), " ");
  }

  const main = h.match(/<main\b[^>]*>([\s\S]*)<\/main>/i) ?? h.match(/<article\b[^>]*>([\s\S]*)<\/article>/i);
  if (main && main[1].replace(/<[^>]+>/g, "").trim().length > 200) h = main[1];

  const abs = (href: string) => {
    try {
      return baseUrl ? new URL(href, baseUrl).href : href;
    } catch {
      return href;
    }
  };

  h = h
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, body: string) => `\n\n\`\`\`\n${body.replace(/<[^>]+>/g, "")}\n\`\`\`\n\n`)
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, n: string, body: string) => `\n\n${"#".repeat(Number(n))} ${body.replace(/<[^>]+>/g, "").trim()}\n\n`)
    .replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, body: string) => {
      const text = body.replace(/<[^>]+>/g, "").trim();
      if (!text) return "";
      if (/^(javascript|data|mailto):|^#/i.test(href)) return text;
      return `[${text}](${abs(decodeEntities(href))})`;
    })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, body: string) => `\`${body.replace(/<[^>]+>/g, "")}\``)
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(br|hr)\b[^>]*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|ul|ol|table|tr|blockquote|header|main|aside|dl|dt|dd|figure|figcaption)>/gi, "\n\n")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<[^>]+>/g, "");

  const text = decodeEntities(h)
    .split("\n")
    .map((l) => l.replace(/[ \t\f\v\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title, text };
}

/** Cut text to a budget on a paragraph or line boundary where one is close. */
export function truncateText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  const cut = text.slice(0, maxChars);
  const at = Math.max(cut.lastIndexOf("\n\n"), cut.lastIndexOf("\n"));
  return { text: at > maxChars * 0.8 ? cut.slice(0, at) : cut, truncated: true };
}

export function clampChars(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return FETCH_DEFAULT_CHARS;
  return Math.min(Math.floor(n), FETCH_MAX_CHARS);
}

/** What the route returns and both tools consume. */
export interface FetchedPage {
  url: string;
  finalUrl: string;
  status: number;
  title: string;
  contentType: string;
  text: string;
  truncated: boolean;
  totalChars: number;
}

/** Format a fetched page for a model's tool result. */
export function formatPageForModel(p: FetchedPage): string {
  const head = [`URL: ${p.finalUrl}`, p.title ? `Title: ${p.title}` : "", `HTTP ${p.status}`]
    .filter(Boolean)
    .join("\n");
  const tail = p.truncated
    ? `\n\n[truncated: showing ${p.text.length} of ${p.totalChars} chars — call again with a larger max_chars (max ${FETCH_MAX_CHARS}) if needed]`
    : "";
  return `${head}\n\n${p.text || "(no readable text)"}${tail}`;
}

/** Browser-side caller for the route, shared by the chat and Code tools. */
export async function fetchPage(
  url: string,
  maxChars?: number,
  signal?: AbortSignal,
): Promise<{ page?: FetchedPage; error?: string }> {
  try {
    const res = await fetch("/api/v1/fetch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, maxChars }),
      signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: String(data?.error ?? `HTTP ${res.status}`) };
    return { page: data as FetchedPage };
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return { error: "Could not reach the fetch service." };
  }
}
