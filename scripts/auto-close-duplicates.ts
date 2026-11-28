#!/usr/bin/env bun

// Closes issues that a dedupe bot flagged as duplicates, but only after a
// cooling-off period and only when nobody has objected.
//
// This module deliberately keeps its decision logic in small pure functions
// (shouldAutoClose, extractDuplicateIssueNumber) so it can be unit tested with
// injected fixtures instead of a live GitHub repository.

export interface GitHubIssue {
  number: number;
  title: string;
  user: { id: number };
  created_at: string;
}

export interface GitHubComment {
  id: number;
  body: string;
  created_at: string;
  user: { type: string; id: number };
}

export interface GitHubReaction {
  user: { id: number };
  content: string;
}

export interface Decision {
  close: boolean;
  reason: string;
  duplicateOf?: number;
}

export const DEDUPE_PHRASE_1 = "Found";
export const DEDUPE_PHRASE_2 = "possible duplicate";
export const OBJECTION_REACTION = "-1";

/**
 * Extract the canonical issue number from a dedupe bot comment.
 *
 * The bot posts numbered URLs (https://github.com/owner/repo/issues/123), not
 * bare "#123" references, so prefer the URL form. Keep the "#123" form as a
 * fallback for older comments, but only when it is not part of a URL that
 * points at a different issue.
 */
