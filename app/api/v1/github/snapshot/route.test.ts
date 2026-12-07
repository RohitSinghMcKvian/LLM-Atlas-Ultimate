import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const SHA = "b".repeat(40);
const req = (body: unknown, token?: string) =>
  new Request("http://atlas/api/v1/github/snapshot", {
    method: "POST",
    body: JSON.stringify(body),
    headers: token ? { "x-github-token": token } : {},
  }) as any;

describe("POST /api/v1/github/snapshot", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("resolves the default branch, reads the tree and downloads text files at the commit", async () => {
    const calls: { url: string; auth?: string }[] = [];
    globalThis.fetch = vi.fn(async (url: any, init: any) => {
      const u = String(url);
      calls.push({ url: u, auth: init?.headers?.Authorization });
      if (u.endsWith("/repos/acme/app")) return Response.json({ default_branch: "trunk" });
      if (u.includes("/git/trees/trunk")) {
        return Response.json({
          sha: SHA,
          truncated: false,
          tree: [
            { path: "README.md", type: "blob", size: 5 },
            { path: "logo.png", type: "blob", size: 5 },
            { path: "src/a.ts", type: "blob", size: 5 },
          ],
        });
      }
      if (u.startsWith(`https://raw.githubusercontent.com/acme/app/${SHA}/`)) return new Response(`file:${u.split("/").pop()}`);
      return new Response("nope", { status: 404 });
    }) as any;

    const res = await POST(req({ repo: "https://github.com/acme/app" }, "tok"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ref).toBe("trunk");
    expect(body.files).toEqual([
      { path: "README.md", content: "file:README.md" },
      { path: "src/a.ts", content: "file:a.ts" },
    ]);
    expect(body.skipped.binary).toBe(1);
    expect(calls.every((c) => c.auth === "Bearer tok")).toBe(true);
    expect(calls.every((c) => /^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//.test(c.url))).toBe(true);
  });

  it("rejects a bad repo or ref before any request", async () => {
    globalThis.fetch = vi.fn() as any;
    expect((await POST(req({ repo: "not a repo!!" }))).status).toBe(400);
    expect((await POST(req({ repo: "a/b", ref: "../../x" }))).status).toBe(400);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("explains a 404 as possibly private", async () => {
    globalThis.fetch = vi.fn(async () => new Response("", { status: 404 })) as any;
    const res = await POST(req({ repo: "acme/secret", ref: "main" }));
    expect((await res.json()).error).toMatch(/private/);
  });
});
