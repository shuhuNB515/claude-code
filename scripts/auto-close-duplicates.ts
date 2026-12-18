#!/usr/bin/env bun

declare global {
  var process: {
    env: Record<string, string | undefined>;
  };
}

interface GitHubIssue {
  number: number;
  title: string;
  user: { id: number };
  created_at: string;
}

interface GitHubComment {
  id: number;
  body: string;
  created_at: string;
  user: { type: string; id: number };
}

interface GitHubReaction {
  user: { id: number };
  content: string;
}

async function githubRequest<T>(endpoint: string, token: string, method: string = 'GET', body?: any): Promise<T> {
  const response = await fetch(`https://api.github.com${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github.v3+json",
      "User-Agent": "auto-close-duplicates-script",
      ...(body && { "Content-Type": "application/json" }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });

  if (!response.ok) {
    throw new Error(
      `GitHub API request failed: ${response.status} ${response.statusText}`
    );
  }

  return response.json();
}

function extractDuplicateIssueNumber(commentBody: string): number | null {
  // Try to match #123 format first
  let match = commentBody.match(/#(\d+)/);
  if (match) {
    return parseInt(match[1], 10);
  }
  
  // Try to match GitHub issue URL format: https://github.com/owner/repo/issues/123
  match = commentBody.match(/github\.com\/[^\/]+\/[^\/]+\/issues\/(\d+)/);
  if (match) {
    return parseInt(match[1], 10);
  }
  
  return null;
}


async function closeIssueAsDuplicate(
  owner: string,
  repo: string,
  issueNumber: number,
  duplicateOfNumber: number,
  token: string
): Promise<void> {
  await githubRequest(
    `/repos/${owner}/${repo}/issues/${issueNumber}`,
    token,
    'PATCH',
    {
      state: 'closed',
      state_reason: 'duplicate',
      labels: ['duplicate']
    }
  );

  await githubRequest(
    `/repos/${owner}/${repo}/issues/${issueNumber}/comments`,
    token,
    'POST',
    {
      body: `This issue has been automatically closed as a duplicate of #${duplicateOfNumber}.

If this is incorrect, please re-open this issue or create a new one.

🤖 Generated with [Claude Code](https://claude.ai/code)`
    }
  );

}

const SEARCH_WINDOW_DAYS = 90;
const SEARCH_RESULT_CAP = 1000; // GitHub search returns at most 1000 results for one query.
const SEARCH_MIN_INTERVAL_MS = 2100; // The search API allows 30 requests per minute.

let lastSearchAt = 0;

async function searchRequest<T>(endpoint: string, token: string): Promise<T> {
  const wait = lastSearchAt + SEARCH_MIN_INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastSearchAt = Date.now();
  return githubRequest<T>(endpoint, token);
}

function dayString(day: number): string {
  return new Date(day * 86400000).toISOString().slice(0, 10);
}

export function searchWindows(firstDay: number, lastDay: number, size: number): [number, number][] {
  const windows: [number, number][] = [];
  for (let start = firstDay; start <= lastDay; start += size) {
    windows.push([start, Math.min(start + size - 1, lastDay)]);
  }
  return windows;
}

async function searchIssuesInWindow(
  owner: string,
  repo: string,
  fromDay: number,
  toDay: number,
  token: string,
  found: Map<number, GitHubIssue>
): Promise<void> {
  const query =
    `repo:${owner}/${repo} is:issue is:open in:comments "possible duplicate" ` +
    `created:${dayString(fromDay)}..${dayString(toDay)}`;
  const first = await searchRequest<{ total_count: number; items: GitHubIssue[] }>(
    `/search/issues?q=${encodeURIComponent(query)}&per_page=100&page=1`,
    token
  );
  if (first.total_count > SEARCH_RESULT_CAP) {
    // A single day is the smallest window; if even it is over the cap, keep what page 1 holds.
    if (fromDay >= toDay) {
      console.warn(
        `[WARN] More than ${SEARCH_RESULT_CAP} candidates were created on ${dayString(fromDay)}; results are incomplete`
      );
    } else {
      const mid = Math.floor((fromDay + toDay) / 2);
      await searchIssuesInWindow(owner, repo, fromDay, mid, token, found);
      await searchIssuesInWindow(owner, repo, mid + 1, toDay, token, found);
      return;
    }
  }
  for (const issue of first.items) found.set(issue.number, issue);
  const pages = Math.min(10, Math.ceil(first.total_count / 100));
  for (let page = 2; page <= pages; page++) {
    const next = await searchRequest<{ items: GitHubIssue[] }>(
      `/search/issues?q=${encodeURIComponent(query)}&per_page=100&page=${page}`,
      token
    );
    for (const issue of next.items) found.set(issue.number, issue);
    if (next.items.length < 100) break;
  }
}

