import { describe, expect, it } from "vitest";
import { globFiles, globToRegExp, grepFiles, sliceLines, compilePattern } from "./search";

const files = [
  { path: "src/a.ts", content: "export function parseArgs() {}\n// TODO: tidy\nconst x = 1;" },
  { path: "src/lib/b.ts", content: "import { parseArgs } from '../a';\nparseArgs();" },
  { path: "src/c.js", content: "nothing here" },
  { path: "README.md", content: "# parseArgs docs" },
];

describe("globToRegExp", () => {
  it("matches basenames anywhere when there is no slash", () => {
    expect(globToRegExp("*.ts").test("src/lib/b.ts")).toBe(true);
    expect(globToRegExp("*.ts").test("src/c.js")).toBe(false);
  });
  it("handles ** across directories, including zero", () => {
    const re = globToRegExp("src/**/*.ts");
    expect(re.test("src/a.ts")).toBe(true);
    expect(re.test("src/lib/b.ts")).toBe(true);
    expect(re.test("other/a.ts")).toBe(false);
  });
  it("supports braces, ? and classes", () => {
    expect(globToRegExp("*.{js,ts}").test("src/c.js")).toBe(true);
    expect(globToRegExp("?.md").test("a.md")).toBe(true);
    expect(globToRegExp("[ab].ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("[!ab].ts").test("src/a.ts")).toBe(false);
  });
  it("escapes regex metacharacters in literal parts", () => {
    expect(globToRegExp("a.b").test("axb")).toBe(false);
  });
});

describe("globFiles", () => {
  it("sorts, scopes to a directory and caps", () => {
    const r = globFiles(files.map((f) => f.path), "*.ts", "src/lib");
    expect(r.matches).toEqual(["src/lib/b.ts"]);
    const many = Array.from({ length: 250 }, (_, i) => `f${i}.ts`);
    const capped = globFiles(many, "*.ts");
    expect(capped.matches).toHaveLength(200);
    expect(capped.truncated).toBe(true);
    expect(capped.total).toBe(250);
  });
});

describe("grepFiles", () => {
  it("defaults to files_with_matches", () => {
    const r = grepFiles(files, { pattern: "parseArgs" });
    expect(r.text.split("\n")).toEqual(["README.md", "src/a.ts", "src/lib/b.ts"]);
    expect(r.fileCount).toBe(3);
  });
  it("content mode prints path:line:text with context", () => {
    const r = grepFiles(files, { pattern: "TODO", outputMode: "content", context: 1 });
    expect(r.text).toBe(
      "src/a.ts-1-export function parseArgs() {}\nsrc/a.ts:2:// TODO: tidy\nsrc/a.ts-3-const x = 1;",
    );
  });
  it("count mode, glob filter and case-insensitivity", () => {
    const r = grepFiles(files, { pattern: "PARSEARGS", caseInsensitive: true, glob: "*.ts", outputMode: "count" });
    expect(r.text).toBe("src/a.ts:1\nsrc/lib/b.ts:2");
  });
  it("reports no matches and truncation", () => {
    expect(grepFiles(files, { pattern: "zzz" }).text).toBe("No matches found.");
    const big = [{ path: "x.txt", content: Array.from({ length: 50 }, () => "hit").join("\n") }];
    const r = grepFiles(big, { pattern: "hit", outputMode: "content", headLimit: 5 });
    expect(r.truncated).toBe(true);
    expect(r.text.split("\n")[5]).toMatch(/showing first 5; 50 matching lines/);
  });
  it("rejects an invalid regex with a readable error", () => {
    expect(() => compilePattern("(")).toThrow(/Invalid regular expression/);
  });
});

describe("sliceLines", () => {
  const content = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n");
  it("returns a window and says whether more remains", () => {
    const w = sliceLines(content, 3, 2);
    expect(w).toMatchObject({ text: "line 3\nline 4", from: 3, to: 4, total: 10, more: true });
  });
  it("stops at the char budget so later lines stay reachable by offset", () => {
    const w = sliceLines(content, 1, 100, 20);
    expect(w.more).toBe(true);
    const next = sliceLines(content, w.to + 1, 100);
    expect(next.text.startsWith(`line ${w.to + 1}`)).toBe(true);
    expect(next.more).toBe(false);
  });
  it("clamps an out-of-range offset", () => {
    expect(sliceLines(content, 999, 5).from).toBe(10);
  });
});
