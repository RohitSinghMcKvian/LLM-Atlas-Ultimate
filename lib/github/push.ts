// Publishing Atlas Code workspace changes back to GitHub: a branch, one commit
// and optionally a pull request. Pure helpers here (what changed, whether a
// branch name is legal, the tree payload); the network half is
// app/api/v1/github/push.
//
// Deliberately not a git implementation. The workspace remembers the commit it
// was imported from and a fingerprint of every imported file, so "what changed"
// is a comparison against that, and the commit is built with GitHub's Git Data
// API (tree with base_tree → commit → ref). That needs no .git directory, no
// packfiles and no isomorphic-git in the bundle.

/** Where an imported workspace came from. */
export interface RepoOrigin {
  owner: string;
  repo: string;
  /** Branch imported — the pull request target. */
  ref: string;
  /** Branch Atlas last published to from this workspace, if any. */
  headBranch?: string;
  /** Commit the files were read at. */
  sha: string;
  /** path → fingerprint of the content as imported. */
  fingerprints: Record<string, string>;
}

/** FNV-1a over UTF-16 code units, plus length. Change detection, not security. */
export function fingerprint(content: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < content.length; i++) {
    h ^= content.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${content.length.toString(36)}-${h.toString(36)}`;
}

export function fingerprintAll(files: { path: string; content: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of files) out[f.path] = fingerprint(f.content);
  return out;
}

export interface FileChange {
  path: string;
  kind: "added" | "modified" | "deleted";
  /** New content; null for a deletion. */
  content: string | null;
}

/**
 * Compare the workspace with its origin. Only paths the importer could have
 * brought in are eligible for deletion, so a file skipped at import (a binary,
 * a lockfile) is never deleted upstream just because the workspace lacks it.
 */
export function diffAgainstOrigin(
  origin: RepoOrigin,
  current: { path: string; content: string }[],
): FileChange[] {
  const changes: FileChange[] = [];
  const seen = new Set<string>();
  for (const f of current) {
    seen.add(f.path);
    const before = origin.fingerprints[f.path];
    if (before === undefined) changes.push({ path: f.path, kind: "added", content: f.content });
    else if (before !== fingerprint(f.content)) changes.push({ path: f.path, kind: "modified", content: f.content });
  }
  for (const path of Object.keys(origin.fingerprints)) {
    if (!seen.has(path)) changes.push({ path, kind: "deleted", content: null });
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * git check-ref-format rules, applied to a branch name. Returns a reason when
 * the name is not allowed, or null when it is.
 */
export function branchNameProblem(name: string): string | null {
  if (!name) return "Branch name is required.";
  if (name.length > 200) return "Branch name is too long.";
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) return "Use letters, digits, '.', '_', '-' and '/' only.";
  if (name.startsWith("/") || name.endsWith("/") || name.includes("//")) return "No leading, trailing or doubled '/'.";
  if (name.startsWith("-")) return "Branch name cannot start with '-'.";
  if (name.includes("..")) return "Branch name cannot contain '..'.";
  if (name.endsWith(".") || name.endsWith(".lock")) return "Branch name cannot end with '.' or '.lock'.";
  if (name.split("/").some((s) => s.startsWith("."))) return "No path component may start with '.'.";
  if (name === "HEAD") return "HEAD is not a branch name.";
  return null;
}

/** A default branch name from a commit message: "atlas/fix-login-redirect". */
export function suggestBranchName(message: string): string {
  const slug = message
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return `atlas/${slug || "changes"}`;
}

/** Tree entries for POST /git/trees with base_tree. Deletions use sha: null. */
export function treeEntries(changes: FileChange[]) {
  return changes.map((c) =>
    c.content === null
      ? { path: c.path, mode: "100644", type: "blob", sha: null }
      : { path: c.path, mode: "100644", type: "blob", content: c.content },
  );
}

export interface PushRequest {
  owner: string;
  repo: string;
  /** Commit the new branch starts from (the import's sha). */
  baseSha: string;
  /** Branch the PR targets. */
  baseRef: string;
  branch: string;
  /**
   * Add a commit to `branch`, which must already exist with its head at
   * `baseSha` — the branch this workspace published to last time. A
   * fast-forward only; anything else is refused.
   */
  continueBranch?: boolean;
  message: string;
  changes: FileChange[];
  pullRequest?: { title: string; body?: string; draft?: boolean };
}

export interface PushResult {
  branch: string;
  commitSha: string;
  commitUrl: string;
  pullRequestUrl?: string;
  pullRequestNumber?: number;
  /** Set when the commit landed but the PR could not be opened. */
  pullRequestError?: string;
}

export const PUSH_MAX_FILES = 300;
export const PUSH_MAX_BYTES = 8 * 1024 * 1024;

/** Validate a push request; returns a reason or null. */
export function pushRequestProblem(r: Partial<PushRequest>): string | null {
  const seg = /^[A-Za-z0-9._-]{1,100}$/;
  if (!r.owner || !seg.test(r.owner) || !r.repo || !seg.test(r.repo)) return "Invalid repository.";
  if (!r.baseSha || !/^[0-9a-f]{40}$/.test(r.baseSha)) return "Invalid base commit.";
  const bp = branchNameProblem(r.branch ?? "");
  if (bp) return bp;
  if (!r.baseRef || branchNameProblem(r.baseRef)) return "Invalid base branch.";
  if (r.branch === r.baseRef) return "Publish to a new branch, not the branch you imported from.";
  if (!r.message?.trim()) return "Commit message is required.";
  if (!Array.isArray(r.changes) || r.changes.length === 0) return "There are no changes to publish.";
  if (r.changes.length > PUSH_MAX_FILES) return `Too many files (max ${PUSH_MAX_FILES}).`;
  let bytes = 0;
  for (const c of r.changes) {
    if (!c || typeof c.path !== "string" || !c.path || c.path.startsWith("/") || c.path.split("/").some((s) => s === ".." || s === "." || s === "" || s === ".git")) {
      return `Invalid path: ${String(c?.path)}`;
    }
    if (c.content !== null && typeof c.content !== "string") return `Invalid content for ${c.path}.`;
    bytes += c.content?.length ?? 0;
  }
  if (bytes > PUSH_MAX_BYTES) return "Changes are larger than 8 MB.";
  if (r.pullRequest && !r.pullRequest.title?.trim()) return "Pull request title is required.";
  return null;
}