async function findDuplicateCandidates(owner: string, repo: string, token: string): Promise<GitHubIssue[]> {
  // Listing open issues newest first, then stopping after 20 pages, only ever
  // reached the newest 2000 open issues and also walked pull requests. Search
  // finds every open issue whose comments hold a duplicate detection comment,
  // in 90-day windows so that no window exceeds search's 1000-result cap.
  const found = new Map<number, GitHubIssue>();
  const firstDay = Math.floor(Date.UTC(2024, 0, 1) / 86400000);
  const lastDay = Math.floor(Date.now() / 86400000);
  for (const [fromDay, toDay] of searchWindows(firstDay, lastDay, SEARCH_WINDOW_DAYS)) {
    await searchIssuesInWindow(owner, repo, fromDay, toDay, token, found);
  }
  return [...found.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

async function autoCloseDuplicates(): Promise<void> {
  console.log("[DEBUG] Starting auto-close duplicates script");

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error("GITHUB_TOKEN environment variable is required");
  }
  console.log("[DEBUG] GitHub token found");

  const owner = process.env.GITHUB_REPOSITORY_OWNER || "anthropics";
  const repo = process.env.GITHUB_REPOSITORY_NAME || "claude-code";
  console.log(`[DEBUG] Repository: ${owner}/${repo}`);

  const threeDaysAgo = new Date();
  threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);
  console.log(
    `[DEBUG] Checking for duplicate comments older than: ${threeDaysAgo.toISOString()}`
  );

  console.log("[DEBUG] Searching open issues that have a duplicate detection comment...");
  const issues = await findDuplicateCandidates(owner, repo, token);
  console.log(`[DEBUG] Found ${issues.length} open issues with a duplicate detection comment`);

  let processedCount = 0;
  let candidateCount = 0;

  for (const issue of issues) {
    processedCount++;
    console.log(
      `[DEBUG] Processing issue #${issue.number} (${processedCount}/${issues.length}): ${issue.title}`
    );

    console.log(`[DEBUG] Fetching comments for issue #${issue.number}...`);
    const comments: GitHubComment[] = await githubRequest(
      `/repos/${owner}/${repo}/issues/${issue.number}/comments`,
      token
    );
    console.log(
      `[DEBUG] Issue #${issue.number} has ${comments.length} comments`
    );

    const dupeComments = comments.filter(
      (comment) =>
        comment.body.includes("Found") &&
        comment.body.includes("possible duplicate") &&
        comment.user.type === "Bot"
    );
    console.log(
      `[DEBUG] Issue #${issue.number} has ${dupeComments.length} duplicate detection comments`
    );

    if (dupeComments.length === 0) {
      console.log(
        `[DEBUG] Issue #${issue.number} - no duplicate comments found, skipping`
      );
      continue;
    }

    const lastDupeComment = dupeComments[dupeComments.length - 1];
    const dupeCommentDate = new Date(lastDupeComment.created_at);
    console.log(
      `[DEBUG] Issue #${
        issue.number
      } - most recent duplicate comment from: ${dupeCommentDate.toISOString()}`
    );

    if (dupeCommentDate > threeDaysAgo) {
      console.log(
        `[DEBUG] Issue #${issue.number} - duplicate comment is too recent, skipping`
      );
      continue;
    }
    console.log(
      `[DEBUG] Issue #${
        issue.number
      } - duplicate comment is old enough (${Math.floor(
        (Date.now() - dupeCommentDate.getTime()) / (1000 * 60 * 60 * 24)
      )} days)`
    );

    const commentsAfterDupe = comments.filter(
      (comment) => new Date(comment.created_at) > dupeCommentDate
    );
    console.log(
      `[DEBUG] Issue #${issue.number} - ${commentsAfterDupe.length} comments after duplicate detection`
    );

    if (commentsAfterDupe.length > 0) {
      console.log(
        `[DEBUG] Issue #${issue.number} - has activity after duplicate comment, skipping`
      );
      continue;
    }

    console.log(
      `[DEBUG] Issue #${issue.number} - checking reactions on duplicate comment...`
    );
    const reactions: GitHubReaction[] = await githubRequest(
      `/repos/${owner}/${repo}/issues/comments/${lastDupeComment.id}/reactions`,
      token
    );
    console.log(
      `[DEBUG] Issue #${issue.number} - duplicate comment has ${reactions.length} reactions`
    );

    const authorThumbsDown = reactions.some(
      (reaction) =>
        reaction.user.id === issue.user.id && reaction.content === "-1"
    );
    console.log(
      `[DEBUG] Issue #${issue.number} - author thumbs down reaction: ${authorThumbsDown}`
    );

    if (authorThumbsDown) {
      console.log(
        `[DEBUG] Issue #${issue.number} - author disagreed with duplicate detection, skipping`
      );
      continue;
    }

    const duplicateIssueNumber = extractDuplicateIssueNumber(lastDupeComment.body);
    if (!duplicateIssueNumber) {
      console.log(
        `[DEBUG] Issue #${issue.number} - could not extract duplicate issue number from comment, skipping`
      );
      continue;
    }

    candidateCount++;
    const issueUrl = `https://github.com/${owner}/${repo}/issues/${issue.number}`;
    
    try {
      console.log(
        `[INFO] Auto-closing issue #${issue.number} as duplicate of #${duplicateIssueNumber}: ${issueUrl}`
      );
      await closeIssueAsDuplicate(owner, repo, issue.number, duplicateIssueNumber, token);
      console.log(
        `[SUCCESS] Successfully closed issue #${issue.number} as duplicate of #${duplicateIssueNumber}`
      );
    } catch (error) {
      console.error(
        `[ERROR] Failed to close issue #${issue.number} as duplicate: ${error}`
      );
    }
  }

  console.log(
    `[DEBUG] Script completed. Processed ${processedCount} issues, found ${candidateCount} candidates for auto-close`
  );
}

if (import.meta.main) {
  autoCloseDuplicates().catch(console.error);
}
