// Workspace search for the Atlas Code agent — the browser-side analogue of
// Claude Code's Grep and Glob tools. Pure functions over (path, content)
// pairs so they run identically on the WebContainer and in-memory backends,
// and so every output cap is unit-tested rather than trusted.
//
// Why this exists: without it the agent's only way to find a symbol was
// list_files + read_file on every candidate, which burns the context window
// on files that turn out to be irrelevant.

export type GrepOutputMode = "files_with_matches" | "content" | "count";

export interface GrepOptions {
  pattern: string;
  /** Glob over workspace-relative paths, e.g. "src/**\/*.ts" or "*.{js,jsx}". */
  glob?: string;
  /** Restrict to paths under this directory. */
  path?: string;
  outputMode?: GrepOutputMode;
  caseInsensitive?: boolean;
  /** Lines of context before and after each match (content mode only). */
  context?: number;
  /** Max entries returned (files, lines or counts). */
  headLimit?: number;
}

export interface SearchFile {
  path: string;
  content: string;
}

export const GREP_DEFAULT_LIMIT = 100;
export const GREP_MAX_LIMIT = 500;
export const GLOB_LIMIT = 200;
const MAX_LINE_CHARS = 300;
const MAX_CONTEXT = 10;

/**
 * Convert a glob to an anchored RegExp over "/"-separated paths.
 * Supports `**`, `*`, `?`, `{a,b}` and `[...]`. A pattern with no "/" matches
 * the basename anywhere (so "*.ts" finds "lib/a.ts"), as ripgrep's --glob does.
 */
