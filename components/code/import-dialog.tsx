"use client";

import * as React from "react";
import { FolderUp, Github, Loader2 } from "lucide-react";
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
import { importGithubRepo, readUploadedFolder, type ImportedFiles } from "@/lib/code/import";

/**
 * Bring an existing project into the workspace — the step Claude Code gets for
 * free by running inside your repo. Two sources: a GitHub repository (public,
 * or private with the token already saved for the chat `github` tool) and a
 * folder on this computer. Either way a checkpoint is taken first, so the
 * import can be undone from the checkpoint list.
 */
export function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const githubKey = useKeysStore((s) => s.githubKey);
  const importFiles = useCodeStore((s) => s.importFiles);
  const running = useCodeStore((s) => s.running);
  const [repo, setRepo] = React.useState("");
  const [ref, setRef] = React.useState("");
  const [replace, setReplace] = React.useState(true);
  const [busy, setBusy] = React.useState<null | "github" | "folder">(null);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);
  const folderRef = React.useRef<HTMLInputElement | null>(null);

  // webkitdirectory is not in React's input props, so it is set on the element.
  // A callback ref rather than an effect: the dialog content mounts in a portal
  // after the effect would run, so the effect saw a null ref.
  const setFolderInput = React.useCallback((el: HTMLInputElement | null) => {
    folderRef.current = el;
    el?.setAttribute("webkitdirectory", "");
  }, []);

  const apply = async (imported: ImportedFiles) => {
    if (imported.files.length === 0) throw new Error("No readable text files were found.");
    const res = await importFiles(imported.files, imported.summary, replace ? "replace" : "merge", imported.origin);
    setDone(`${imported.summary}${res.failed ? ` ${res.failed} could not be written.` : ""}`);
  };

  const fromGithub = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setDone(null);
    setBusy("github");
    try {
      await apply(await importGithubRepo(repo.trim(), ref.trim() || undefined, githubKey || undefined));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const fromFolder = async (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setError(null);
    setDone(null);
    setBusy("folder");
    try {
      await apply(await readUploadedFolder(list));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
      if (folderRef.current) folderRef.current.value = "";
    }
  };

  const disabled = busy !== null || running;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Open a project</DialogTitle>
          <DialogDescription>
            Bring an existing repository or folder into the workspace. Text files up to 200 KB each
            (400 files, 8 MB total) are imported; node_modules, build output and lockfiles are skipped.
            A checkpoint is saved first, so you can restore the previous workspace.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={fromGithub} className="space-y-2">
          <label className="text-xs font-medium" htmlFor="import-repo">
            GitHub repository
          </label>
          <div className="flex gap-2">
            <Input
              id="import-repo"
              placeholder="owner/repo or https://github.com/owner/repo"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              disabled={disabled}
              className="flex-1"
            />
            <Input
              aria-label="Branch, tag or commit (optional)"
              placeholder="branch"
              value={ref}
              onChange={(e) => setRef(e.target.value)}
              disabled={disabled}
              className="w-28"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs text-muted-foreground">
              {githubKey ? "Uses your saved GitHub token, so private repos work." : "Public repos only. Add a GitHub token in Chat's GitHub settings for private ones."}
            </span>
            <Button type="submit" size="sm" disabled={disabled || !repo.trim()}>
              {busy === "github" ? <Loader2 className="size-4 animate-spin" /> : <Github className="size-4" />}
              Import
            </Button>
          </div>
        </form>

        <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
          <span className="text-xs font-medium">Folder on this computer</span>
          <input
            ref={setFolderInput}
            type="file"
            multiple
            className="hidden"
            aria-hidden
            tabIndex={-1}
            onChange={(e) => fromFolder(e.target.files)}
          />
          <Button size="sm" variant="secondary" disabled={disabled} onClick={() => folderRef.current?.click()}>
            {busy === "folder" ? <Loader2 className="size-4 animate-spin" /> : <FolderUp className="size-4" />}
            Choose folder
          </Button>
        </div>

        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} disabled={disabled} />
          Replace the current workspace files (otherwise merge, overwriting same paths)
        </label>

        {running && <p className="text-xs text-amber">Stop the running agent task before importing.</p>}
        {error && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
        {done && (
          <p role="status" className="text-xs text-muted-foreground">
            {done}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
