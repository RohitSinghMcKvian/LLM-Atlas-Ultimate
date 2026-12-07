import { NextRequest } from "next/server";
import { GITHUB_API, githubHeaders } from "@/lib/github/api";
import { pushRequestProblem, treeEntries, type PushRequest, type PushResult } from "@/lib/github/push";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Publish workspace changes: create a branch from the imported commit, write
 * one commit with the changed files, and optionally open a pull request.
 *
 * The only write path to GitHub in Atlas, so its limits are the point:
 *  - **Never the base branch.** A new branch only; it refuses to move an
 *    existing branch, so nothing a user already has can be overwritten.
 *  - **The user's click is the approval.** Called only from the Publish dialog,
 *    which lists every file and the target before the button is enabled.
 *  - Same token contract as the read routes: `x-github-token`, used for this
 *    request only, never stored, logged or echoed. Fixed host, validated
 *    segments, no redirects.
 */

const TIMEOUT_MS = 60_000;

function fail(error: string, status = 400) {
  return Response.json({ error }, { status });
}

function describe(status: number, step: string): string {
  if (status === 401) return "GitHub rejected the token.";
  if (status === 403 || status === 404)
    return `GitHub refused ${step}. The token needs write access to this repository (classic: repo scope; fine-grained: Contents and Pull requests read/write).`;
  if (status === 409) return `GitHub reported a conflict while ${step}.`;
  if (status === 422) return `GitHub rejected ${step} as invalid.`;
  return `GitHub returned HTTP ${status} while ${step}.`;
}

export async function POST(req: NextRequest) {
  let body: PushRequest;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid JSON body");
  }
  const problem = pushRequestProblem(body);
  if (problem) return fail(problem);
  const token = req.headers.get("x-github-token")?.trim();
  if (!token) return fail("Publishing needs a GitHub token with write access.", 401);

  const base = `${GITHUB_API}/repos/${body.owner}/${body.repo}`;
  const headers = { ...githubHeaders(token), "content-type": "application/json" };
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const gh = (path: string, init: { method?: string; body?: unknown } = {}) =>
    fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal,
      redirect: "manual",
      cache: "no-store",
    });

  try {
    // A new branch must not exist yet. Continuing a branch Atlas published is
    // allowed only as a fast-forward from the commit this workspace is at.
    const refPath = `/git/refs/heads/${body.branch.split("/").map(encodeURIComponent).join("/")}`;
    const existing = await gh(refPath.replace("/git/refs/", "/git/ref/"));
    if (existing.ok) {
      const head = String((await existing.json()).object?.sha ?? "");
      if (!body.continueBranch) return fail(`Branch "${body.branch}" already exists. Choose another name.`, 409);
      if (head !== body.baseSha)
        return fail(`Branch "${body.branch}" has moved on GitHub since this workspace last published. Publish to a new branch instead.`, 409);
    } else if (body.continueBranch) {
      return fail(`Branch "${body.branch}" no longer exists on GitHub. Publish to a new branch instead.`, 409);
    }

    const baseCommit = await gh(`/git/commits/${body.baseSha}`);
    if (!baseCommit.ok) return fail(describe(baseCommit.status, "reading the base commit"), 502);
    const baseTree = String((await baseCommit.json()).tree?.sha ?? "");

    const tree = await gh(`/git/trees`, { method: "POST", body: { base_tree: baseTree, tree: treeEntries(body.changes) } });
    if (!tree.ok) return fail(describe(tree.status, "writing the files"), 502);
    const treeSha = String((await tree.json()).sha ?? "");

    const commit = await gh(`/git/commits`, {
      method: "POST",
      body: { message: body.message.trim(), tree: treeSha, parents: [body.baseSha] },
    });
    if (!commit.ok) return fail(describe(commit.status, "creating the commit"), 502);
    const commitSha = String((await commit.json()).sha ?? "");

    const ref = body.continueBranch
      ? await gh(refPath, { method: "PATCH", body: { sha: commitSha, force: false } })
      : await gh(`/git/refs`, { method: "POST", body: { ref: `refs/heads/${body.branch}`, sha: commitSha } });
    if (!ref.ok) return fail(describe(ref.status, body.continueBranch ? "updating the branch" : "creating the branch"), 502);

    const result: PushResult = {
      branch: body.branch,
      commitSha,
      commitUrl: `https://github.com/${body.owner}/${body.repo}/commit/${commitSha}`,
    };

    if (body.pullRequest) {
      const pr = await gh(`/pulls`, {
        method: "POST",
        body: {
          title: body.pullRequest.title.trim(),
          body: body.pullRequest.body ?? "",
          head: body.branch,
          base: body.baseRef,
          draft: !!body.pullRequest.draft,
        },
      });
      if (pr.ok) {
        const prJson = await pr.json();
        result.pullRequestUrl = String(prJson.html_url ?? "");
        result.pullRequestNumber = Number(prJson.number);
      } else {
        result.pullRequestError = `The branch was pushed, but the pull request was not opened: ${describe(pr.status, "opening the pull request")}`;
      }
    }
    return Response.json(result);
  } catch (e) {
    const name = (e as Error).name;
    return fail(name === "TimeoutError" || name === "AbortError" ? "GitHub did not respond in time." : "Could not reach GitHub.", 504);
  }
}
