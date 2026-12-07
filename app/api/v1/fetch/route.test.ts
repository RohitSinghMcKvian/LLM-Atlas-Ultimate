import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dns: Record<string, string[]> = {};
vi.mock("node:dns/promises", () => ({
  lookup: async (host: string) => {
    const a = dns[host];
    if (!a) throw new Error("ENOTFOUND");
    return a.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  },
}));

import { POST } from "./route";

function req(body: unknown) {
  return new Request("http://atlas/api/v1/fetch", { method: "POST", body: JSON.stringify(body) }) as any;
}

describe("POST /api/v1/fetch", () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    dns["example.com"] = ["93.184.216.34"];
    dns["evil.example"] = ["10.0.0.7"];
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("returns readable text for an html page", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response("<html><head><title>Hi</title></head><body><p>Hello world</p></body></html>", {
        headers: { "content-type": "text/html" },
      }),
    ) as any;
    const res = await POST(req({ url: "https://example.com/" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ title: "Hi", text: "Hello world", status: 200, truncated: false });
  });

  it("refuses a host that resolves to a private address", async () => {
    globalThis.fetch = vi.fn() as any;
    const res = await POST(req({ url: "https://evil.example/" }));
    expect(res.status).toBe(400);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("re-guards every redirect hop", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } }),
    ) as any;
    const res = await POST(req({ url: "https://example.com/r" }));
    expect(res.status).toBe(502);
    expect((await res.json()).error).toMatch(/Redirect refused/);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("follows a public redirect and refuses binary content", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: "/file.pdf" } }))
      .mockResolvedValueOnce(new Response("%PDF", { headers: { "content-type": "application/pdf" } }));
    globalThis.fetch = fetchMock as any;
    const res = await POST(req({ url: "https://example.com/doc" }));
    expect(res.status).toBe(415);
    expect(String(fetchMock.mock.calls[1][0])).toBe("https://example.com/file.pdf");
  });
});