export function globToRegExp(glob: string): RegExp {
  const g = glob.trim().replace(/^\.\//, "");
  const basenameOnly = !g.includes("/");
  let re = "";
  let i = 0;
  let inBrace = 0;
  while (i < g.length) {
    const c = g[i];
    if (c === "*") {
      if (g[i + 1] === "*") {
        // "**/" matches zero or more directories; a bare "**" matches anything.
        if (g[i + 2] === "/") {
          re += "(?:.*/)?";
          i += 3;
        } else {
          re += ".*";
          i += 2;
        }
      } else {
        re += "[^/]*";
        i += 1;
      }
    } else if (c === "?") {
      re += "[^/]";
      i += 1;
    } else if (c === "{") {
      inBrace += 1;
      re += "(?:";
      i += 1;
    } else if (c === "}" && inBrace > 0) {
      inBrace -= 1;
      re += ")";
      i += 1;
    } else if (c === "," && inBrace > 0) {
      re += "|";
      i += 1;
    } else if (c === "[") {
      const end = g.indexOf("]", i + 1);
      if (end === -1) {
        re += "\\[";
        i += 1;
      } else {
        const body = g.slice(i + 1, end).replace(/\\/g, "\\\\");
        re += `[${body.startsWith("!") ? "^" + body.slice(1) : body}]`;
        i = end + 1;
      }
    } else {
      re += c.replace(/[.+^$()|\\/]/g, "\\$&");
      i += 1;
    }
  }
  return new RegExp(basenameOnly ? `(?:^|/)${re}$` : `^${re}$`);
}

function underPath(file: string, dir?: string): boolean {
  const d = (dir ?? "").trim().replace(/^\.?\/+/, "").replace(/\/+$/, "");
  if (!d || d === ".") return true;
  return file === d || file.startsWith(`${d}/`);
}

/** Paths matching a glob, sorted by path, capped at GLOB_LIMIT. */
export function globFiles(
  paths: string[],
  pattern: string,
  dir?: string,
): { matches: string[]; truncated: boolean; total: number } {
  const re = globToRegExp(pattern);
  const all = paths.filter((p) => underPath(p, dir) && re.test(p)).sort();
  return { matches: all.slice(0, GLOB_LIMIT), truncated: all.length > GLOB_LIMIT, total: all.length };
}

/** Build the search RegExp, rejecting invalid patterns with a usable message. */
export function compilePattern(pattern: string, caseInsensitive?: boolean): RegExp {
  if (!pattern) throw new Error("pattern is required");
  try {
    return new RegExp(pattern, caseInsensitive ? "i" : "");
  } catch (e) {
    throw new Error(`Invalid regular expression: ${(e as Error).message}`);
  }
}

function clip(line: string): string {
  return line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line;
}

export interface GrepResult {
  text: string;
  /** Files with at least one match. */
  fileCount: number;
  /** Matching lines across all files. */
  matchCount: number;
  truncated: boolean;
}

/** ripgrep-like search over files. Never throws for a valid pattern. */
export function grepFiles(files: SearchFile[], opts: GrepOptions): GrepResult {
  const re = compilePattern(opts.pattern, opts.caseInsensitive);
  const mode = opts.outputMode ?? "files_with_matches";
  const limit = Math.min(Math.max(1, opts.headLimit ?? GREP_DEFAULT_LIMIT), GREP_MAX_LIMIT);
  const ctx = Math.min(Math.max(0, opts.context ?? 0), MAX_CONTEXT);
  const globRe = opts.glob ? globToRegExp(opts.glob) : null;

  const candidates = files
    .filter((f) => underPath(f.path, opts.path) && (!globRe || globRe.test(f.path)))
    .sort((a, b) => a.path.localeCompare(b.path));

  const out: string[] = [];
  let fileCount = 0;
  let matchCount = 0;
  let truncated = false;

  for (const f of candidates) {
    const lines = f.content.split(/\r?\n/);
    const hits: number[] = [];
    for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) hits.push(i);
    if (hits.length === 0) continue;
    fileCount += 1;
    matchCount += hits.length;
    if (truncated) continue;

    if (mode === "files_with_matches") {
      if (out.length >= limit) truncated = true;
      else out.push(f.path);
    } else if (mode === "count") {
      if (out.length >= limit) truncated = true;
      else out.push(`${f.path}:${hits.length}`);
    } else {
      // content: path:line:text, with optional context lines (path-line-text).
      const shown = new Set<number>();
      let lastPrinted = -2;
      for (const h of hits) {
        for (let j = Math.max(0, h - ctx); j <= Math.min(lines.length - 1, h + ctx); j++) {
          if (shown.has(j)) continue;
          if (out.length >= limit) {
            truncated = true;
            break;
          }
          if (ctx > 0 && lastPrinted >= 0 && j > lastPrinted + 1) out.push("--");
          shown.add(j);
          const sep = j === h || re.test(lines[j]) ? ":" : "-";
          out.push(`${f.path}${sep}${j + 1}${sep}${clip(lines[j])}`);
          lastPrinted = j;
        }
        if (truncated) break;
      }
    }
  }

  let text = out.length ? out.join("\n") : "No matches found.";
  if (truncated)
    text += `\n… (showing first ${limit}; ${matchCount} matching lines in ${fileCount} files — narrow with path/glob or raise head_limit)`;
  return { text, fileCount, matchCount, truncated };
}

export const READ_DEFAULT_LINES = 2000;

/**
 * A line window of a file, for reads past what fits in one tool result.
 * Returns the raw lines (no number prefixes, so edit_file's old_string can be
 * copied straight from them) behind a one-line header naming the range.
 */
export function sliceLines(
  content: string,
  offset?: number,
  limit?: number,
  maxChars = 24_000,
): { text: string; from: number; to: number; total: number; more: boolean } {
  const lines = content.split("\n");
  const total = lines.length;
  const from = Math.min(Math.max(1, Math.floor(offset ?? 1)), Math.max(1, total));
  const want = Math.max(1, Math.floor(limit ?? READ_DEFAULT_LINES));
  const picked: string[] = [];
  let chars = 0;
  let to = from - 1;
  for (let i = from - 1; i < total && picked.length < want; i++) {
    const add = lines[i].length + 1;
    if (picked.length > 0 && chars + add > maxChars) break;
    picked.push(lines[i].length > maxChars ? `${lines[i].slice(0, maxChars)}…` : lines[i]);
    chars += add;
    to = i + 1;
  }
  return { text: picked.join("\n"), from, to, total, more: to < total };
}
