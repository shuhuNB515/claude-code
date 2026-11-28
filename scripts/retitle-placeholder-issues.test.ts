import { describe, expect, test } from "bun:test";

import {
  buildTitle,
  extractSummary,
  isPlaceholderTitle,
  MAX_SUMMARY_LENGTH,
} from "./retitle-placeholder-issues.ts";

const GH_INTEGRATION_BODY = `
### Screenshot

### What were you trying to do?

Connect my GitHub account to Claude so it can read my repositories

### What happened instead?

The "Connect GitHub" button spins forever

### Diagnostics
\`\`\`text
error=oauth_timeout
\`\`\`
`;

describe("isPlaceholderTitle", () => {
  test("detects bare template prefixes", () => {
    expect(isPlaceholderTitle("[GitHub integration]")).toBe(true);
    expect(isPlaceholderTitle("[GitHub integration] ")).toBe(true);
    expect(isPlaceholderTitle("  [BUG]  ")).toBe(true);
  });

  test("leaves descriptive titles alone", () => {
    expect(isPlaceholderTitle("[GitHub integration] OAuth loop on connect")).toBe(false);
    expect(isPlaceholderTitle("[BUG] Crash on startup")).toBe(false);
    expect(isPlaceholderTitle("Random title")).toBe(false);
  });
});

describe("extractSummary", () => {
  test("reads the 'What were you trying to do?' field", () => {
    expect(extractSummary(GH_INTEGRATION_BODY)).toBe(
      "Connect my GitHub account to Claude so it can read my repositories"
    );
  });

  test("falls back to 'What happened instead?'", () => {
    const body = `### What happened instead?\n\nThe login page redirects in a loop\n`;
    expect(extractSummary(body)).toBe("The login page redirects in a loop");
  });

  test("strips markdown bullets and formatting", () => {
    const body = `### What's Wrong?\n\n- **Cannot** connect to \`github.com\`\n`;
    expect(extractSummary(body)).toBe("Cannot connect to github.com");
  });

  test("returns null when no labelled field exists", () => {
    expect(extractSummary("Just some free-form text with no headings")).toBeNull();
  });

  test("truncates long summaries", () => {
    const long = "x".repeat(200);
    const body = `### What were you trying to do?\n\n${long}\n`;
    const summary = extractSummary(body)!;
    expect(summary.length).toBeLessThanOrEqual(MAX_SUMMARY_LENGTH);
    expect(summary.endsWith("…")).toBe(true);
  });
});

describe("buildTitle", () => {
  test("builds a descriptive title from prefix + body", () => {
    expect(buildTitle("[GitHub integration]", GH_INTEGRATION_BODY)).toBe(
      "[GitHub integration] Connect my GitHub account to Claude so it can read my repositories"
    );
  });

  test("does not touch already-descriptive titles", () => {
    expect(
      buildTitle("[GitHub integration] OAuth loop", GH_INTEGRATION_BODY)
    ).toBeNull();
  });

  test("does not guess when the body has no usable field", () => {
    expect(buildTitle("[BUG]", "no structured content")).toBeNull();
  });
});
