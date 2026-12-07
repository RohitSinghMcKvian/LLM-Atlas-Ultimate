import { test, expect } from "@playwright/test";

/** The public API answers with the right shapes and refuses bad input cleanly. */

test("GET /api/v1/models lists the catalog", async ({ request }) => {
  const res = await request.get("/api/v1/models");
  expect(res.ok()).toBe(true);
  const body = await res.json();
  const list = Array.isArray(body) ? body : (body.data ?? body.models);
  expect(Array.isArray(list)).toBe(true);
  expect(list.length).toBeGreaterThan(10);
});

test("GET /api/v1/providers reports provider status", async ({ request }) => {
  const res = await request.get("/api/v1/providers");
  expect(res.ok()).toBe(true);
});

test("GET /api/v1/catalog returns a snapshot", async ({ request }) => {
  const res = await request.get("/api/v1/catalog");
  expect(res.ok()).toBe(true);
});

test("POST /api/v1/router/chat rejects a malformed body with 400", async ({ request }) => {
  const bad = await request.post("/api/v1/router/chat", { data: "{", headers: { "content-type": "application/json" } });
  expect(bad.status()).toBe(400);
  const missing = await request.post("/api/v1/router/chat", { data: { modelId: "x" } });
  expect(missing.status()).toBe(400);
  expect((await missing.json()).error).toMatch(/required/);
});

test("POST /api/v1/router/chat explains an unknown model instead of crashing", async ({ request }) => {
  const res = await request.post("/api/v1/router/chat", {
    data: { modelId: "does-not-exist", messages: [{ role: "user", content: "hi" }] },
  });
  expect(res.status()).toBeGreaterThanOrEqual(400);
  expect(res.status()).toBeLessThan(600);
  const body = await res.json();
  expect(typeof body.error).toBe("string");
});
