// Single source of truth for issue lifecycle labels, timeouts, and messages.
// The data lives in issue-lifecycle.json so the shell scripts that apply labels
// (edit-issue-labels.sh) read the same nudge messages as lifecycle-comment.ts.

import data from "./issue-lifecycle.json";

export const lifecycle = data.lifecycle;

export type LifecycleLabel = (typeof lifecycle)[number]["label"];

export const STALE_UPVOTE_THRESHOLD = data.staleUpvoteThreshold;

// Issues with any of these labels are never marked or closed as stale.
export const STALE_EXEMPT_LABELS = data.staleExemptLabels;
