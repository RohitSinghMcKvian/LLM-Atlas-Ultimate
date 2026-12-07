import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const BASE = "a".repeat(40);
const req = (body: unknown, token: string | null = "tok") =>
  new Request("http://atlas/api/v1/github/push", {
    method: "POST",
    body: JSON.stringify(body),
    headers: token ? { "x-github-token": token } : {},
  }) as any;
const valid = {
  owner: "acme", repo: "app", baseSha: BASE, baseRef: "main", branch: "atlas/fix", message: "Fix it",
  changes: [{ path: "src/a.ts", kind: "modified", content: "new" }, { path: "old.ts", kind: "deleted", content: null }],
  pullRequest: { title: "Fix it", body: "desc" },
};

function github(overrides: Record<string, (init: any) => Response> = {}) {
  const calls: { method: string; url: string; body?: any }[] = [];
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    const u = String(url).replace("https://api.github.com/repos/acme/app", "");
    const method = init?.method ?? "GET";
    calls.push({ method, url: u, body: init?.body ? JSON.parse(init.body) : undefined });
    const key = `${method} ${u}`;
    if (overrides[key]) return overrides[key](init);
    if (key === "GET /git/ref/heads/atlas/fix") return new Response("", { status: 404 });
    if (key === `GET /git/commits/${BASE}`) return Response.json({ tree: { sha: "t0" } });
    if (key === "POST /git/trees") return Response.json({ sha: "t1" });
    if (key === "POST /git/commits") return Response.json({ sha: "c".repeat(40) });
    if (key === "POST /git/refs") return Response.json({});
    if (key === "POST /pulls") return Response.json({ html_url: "https://github.com/acme/app/pull/7", number: 7 });
    return new Response("unexpected", { status: 500 });
  }) as any;
  return calls;
}

describe("POST /api/v1/github/push", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("creates tree, commit, branch and PR in order", async () => {
    const calls = github();
    const res = await POST(req(valid));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ branch: "atlas/fix", pullRequestNumber: 7, commitSha: "c".repeat(40) });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /git/ref/heads/atlas/fix",
      `GET /git/commits/${BASE}`,
      "POST /git/trees",
      "POST /git/commits",
      "POST /git/refs",
      "POST /pulls",
    ]);
    expect(calls[2].body).toEqual({
      base_tree: "t0",
      tree: [
        { path: "src/a.ts", mode: "100644", type: "blob", content: "new" },
        { path: "old.ts", mode: "100644", type: "blob", sha: null },
      ],
    });
    expect(calls[3].body.parents).toEqual([BASE]);
    expect(calls[4].body).toEqual({ ref: "refs/heads/atlas/fix", sha: "c".repeat(40) });
    expect(calls[5].body).toMatchObject({ head: "atlas/fix", base: "main" });
  });

  it("refuses an existing branch unless continuing from its head", async () => {
    github({ "GET /git/ref/heads/atlas/fix": () => Response.json({ object: { sha: BASE } }) });
    expect((await POST(req(valid))).status).toBe(409);

    const calls = github({ "GET /git/ref/heads/atlas/fix": () => Response.json({ object: { sha: BASE } }), "PATCH /git/refs/heads/atlas/fix": () => Response.json({}) });
    const res = await POST(req({ ...valid, continueBranch: true, pullRequest: undefined }));
    expect(res.status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", body: { force: false } });

    github({ "GET /git/ref/heads/atlas/fix": () => Response.json({ object: { sha: "f".repeat(40) } }) });
    const moved = await POST(req({ ...valid, continueBranch: true }));
    expect(moved.status).toBe(409);
    expect((await moved.json()).error).toMatch(/moved on GitHub/);
  });

  it("needs a token and a valid request before calling GitHub", async () => {
    const calls = github();
    expect((await POST(req(valid, null))).status).toBe(401);
    expect((await POST(req({ ...valid, branch: "main" }))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("reports a PR failure after a successful push", async () => {
    github({ "POST /pulls": () => new Response("", { status: 422 }) });
    const body = await (await POST(req(valid))).json();
    expect(body.commitSha).toBe("c".repeat(40));
    expect(body.pullRequestError).toMatch(/branch was pushed/);
  });

  it("explains a permission failure", async () => {
    github({ "POST /git/trees": () => new Response("", { status: 404 }) });
    const res = await POST(req(valid));
    expect((await res.json()).error).toMatch(/write access/);
  });
});
