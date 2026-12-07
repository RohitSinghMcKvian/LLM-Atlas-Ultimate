import { describe, expect, it } from "vitest";
import {
  branchNameProblem,
  diffAgainstOrigin,
  fingerprint,
  fingerprintAll,
  pushRequestProblem,
  suggestBranchName,
  treeEntries,
  type RepoOrigin,
} from "./push";

const SHA = "a".repeat(40);
const origin = (files: Record<string, string>): RepoOrigin => ({
  owner: "o", repo: "r", ref: "main", sha: SHA,
  fingerprints: fingerprintAll(Object.entries(files).map(([path, content]) => ({ path, content }))),
});

describe("diffAgainstOrigin", () => {
  it("finds added, modified and deleted files", () => {
    const o = origin({ "a.ts": "1", "b.ts": "2", "c.ts": "3" });
    const d = diffAgainstOrigin(o, [
      { path: "a.ts", content: "1" },
      { path: "b.ts", content: "2 changed" },
      { path: "new.ts", content: "x" },
    ]);
    expect(d).toEqual([
      { path: "b.ts", kind: "modified", content: "2 changed" },
      { path: "c.ts", kind: "deleted", content: null },
      { path: "new.ts", kind: "added", content: "x" },
    ]);
  });
  it("is empty when nothing changed", () => {
    expect(diffAgainstOrigin(origin({ "a.ts": "1" }), [{ path: "a.ts", content: "1" }])).toEqual([]);
  });
  it("fingerprints differ for same-length edits", () => {
    expect(fingerprint("abc")).not.toBe(fingerprint("abd"));
  });
});

describe("branch names", () => {
  it.each(["main", "atlas/fix-1", "feature/a.b_c"])("allows %s", (n) => expect(branchNameProblem(n)).toBeNull());
  it.each(["", "a..b", "/x", "x/", "a//b", "-x", "x.lock", "a/.hidden", "has space", "x~1", "HEAD"])("refuses %s", (n) =>
    expect(branchNameProblem(n)).not.toBeNull(),
  );
  it("suggests a slug", () => {
    expect(suggestBranchName("Fix the login redirect loop!")).toBe("atlas/fix-the-login-redirect-loop");
    expect(suggestBranchName("")).toBe("atlas/changes");
  });
});

describe("pushRequestProblem", () => {
  const ok = {
    owner: "o", repo: "r", baseSha: SHA, baseRef: "main", branch: "atlas/x", message: "m",
    changes: [{ path: "a.ts", kind: "modified" as const, content: "x" }],
  };
  it("accepts a valid request", () => expect(pushRequestProblem(ok)).toBeNull());
  it("refuses publishing onto the base branch", () =>
    expect(pushRequestProblem({ ...ok, branch: "main" })).toMatch(/new branch/));
  it("refuses traversal and .git paths", () => {
    for (const path of ["../x", "a/../../b", "/abs", ".git/config", "a//b"]) {
      expect(pushRequestProblem({ ...ok, changes: [{ path, kind: "added", content: "" }] })).toMatch(/Invalid path/);
    }
  });
  it("refuses empty changes and bad repo names", () => {
    expect(pushRequestProblem({ ...ok, changes: [] })).toMatch(/no changes/);
    expect(pushRequestProblem({ ...ok, owner: "a/b" })).toMatch(/repository/);
  });
});

describe("treeEntries", () => {
  it("writes content and deletes with sha null", () => {
    expect(
      treeEntries([
        { path: "a", kind: "added", content: "x" },
        { path: "b", kind: "deleted", content: null },
      ]),
    ).toEqual([
      { path: "a", mode: "100644", type: "blob", content: "x" },
      { path: "b", mode: "100644", type: "blob", sha: null },
    ]);
  });
});
