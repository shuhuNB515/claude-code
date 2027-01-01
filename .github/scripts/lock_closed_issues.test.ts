import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const WORKFLOW = ".github/workflows/lock-closed-issues.yml";
const yaml = readFileSync(WORKFLOW, "utf8");

function extractScript(): string {
  const match = yaml.match(/^\s*script:\s*\|\n((?:[ \t]+.*\n|\n)+)/m);
  if (!match) throw new Error("no script: | block found");
  const indent = match[1].match(/^[ \t]+/)![0].length;
  return match[1]
    .split("\n")
    .map((line) => line.slice(indent))
    .join("\n");
}

async function runWith(issues: any[], opts: { commentError?: any } = {}) {
  const calls: string[] = [];
  const stubGithub = {
    rest: {
      search: {
        issuesAndPullRequests: async () => ({ data: { total_count: issues.length, items: issues } }),
      },
      issues: {
        createComment: async ({ issue_number }: any) => {
          calls.push(`comment:${issue_number}`);
          if (opts.commentError) throw opts.commentError;
          return { data: {} };
        },
        lock: async ({ issue_number }: any) => {
          calls.push(`lock:${issue_number}`);
          return { data: {} };
        },
      },
    },
  };
  const context = { repo: { owner: "anthropics", repo: "claude-code" } };
  const fn = new Function(
    "github",
    "context",
    "console",
    `return (async () => {\n${extractScript()}\n})();`
  );
  const logs: string[] = [];
  await fn(stubGithub, context, { log: (...a: any[]) => logs.push(a.join(" ")), error: (...a: any[]) => logs.push(a.join(" ")) });
  return { calls, logs };
}

describe("lock-closed-issues.yml", () => {
  test("job has a timeout-minutes bound", () => {
    expect(yaml).toContain("timeout-minutes: 10");
  });

  test("comments then locks an unlocked issue", async () => {
    const { calls } = await runWith([{ number: 1, title: "A", locked: false }]);
    expect(calls).toEqual(["comment:1", "lock:1"]);
  });

  test("skips an issue that was locked after the search", async () => {
    const { calls } = await runWith([
      { number: 1, title: "A", locked: true },
      { number: 2, title: "B", locked: false },
    ]);
    expect(calls).toEqual(["comment:2", "lock:2"]);
  });

  test("a concurrent-lock 403 does not attempt to lock", async () => {
    const { calls, logs } = await runWith([{ number: 1, title: "A", locked: false }], {
      commentError: Object.assign(new Error("Resource not accessible"), { status: 403 }),
    });
    expect(calls).toEqual(["comment:1"]);
    expect(logs.join("\n")).toContain("locked by another actor concurrently");
  });
});
