import { describe, expect, test } from "bun:test";

import {
  extractDuplicateIssueNumber,
  isDedupeComment,
  shouldAutoClose,
  type GitHubComment,
  type GitHubIssue,
  type GitHubReaction,
} from "./auto-close-duplicates.ts";

const ISSUE: GitHubIssue = {
  number: 100,
  title: "Example issue",
  user: { id: 42 },
  created_at: "2026-01-01T00:00:00Z",
};

const CUTOFF = new Date("2026-01-10T00:00:00Z");
const FLAGGED_AT = new Date("2026-01-05T00:00:00Z");

function botComment(body: string, created_at: string): GitHubComment {
  return { id: 1, body, created_at, user: { type: "Bot", id: 7 } };
}

const DUPE_BODY =
  "Found 1 possible duplicate issue:\n\n" +
  "1. https://github.com/anthropics/claude-code/issues/456\n\n" +
  "This issue will be automatically closed as a duplicate in 3 days.";

describe("extractDuplicateIssueNumber", () => {
  test("reads the numbered URL form the bot actually posts", () => {
    expect(extractDuplicateIssueNumber(DUPE_BODY)).toBe(456);
  });

  test("prefers the URL when a #123 reference points elsewhere", () => (
    expect(
      extractDuplicateIssueNumber("see #999 for context\n" + DUPE_BODY)
    ).toBe(456)
  ));

  test("falls back to a bare #123 when no URL is present", () => {
    expect(extractDuplicateIssueNumber("Possible duplicate of #789")).toBe(789);
  });

  test("returns null when there is no reference at all", () => {
    expect(extractDuplicateIssueNumber("nothing useful here")).toBeNull();
  });
});

describe("isDedupeComment", () => {
  test("matches bot comments with both phrases", () => {
    expect(isDedupeComment(botComment(DUPE_BODY, FLAGGED_AT.toISOString()))).toBe(true);
  });

  test("does not match human comments that quote the phrases", () => {
    const human: GitHubComment = {
      ...botComment(DUPE_BODY, FLAGGED_AT.toISOString()),
      user: { type: "User", id: 99 },
    };
    expect(isDedupeComment(human)).toBe(false);
  });
});

describe("shouldAutoClose", () => {
  test("closes an uncontested old duplicate", () => {
    const decision = shouldAutoClose(
      ISSUE,
      [botComment(DUPE_BODY, FLAGGED_AT.toISOString())],
      [],
      FLAGGED_AT,
      CUTOFF
    );
    expect(decision).toEqual({
      close: true,
      reason: "duplicate",
      duplicateOf: 456,
    });
  });

  test("does not close when a 👎 comes from any user, not just the author", () => {
    const reactions: GitHubReaction[] = [
      { user: { id: 9999 }, content: "-1" }, // not the issue author (id 42)
    ];
    const decision = shouldAutoClose(
      ISSUE,
      [botComment(DUPE_BODY, FLAGGED_AT.toISOString())],
      reactions,
      FLAGGED_AT,
      CUTOFF
    );
    expect(decision.close).toBe(false);
    expect(decision.reason).toBe("thumbs-down on duplicate comment");
  });

  test("sees a late human objection on page 2 of comments", () => {
    // 35 comments: the 30-item page 1 limit would hide the objection.
    const comments: GitHubComment[] = [];
    for (let i = 0; i < 29; i++) {
      comments.push(botComment(`filler ${i}`, "2026-01-04T00:00:00Z"));
    }
    comments.push(botComment(DUPE_BODY, FLAGGED_AT.toISOString()));
    comments.push({
      id: 99,
      body: "This is not a duplicate, here is my repro",
      created_at: "2026-01-06T00:00:00Z",
      user: { type: "User", id: 123 },
    });

    const decision = shouldAutoClose(
      ISSUE,
      comments,
      [],
      FLAGGED_AT,
      CUTOFF
    );
    expect(decision.close).toBe(false);
    expect(decision.reason).toBe("activity after duplicate comment");
  });

  test("does not close when the duplicate comment is too recent", () => {
    const recent = new Date("2026-01-12T00:00:00Z");
    const decision = shouldAutoClose(
      ISSUE,
      [botComment(DUPE_BODY, recent.toISOString())],
      [],
      recent,
      CUTOFF
    );
    expect(decision.close).toBe(false);
    expect(decision.reason).toBe("duplicate comment is too recent");
  });

  test("does not close when no issue number can be extracted", () => {
    const decision = shouldAutoClose(
      ISSUE,
      [botComment("Found a possible duplicate, see the docs", FLAGGED_AT.toISOString())],
      [],
      FLAGGED_AT,
      CUTOFF
    );
    expect(decision.close).toBe(false);
    expect(decision.reason).toBe("could not extract duplicate issue number");
  });
});
