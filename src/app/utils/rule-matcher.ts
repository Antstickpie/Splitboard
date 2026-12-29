/**
 * Utilities for parsing and matching comma-separated rule keywords (OR logic).
 * Backwards-compatible with single-keyword rules (e.g. "rewe" or "dm drogerie").
 */

function stripOuterQuotes(value: string): string {
  return value.trim().replace(/^["']+|["']+$/g, '').trim();
}

/**
 * Splits a rule's keyword string on commas, preserving original casing for display.
 */
export function getRuleKeywordDisplayList(keyword?: string): string[] {
  if (!keyword) return [];
  return keyword
    .split(',')
    .map((part) => stripOuterQuotes(part))
    .filter((part) => part.length > 0);
}

/**
 * Splits a rule's keyword string on commas and normalizes to lowercase for matching.
 */
export function splitRuleKeywords(keyword?: string, minLength = 1): string[] {
  return getRuleKeywordDisplayList(keyword)
    .map((part) => part.toLowerCase())
    .filter((part) => part.length >= minLength);
}

/**
 * Returns the longest keyword from `ruleKeyword` that matches any of `texts`, or null.
 * Useful both for matching and for specificity sorting when multiple rules match.
 */
export function findMatchedRuleKeyword(
  texts: string | string[],
  ruleKeyword?: string,
  minLength = 1
): string | null {
  const keywords = splitRuleKeywords(ruleKeyword, minLength);
  if (keywords.length === 0) return null;

  const normalizedTexts = (Array.isArray(texts) ? texts : [texts])
    .filter((t) => !!t)
    .map((t) => t.toLowerCase());
  if (normalizedTexts.length === 0) return null;

  let bestMatch: string | null = null;
  for (const kw of keywords) {
    if (normalizedTexts.some((t) => t.includes(kw))) {
      if (!bestMatch || kw.length > bestMatch.length) {
        bestMatch = kw;
      }
    }
  }
  return bestMatch;
}

/**
 * Returns true if any comma-separated keyword from `ruleKeyword` is contained in `texts`.
 */
export function matchesRuleKeyword(
  texts: string | string[],
  ruleKeyword?: string,
  minLength = 1
): boolean {
  return findMatchedRuleKeyword(texts, ruleKeyword, minLength) !== null;
}

/**
 * Returns the first overlapping keyword pair if two rule keyword lists collide
 * (exact match or one contains the other), or null.
 */
export function findOverlappingRuleKeyword(
  candidateKeyword?: string,
  existingKeyword?: string,
  minLength = 2
): string | null {
  const candidates = splitRuleKeywords(candidateKeyword, minLength);
  const existing = splitRuleKeywords(existingKeyword, minLength);
  if (candidates.length === 0 || existing.length === 0) return null;

  for (const c of candidates) {
    for (const e of existing) {
      if (e === c || e.includes(c) || c.includes(e)) {
        return c;
      }
    }
  }
  return null;
}
