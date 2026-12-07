import { describe, expect, it } from "vitest";
import { contentKind, decodeEntities, guardFetchUrl, htmlToText, truncateText, clampChars, formatPageForModel } from "./fetch";

describe("guardFetchUrl", () => {
  it("allows public http and https, drops the fragment", () => {
    expect(guardFetchUrl("http://example.com/a").ok).toBe(true);
    expect(guardFetchUrl("https://example.com/a#x").url?.href).toBe("https://example.com/a");
  });
  it.each([
    "ftp://example.com",
    "file:///etc/passwd",
    "http://localhost:3000",
    "http://127.0.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/",
    "http://[::1]/",
    "http://0x7f000001/",
    "http://user:pw@example.com/",
    "http://printer.local/",
    "not a url",
  ])("refuses %s", (u) => {
    expect(guardFetchUrl(u).ok).toBe(false);
  });
});

describe("contentKind", () => {
  it("classifies", () => {
    expect(contentKind("text/html; charset=utf-8")).toBe("html");
    expect(contentKind("application/ld+json")).toBe("json");
    expect(contentKind("text/markdown")).toBe("text");
    expect(contentKind("application/pdf")).toBe("unsupported");
    expect(contentKind("image/png")).toBe("unsupported");
  });
});

describe("htmlToText", () => {
  const html = `<!doctype html><html><head><title>Docs &amp; Guides</title><script>alert(1)</script><style>p{}</style></head>
  <body><nav><a href="/x">Home</a></nav>
  <main><h1>Install</h1><p>Run <code>npm i atlas</code> then read the <a href="/guide">guide</a>.</p>
  <ul><li>One</li><li>Two</li></ul><pre><code>const a = 1 &lt; 2;</code></pre>
  <p>${"Long paragraph text. ".repeat(20)}</p><a href="javascript:evil()">bad</a></main>
  <footer>© footer</footer></body></html>`;
  const { title, text } = htmlToText(html, "https://docs.example.com/start");

  it("extracts title and main content without scripts, nav or footer", () => {
    expect(title).toBe("Docs & Guides");
    expect(text).toContain("# Install");
    expect(text).not.toContain("alert");
    expect(text).not.toContain("Home");
    expect(text).not.toContain("footer");
  });
  it("keeps links absolute, code inline and lists", () => {
    expect(text).toContain("[guide](https://docs.example.com/guide)");
    expect(text).toContain("`npm i atlas`");
    expect(text).toContain("- One\n- Two");
    expect(text).toContain("const a = 1 < 2;");
    expect(text).not.toContain("javascript:");
  });
});

describe("helpers", () => {
  it("decodes numeric and named entities", () => {
    expect(decodeEntities("&#65;&#x42;&nbsp;&hellip;&bogus;")).toBe("AB …&bogus;");
  });
  it("truncates on a line boundary and clamps budgets", () => {
    const t = truncateText("a".repeat(90) + "\n" + "b".repeat(50), 100);
    expect(t).toEqual({ text: "a".repeat(90), truncated: true });
    expect(clampChars(undefined)).toBe(20_000);
    expect(clampChars(10 ** 9)).toBe(60_000);
  });
  it("formats a truncated page with a hint", () => {
    const s = formatPageForModel({
      url: "u", finalUrl: "https://e.com", status: 200, title: "T", contentType: "text/html",
      text: "body", truncated: true, totalChars: 9000,
    });
    expect(s).toMatch(/^URL: https:\/\/e.com\nTitle: T\nHTTP 200\n\nbody\n\n\[truncated: showing 4 of 9000/);
  });
});
