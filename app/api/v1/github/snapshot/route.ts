import { NextRequest } from "next/server";
import { describeStatus, githubHeaders, GITHUB_API, isGithubError, parseRepoRef } from "@/lib/github/api";
import { rawFileUrl, selectSnapshotFiles, type SnapshotResponse, type TreeItem } from "@/lib/github/snapshot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Import a repository into Atlas Code: one recursive tree call, then the
 * selected text files from raw.githubusercontent.com at the resolved commit.
 *
 * Same contract as /api/v1/github: read-only, the token arrives per request in
 * `x-github-token` and is never stored, logged or echoed, and every URL is
 * built from validated owner/repo/ref segments on fixed GitHub hosts, so no
 * caller-supplied URL is ever fetched.
 */

const TIMEOUT_MS = 45_000;
const CONCURRENCY = 8;

function fail(error: string, status = 400) {
  return Response.json({ error }, { status });
}

export async function POST(req: NextRequest) {
  let body: { repo?: unknown; ref?: unknown };
  try {
    body = await req.json();
  } catch {
    return fail("Invalid JSON body");
  }
  const parsed = parseRepoRef(String(body.repo ?? ""));
  if (isGithubError(parsed)) return fail(parsed.error);
  const ref = parsed;
  if (body.ref != null && body.ref !== "") {
    if (!/^[A-Za-z0-9._/-]{1,255}$/.test(String(body.ref)) || String(body.ref).includes("..")) {
      return fail("That ref contains characters GitHub does not allow.");
    }
    ref.ref = String(body.ref);
  }

  const token = req.headers.get("x-github-token")?.trim() || undefined;
  const headers = githubHeaders(token);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const repoPath = `${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;

  try {
    let wantRef = ref.ref;
    if (!wantRef) {
      const meta = await fetch(`${GITHUB_API}/repos/${repoPath}`, { headers, signal, redirect: "manual", cache: "no-store" });
      if (!meta.ok) return fail(describeStatus(meta.status, ref, ""), 502);
      wantRef = String((await meta.json()).default_branch ?? "main");
    }

    const treeRes = await fetch(
      `${GITHUB_API}/repos/${repoPath}/git/trees/${encodeURIComponent(wantRef)}?recursive=1`,
      { headers, signal, redirect: "manual", cache: "no-store" },
    );
    if (!treeRes.ok) return fail(describeStatus(treeRes.status, ref, ""), 502);
    const tree = (await treeRes.json()) as { sha?: string; tree?: TreeItem[]; truncated?: boolean };
    const sha = String(tree.sha ?? "");
    if (!/^[0-9a-f]{40}$/.test(sha) || !Array.isArray(tree.tree)) return fail("Unexpected response from GitHub.", 502);

    const selection = selectSnapshotFiles(tree.tree);
    const files: { path: string; content: string }[] = [];
    let failed = 0;
    let next = 0;
    const rawHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
    async function worker() {
      while (next < selection.files.length) {
        const f = selection.files[next++];
        try {
          const r = await fetch(rawFileUrl(ref.owner, ref.repo, sha, f.path), {
            headers: rawHeaders,
            signal,
            redirect: "manual",
            cache: "no-store",
          });
          if (!r.ok) {
            failed += 1;
            continue;
          }
          const text = await r.text();
          if (text.includes("\u0000")) {
            failed += 1;
            continue;
          }
          files.push({ path: f.path, content: text });
        } catch (e) {
          if ((e as Error).name === "TimeoutError") throw e;
          failed += 1;
        }
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    files.sort((a, b) => a.path.localeCompare(b.path));

    const res: SnapshotResponse = {
      owner: ref.owner,
      repo: ref.repo,
      ref: wantRef,
      sha,
      files,
      skipped: { ...selection.skipped, failed },
      treeTruncated: !!tree.truncated,
    };
    return Response.json(res);
  } catch (e) {
    const name = (e as Error).name;
    return fail(name === "TimeoutError" || name === "AbortError" ? "GitHub did not respond in time." : "Could not reach GitHub.", 504);
  }
}
