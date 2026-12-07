import { describe, expect, it } from "vitest";
import { executeTool, commandTimeoutSeconds, READONLY_TOOLS } from "./tools";
import type { Workspace } from "./workspace";

function fakeWorkspace(init: Record<string, string>) {
  const fs = new Map(Object.entries(init));
  const execCalls: { command: string; timeoutMs?: number }[] = [];
  const ws: Workspace = {
    kind: "memory",
    listFiles: async () => [...fs].map(([path, c]) => ({ path, size: c.length })),
    readFile: async (p) => {
      if (!fs.has(p)) throw new Error(`no such file ${p}`);
      return fs.get(p)!;
    },
    writeFile: async (p, c) => void fs.set(p, c),
    deleteFile: async (p) => void fs.delete(p),
    exists: async (p) => fs.has(p),
    exec: async (command, _onChunk, timeoutMs) => {
      execCalls.push({ command, timeoutMs });
      return { code: 0, output: "ok" };
    },
    killActive: () => {},
    onServerReady: () => {},
  };
  return { ws, execCalls };
}

describe("read_file", () => {
  it("returns small files whole", async () => {
    const { ws } = fakeWorkspace({ "a.txt": "hello" });
    expect((await executeTool(ws, "read_file", '{"path":"a.txt"}')).result).toBe("hello");
  });
  it("makes every line of a large file reachable", async () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `const v${i} = ${i};`);
    const { ws } = fakeWorkspace({ "big.js": lines.join("\n") });
    const first = await executeTool(ws, "read_file", '{"path":"big.js"}');
    const m = first.result.match(/lines 1-(\d+) of 5000 — call read_file again with offset (\d+)/);
    expect(m).not.toBeNull();
    const last = await executeTool(ws, "read_file", '{"path":"big.js","offset":4999,"limit":5}');
    expect(last.result).toBe("[big.js: lines 4999-5000 of 5000]\nconst v4998 = 4998;\nconst v4999 = 4999;");
  });
});

describe("grep and glob tools", () => {
  const files = { "src/a.ts": "export const answer = 42;", "src/b.ts": "import { answer } from './a';", "x.md": "answer" };
  it("grep finds content with line numbers", async () => {
    const { ws } = fakeWorkspace(files);
    const r = await executeTool(ws, "grep", '{"pattern":"answer\\\\s*=","output_mode":"content"}');
    expect(r.result).toBe("src/a.ts:1:export const answer = 42;");
    expect(r.isError).toBeUndefined();
  });
  it("grep reports a bad regex as an error, not a throw", async () => {
    const { ws } = fakeWorkspace(files);
    const r = await executeTool(ws, "grep", '{"pattern":"("}');
    expect(r.isError).toBe(true);
  });
  it("glob lists matching paths", async () => {
    const { ws } = fakeWorkspace(files);
    expect((await executeTool(ws, "glob", '{"pattern":"src/*.ts"}')).result).toBe("src/a.ts\nsrc/b.ts");
  });
  it("grep and glob are available to read-only runs", () => {
    const names = READONLY_TOOLS.map((t) => t.function.name);
    expect(names).toEqual(expect.arrayContaining(["grep", "glob", "read_file", "list_files"]));
    expect(names).not.toContain("write_file");
  });
});

describe("run_command timeout", () => {
  it("defaults to 120s and clamps at 600s", async () => {
    expect(commandTimeoutSeconds(undefined)).toBe(120);
    expect(commandTimeoutSeconds(-5)).toBe(120);
    expect(commandTimeoutSeconds(9999)).toBe(600);
    const { ws, execCalls } = fakeWorkspace({});
    await executeTool(ws, "run_command", '{"command":"npm test","timeout_seconds":300}');
    expect(execCalls[0]).toEqual({ command: "npm test", timeoutMs: 300_000 });
  });
});

describe("web_fetch policy", () => {
  it("asks by default, even for a policy saved before the tool existed", async () => {
    const { policyFor, DEFAULT_POLICY } = await import("./policy");
    expect(DEFAULT_POLICY.web_fetch).toBe("ask");
    expect(policyFor({ read_file: "allow" }, "web_fetch")).toBe("ask");
    expect(policyFor({ web_fetch: "allow" }, "web_fetch")).toBe("allow");
    expect(policyFor(undefined, "grep")).toBe("allow");
  });
});