export function extractDuplicateIssueNumber(commentBody: string): number | null {
  const urlMatch = commentBody.match(
    /github\.com\/[^/\s]+\/[^/\s]+\/issues\/(\d+)/
  );
  if (urlMatch) {
    return parseInt(urlMatch[1], 10);
  }

  // Strip URLs before looking for a bare #123 reference. Without this, a
  // comment that mentions both forms could close against the wrong issue.
  const withoutUrls = commentBody.replace(
    /https?:\/\/\S+/g,
    ""
  );
  const hashMatch = withoutUrls.match(/(?:^|[^\w/])#(\d+)\b/);
  if (hashMatch) {
    return parseInt(hashMatch[1], 10);
  }

  return null;
}

export function isDedupeComment(comment: GitHubComment): boolean {
  return (
    comment.body.includes(DEDUPE_PHRASE_1) &&
    comment.body.includes(DEDUPE_PHRASE_2) &&
    comment.user.type === "Bot"
  );
}

/**
 * Decide whether an issue should be auto-closed as a duplicate.
 *
 * All list inputs must be complete (fully paginated) by the caller. Passing a
 * single page is exactly the bug this function exists to prevent: a late
 * objection or an older flagged comment on a busy issue would be invisible.
 */
export function shouldAutoClose(
  issue: GitHubIssue,
  allComments: GitHubComment[],
  objectionReactions: GitHubReaction[],
  duplicateCommentDate: Date,
  cutoff: Date
): Decision {
  if (duplicateCommentDate > cutoff) {
    return { close: false, reason: "duplicate comment is too recent" };
  }

  const commentsAfterDupe = allComments.filter(
    (comment) => new Date(comment.created_at) > duplicateCommentDate
  );
  if (commentsAfterDupe.length > 0) {
    return { close: false, reason: "activity after duplicate comment" };
  }

  // The bot comment tells users "add a comment or 👎 this comment" to prevent
  // closure, with no restriction on who may object. Honour any user's 👎 so
  // the implementation matches the promise. Since anyone can already block
  // closure simply by commenting, this does not add a new abuse surface.
  const hasObjection = objectionReactions.some(
    (reaction) => reaction.content === OBJECTION_REACTION
  );
  if (hasObjection) {
    return { close: false, reason: "thumbs-down on duplicate comment" };
  }

  const duplicateOf = extractDuplicateIssueNumber(
    allComments.filter(isDedupeComment).slice(-1)[0]?.body ?? ""
  );
  if (duplicateOf === null) {
    return { close: false, reason: "could not extract duplicate issue number" };
  }

  return { close: true, reason: "duplicate", duplicateOf };
}

// -- GitHub API plumbing ---------------------------------------------------

declare global {
  var process: {
    env: Record<string, string | undefined>;
  };
}

async function githubRequest<T>(
  endpoint: string,
  token: string,
  method: string = "GET",
  body?: any
): Promise<T> {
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

const PER_PAGE = 100;
const MAX_PAGES = 100;

/** Fetch every page of a list endpoint. */
async function fetchAll<T>(
  endpoint: string,
  token: string
): Promise<T[]> {
  const items: T[] = [];
  const separator = endpoint.includes("?") ? "&" : "?";

  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch: T[] = await githubRequest<T[]>(
      `${endpoint}${separator}per_page=${PER_PAGE}&page=${page}`,
      token
    );
    items.push(...batch);
    if (batch.length < PER_PAGE) break;
  }

  return items;
}

async function closeIssueAsDuplicate(
  owner: string,
  repo: string,
  issueNumber: number,
  duplicateOfNumber: number,
  token: string
): Promise<void> {
  // PATCH /issues/{n} REPLACES the label set. Closing in one call with
  // labels: ['duplicate'] silently wipes every triage label (bug, area:*,
  // platform:*, has repro, ...). Close first, then ADD the label via the
  // labels endpoint, which is additive.
  await githubRequest(
    `/repos/${owner}/${repo}/issues/${issueNumber}`,
    token,
    "PATCH",
    {
      state: "closed",
      state_reason: "duplicate",
    }
  );

  await githubRequest(
    `/repos/${owner}/${repo}/issues/${issueNumber}/labels`,
    token,
    "POST",
    { labels: ["duplicate"] }
  );

  await githubRequest(
    `/repos/${owner}/${repo}/issues/${issueNumber}/comments`,
    token,
    "POST",
    {
      body: `This issue has been automatically closed as a duplicate of #${duplicateOfNumber}.

If this is incorrect, please re-open this issue or create a new one.

🤖 Generated with [Claude Code](https://claude.ai/code)`,
    }
  );
}

export async function autoCloseDuplicates(): Promise<void> {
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

  console.log("[DEBUG] Fetching open issues created more than 3 days ago...");
  const allOpenIssues = await fetchAll<any>(
    `/repos/${owner}/${repo}/issues?state=open`,
    token
  );

  // The issues endpoint also returns pull requests. A PR can never be a
  // duplicate-closed issue, and counting it toward pagination only hides real
  // candidates.
  const issues: GitHubIssue[] = allOpenIssues
    .filter((issue) => !issue.pull_request)
    .filter((issue) => new Date(issue.created_at) <= threeDaysAgo);

  console.log(`[DEBUG] Found ${issues.length} open issues`);

  let processedCount = 0;
  let candidateCount = 0;

  for (const issue of issues) {
    processedCount++;
    console.log(
      `[DEBUG] Processing issue #${issue.number} (${processedCount}/${issues.length}): ${issue.title}`
    );

    // Fetch ALL comments and ALL reactions. The previous single-page reads
    // (30 items each) silently ignored late objections on busy issues.
    const comments: GitHubComment[] = await fetchAll<GitHubComment>(
      `/repos/${owner}/${repo}/issues/${issue.number}/comments`,
      token
    );
    const dupeComments = comments.filter(isDedupeComment);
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

    const reactions: GitHubReaction[] = await fetchAll<GitHubReaction>(
      `/repos/${owner}/${repo}/issues/comments/${lastDupeComment.id}/reactions`,
      token
    );

    const decision = shouldAutoClose(
      issue,
      comments,
      reactions,
      dupeCommentDate,
      threeDaysAgo
    );

    if (!decision.close) {
      console.log(
        `[DEBUG] Issue #${issue.number} - skipping: ${decision.reason}`
      );
      continue;
    }

    candidateCount++;
    const issueUrl = `https://github.com/${owner}/${repo}/issues/${issue.number}`;
    const duplicateOfNumber = decision.duplicateOf!;

    try {
      console.log(
        `[INFO] Auto-closing issue #${issue.number} as duplicate of #${duplicateOfNumber}: ${issueUrl}`
      );
      await closeIssueAsDuplicate(
        owner,
        repo,
        issue.number,
        duplicateOfNumber,
        token
      );
      console.log(
        `[SUCCESS] Successfully closed issue #${issue.number} as duplicate of #${duplicateOfNumber}`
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
