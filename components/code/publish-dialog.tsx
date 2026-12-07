"use client";

import * as React from "react";
import { ExternalLink, GitBranch, Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useKeysStore } from "@/lib/store/keys-store";
import { useCodeStore } from "@/lib/store/code-store";
import {
  branchNameProblem,
  suggestBranchName,
  type FileChange,
  type PushRequest,
  type PushResult,
} from "@/lib/github/push";

const KIND_STYLE: Record<FileChange["kind"], string> = {
  added: "text-success",
  modified: "text-amber",
  deleted: "text-danger",
};

/**
 * Publish the workspace's changes to the GitHub repository it was imported
 * from: a new branch (or the branch this workspace published to before), one
 * commit, and optionally a pull request.
 *
 * This dialog is the approval. Every file that will be written is listed with
 * a checkbox, the repository and branch are spelled out, and nothing is sent
 * until the Publish button is pressed. It never writes to the imported branch.
 */
export function PublishDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const origin = useCodeStore((s) => s.origin);
  const running = useCodeStore((s) => s.running);
  const originChanges = useCodeStore((s) => s.originChanges);
  const markPublished = useCodeStore((s) => s.markPublished);
  const githubKey = useKeysStore((s) => s.githubKey);

  const [changes, setChanges] = React.useState<FileChange[] | null>(null);
  const [excluded, setExcluded] = React.useState<Set<string>>(new Set());
  const [message, setMessage] = React.useState("");
  const [branch, setBranch] = React.useState("");
  const [branchTouched, setBranchTouched] = React.useState(false);
  const [openPr, setOpenPr] = React.useState(true);
  const [prBody, setPrBody] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<PushResult | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setError(null);
    setResult(null);
    setExcluded(new Set());
    setChanges(null);
    originChanges().then(setChanges);
    if (origin?.headBranch) {
      setBranch(origin.headBranch);
      setBranchTouched(true);
    } else {
      setBranchTouched(false);
    }
  }, [open, originChanges, origin?.headBranch]);

  React.useEffect(() => {
    if (!branchTouched) setBranch(suggestBranchName(message));
  }, [message, branchTouched]);

  if (!origin) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Publish to GitHub</DialogTitle>
            <DialogDescription>
              Publishing works for a workspace opened from a GitHub repository. Use Open, then GitHub
              repository, and the changes you make can be pushed back as a branch and pull request.
            </DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    );
  }

  const selected = (changes ?? []).filter((c) => !excluded.has(c.path));
  const continuing = !!origin.headBranch && branch === origin.headBranch;
  const branchProblem = branchNameProblem(branch) ?? (branch === origin.ref ? `Choose a new branch, not ${origin.ref}.` : null);
  const canPublish = !busy && !running && !!githubKey && selected.length > 0 && !!message.trim() && !branchProblem;

  const publish = async () => {
    setBusy(true);
    setError(null);
    const req: PushRequest = {
      owner: origin.owner,
      repo: origin.repo,
      baseSha: origin.sha,
      baseRef: origin.ref,
      branch,
      continueBranch: continuing,
      message: message.trim(),
      changes: selected,
      pullRequest: openPr && !continuing ? { title: message.trim().split("\n")[0], body: prBody } : undefined,
    };
    try {
      const res = await fetch("/api/v1/github/push", {
        method: "POST",
        headers: { "content-type": "application/json", "x-github-token": githubKey },
        body: JSON.stringify(req),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Publish failed (HTTP ${res.status}).`);
      const out = data as PushResult;
      await markPublished(out.branch, out.commitSha);
      setResult(out);
      setChanges([]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GitBranch className="size-4" /> Publish to {origin.owner}/{origin.repo}
          </DialogTitle>
          <DialogDescription>
            Commits the checked files to {continuing ? "the existing branch" : "a new branch"} from{" "}
            <span className="font-mono">{origin.sha.slice(0, 7)}</span>
            {openPr && !continuing ? `, then opens a pull request into ${origin.ref}` : ""}. Nothing is
            sent until you press Publish.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <div role="status" className="space-y-2 text-sm">
            <p>
              Pushed <span className="font-mono">{result.commitSha.slice(0, 7)}</span> to{" "}
              <span className="font-mono">{result.branch}</span>.{" "}
              <a className="inline-flex items-center gap-1 underline" href={result.commitUrl} target="_blank" rel="noreferrer">
                View commit <ExternalLink className="size-3" />
              </a>
            </p>
            {result.pullRequestUrl && (
              <p>
                <a className="inline-flex items-center gap-1 underline" href={result.pullRequestUrl} target="_blank" rel="noreferrer">
                  Pull request #{result.pullRequestNumber} <ExternalLink className="size-3" />
                </a>
              </p>
            )}
            {result.pullRequestError && <p className="text-amber">{result.pullRequestError}</p>}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="max-h-48 overflow-y-auto rounded-md border border-border p-2 font-mono text-2xs">
              {changes === null ? (
                <span className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="size-3 animate-spin" /> Comparing with {origin.sha.slice(0, 7)}…
                </span>
              ) : changes.length === 0 ? (
                <span className="text-muted-foreground">No changes since the last import or publish.</span>
              ) : (
                changes.map((c) => (
                  <label key={c.path} className="flex items-center gap-2 py-0.5">
                    <input
                      type="checkbox"
                      checked={!excluded.has(c.path)}
                      onChange={(e) =>
                        setExcluded((s) => {
                          const n = new Set(s);
                          if (e.target.checked) n.delete(c.path);
                          else n.add(c.path);
                          return n;
                        })
                      }
                    />
                    <span className={`w-14 shrink-0 ${KIND_STYLE[c.kind]}`}>{c.kind}</span>
                    <span className="truncate">{c.path}</span>
                  </label>
                ))
              )}
            </div>

            <div className="space-y-1">
              <label htmlFor="publish-message" className="text-xs font-medium">
                Commit message
              </label>
              <Input id="publish-message" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Fix login redirect loop" />
            </div>
            <div className="space-y-1">
              <label htmlFor="publish-branch" className="text-xs font-medium">
                Branch
              </label>
              <Input
                id="publish-branch"
                className="font-mono"
                value={branch}
                onChange={(e) => {
                  setBranch(e.target.value);
                  setBranchTouched(true);
                }}
              />
              {branchProblem && message.trim() && <p className="text-2xs text-danger">{branchProblem}</p>}
              {continuing && <p className="text-2xs text-muted-foreground">Adds a commit to the branch you published before.</p>}
            </div>
            {!continuing && (
              <div className="space-y-1">
                <label className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={openPr} onChange={(e) => setOpenPr(e.target.checked)} />
                  Open a pull request into <span className="font-mono">{origin.ref}</span>
                </label>
                {openPr && (
                  <textarea
                    aria-label="Pull request description"
                    className="h-20 w-full rounded-md border border-border bg-transparent p-2 text-xs"
                    placeholder="What changed and why (optional)"
                    value={prBody}
                    onChange={(e) => setPrBody(e.target.value)}
                  />
                )}
              </div>
            )}

            {!githubKey && (
              <p className="text-xs text-amber">
                Add a GitHub token with write access in Chat&apos;s GitHub settings to publish.
              </p>
            )}
            {running && <p className="text-xs text-amber">Stop the running agent task before publishing.</p>}
            {error && (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            )}
            <div className="flex justify-end">
              <Button onClick={publish} disabled={!canPublish}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : <GitBranch className="size-4" />}
                Publish {selected.length} file{selected.length === 1 ? "" : "s"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
