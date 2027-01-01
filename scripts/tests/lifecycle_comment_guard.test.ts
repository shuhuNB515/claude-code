import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../lifecycle-comment.ts", import.meta.url));

function runDry(env: Record<string, string>) {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) clean[k] = v;
  }
  delete clean.GITHUB_TOKEN;
  delete clean.GITHUB_REPOSITORY;
  delete clean.LABEL;
  delete clean.ISSUE_NUMBER;
  return Bun.spawnSync(["bun", SCRIPT, "--dry-run"], {
    env: { ...clean, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
}

describe("lifecycle-comment.ts input validation", () => {
  test("valid numeric issue and owner/repo succeed in dry-run", () => {
    const res = runDry({
      GITHUB_REPOSITORY: "anthropics/claude-code",
      LABEL: "needs-repro",
      ISSUE_NUMBER: "12345",
    });
    expect(res.exitCode).toBe(0);
    expect(new TextDecoder().decode(res.stdout)).toContain("Would comment on #12345");
  });

  for (const bad of ["../123", "123/../456", "abc", "1; rm -rf /"]) {
    test(`rejects non-numeric ISSUE_NUMBER '${bad}'`, () => {
      const res = runDry({
        GITHUB_REPOSITORY: "anthropics/claude-code",
        LABEL: "needs-repro",
        ISSUE_NUMBER: bad,
      });
      expect(res.exitCode).not.toBe(0);
      expect(new TextDecoder().decode(res.stderr)).toContain("ISSUE_NUMBER must be numeric");
    });
  }

  test("rejects missing ISSUE_NUMBER", () => {
    const res = runDry({
      GITHUB_REPOSITORY: "anthropics/claude-code",
      LABEL: "needs-repro",
      ISSUE_NUMBER: "",
    });
    expect(res.exitCode).not.toBe(0);
    expect(new TextDecoder().decode(res.stderr)).toContain("ISSUE_NUMBER required");
  });

  for (const bad of ["anthropics", "a/b/c", "owner/repo extra", "owner /repo"]) {
    test(`rejects malformed GITHUB_REPOSITORY '${bad}'`, () => {
      const res = runDry({
        GITHUB_REPOSITORY: bad,
        LABEL: "needs-repro",
        ISSUE_NUMBER: "1",
      });
      expect(res.exitCode).not.toBe(0);
      expect(new TextDecoder().decode(res.stderr)).toContain("GITHUB_REPOSITORY must be owner/repo");
    });
  }
});
