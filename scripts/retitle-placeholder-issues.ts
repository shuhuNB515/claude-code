#!/usr/bin/env bun

// Give placeholder-only issue titles a descriptive suffix.
//
// GitHub issue forms only allow a *default* title prefix (`title: "[GitHub
// integration] "`). When the reporter leaves the editable suffix empty — the
// common case for issues opened by the "Report an issue" link on claude.ai —
// the issue is created with a title that is just the prefix. As of writing
// there are >1,600 such issues in anthropics/claude-code. They are
// indistinguishable in issue lists, search, and the dedupe bot.
//
// This script extracts a short summary from the form body and PATCHes the
// title. It is deliberately conservative: it only touches titles that are a
// known prefix (with optional trailing whitespace), and only when the body
// contains one of the expected labelled fields.

declare global {
  var process: {
    env: Record<string, string | undefined>;
  };
}

export const PLACEHOLDER_PREFIXES = [
  "[GitHub integration]",
  "[BUG]",
  "[FEATURE]",
  "[MODEL]",
] as const;

export const SUMMARY_FIELDS = [
  "What were you trying to do?",
  "What's Wrong?",
  "What happened instead?",
] as const;

export const MAX_SUMMARY_LENGTH = 80;

/**
 * Return true when the title is only a known template prefix and therefore
 * carries no information about the issue.
 */
export function isPlaceholderTitle(title: string): boolean {
  const trimmed = title.trim();
  return PLACEHOLDER_PREFIXES.some((prefix) => trimmed === prefix);
}

/**
 * Pull the first useful line out of a GitHub issue-form body.
 *
 * Issue forms render each field as "### <label>\n\n<value>". We look for the
 * first matching labelled field and take its first non-empty line, dropping
 * markdown noise so the resulting title reads cleanly.
 */
export function extractSummary(body: string): string | null {
  for (const field of SUMMARY_FIELDS) {
    const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Match the markdown heading emitted by issue forms, then capture up to
    // the next heading (or end of body). Split by lines instead of relying on
    // a lookahead for end-of-string, which JavaScript regex does not support.
    const heading = new RegExp(`^#{1,6}\\s*${escaped}\\s*$`, "im");
    const headingMatch = heading.exec(body);
    if (!headingMatch || headingMatch.index === undefined) continue;

    const afterHeading = body.slice(headingMatch.index + headingMatch[0].length);
    const nextHeading = afterHeading.search(/^#{1,6}\s/m);
    const section = nextHeading === -1
      ? afterHeading
      : afterHeading.slice(0, nextHeading);

    for (const rawLine of section.split(/\r?\n/)) {
      const line = rawLine
        .replace(/^\s*[-*+]\s+/, "")
        .replace(/^>\s?/, "")
        .replace(/[`*_~]/g, "")
        .trim();
      if (!line || line.startsWith("<!--")) continue;
      return truncate(line);
    }
  }
  return null;
}

function truncate(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= MAX_SUMMARY_LENGTH) return oneLine;
  return `${oneLine.slice(0, MAX_SUMMARY_LENGTH - 1).trimEnd()}…`;
}

/** Build the new title. Returns null when there is nothing safe to add. */
export function buildTitle(title: string, body: string): string | null {
  if (!isPlaceholderTitle(title)) return null;
  const summary = extractSummary(body);
  if (!summary) return null;
  return `${title.trim()} ${summary}`;
}

// -- GitHub API plumbing ---------------------------------------------------

async function githubRequest<T>(
  endpoint: string,
  token: string,
  method: string = "GET",
  body?: unknown
): Promise<T> {
  const response = await fetch(`https://api.github.com${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "retitle-placeholder-issues",
      ...(body && { "Content-Type": "application/json" }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });

  if (!response.ok) {
    throw new Error(`GitHub API ${response.status}: ${await response.text()}`);
  }
  return response.json();
}

export async function retitleIssue(
  repo: string,
  issueNumber: number,
  token: string,
  dryRun: boolean
): Promise<boolean> {
  const endpoint = `/repos/${repo}/issues/${issueNumber}`;
  const issue = await githubRequest<{ title: string; body: string | null }>(
    endpoint,
    token
  );
  const newTitle = buildTitle(issue.title, issue.body ?? "");

  if (!newTitle) {
    console.log(`#${issueNumber}: no placeholder title or no summary, skipping`);
    return false;
  }

  if (dryRun) {
    console.log(`#${issueNumber}: would retitle to "${newTitle}"`);
    return true;
  }

  await githubRequest(endpoint, token, "PATCH", { title: newTitle });
  console.log(`#${issueNumber}: retitled to "${newTitle}"`);
  return true;
}

export async function main(): Promise<void> {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token) throw new Error("GITHUB_TOKEN required");
  if (!repo) throw new Error("GITHUB_REPOSITORY required");

  const dryRun = process.env.DRY_RUN !== "false";
  const issueNumber = process.env.ISSUE_NUMBER;
  if (!issueNumber || !/^\d+$/.test(issueNumber)) {
    throw new Error("ISSUE_NUMBER must be a positive integer");
  }

  await retitleIssue(repo, Number(issueNumber), token, dryRun);
}

if (import.meta.main) {
  main().catch(console.error);
}
