import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../sweep.ts", import.meta.url), "utf8");

function extractGithubRequest(): string {
  const start = source.indexOf("async function githubRequest<T>");
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("\n// --", start);
  expect(end).toBeGreaterThan(start);
  return new Bun.Transpiler({ loader: "ts" }).transformSync(source.slice(start, end));
}

function makeRequest(response: { ok: boolean; status: number; text: () => Promise<string>; json: () => Promise<unknown> }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchStub = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return response;
  };
  const factory = new Function(
    "fetch",
    "process",
    `${extractGithubRequest()}\nreturn githubRequest;`
  );
  return {
    githubRequest: factory(fetchStub, { env: { GITHUB_TOKEN: "test-token" } }) as (
      endpoint: string,
      method?: string,
      body?: unknown
    ) => Promise<unknown>,
    calls,
  };
}

describe("sweep.ts githubRequest 404 handling", () => {
  test("GET 404 returns empty object (vanished issue is benign)", async () => {
    const { githubRequest } = makeRequest({
      ok: false,
      status: 404,
      text: async () => "Not Found",
      json: async () => ({}),
    });
    expect(await githubRequest("/repos/o/r/issues/1/events")).toEqual({});
  });

  test("DELETE 404 returns empty object (already-removed label is benign)", async () => {
    const { githubRequest } = makeRequest({
      ok: false,
      status: 404,
      text: async () => "Not Found",
      json: async () => ({}),
    });
    expect(await githubRequest("/repos/o/r/issues/1/labels/stale", "DELETE")).toEqual({});
  });

  for (const method of ["POST", "PATCH"]) {
    test(`${method} 404 throws instead of silently reporting success`, async () => {
      const { githubRequest } = makeRequest({
        ok: false,
        status: 404,
        text: async () => "Not Found",
        json: async () => ({}),
      });
      await expect(githubRequest("/repos/o/r/issues/1/comments", method, { body: "x" })).rejects.toThrow(
        "GitHub API 404"
      );
    });
  }

  test("500 throws on any method", async () => {
    const { githubRequest } = makeRequest({
      ok: false,
      status: 500,
      text: async () => "Server Error",
      json: async () => ({}),
    });
    await expect(githubRequest("/repos/o/r/issues", "GET")).rejects.toThrow("GitHub API 500");
  });
});
