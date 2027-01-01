/**
 * Zero-dependency fuzzy matcher for Command Palette & Search.
 * Ranks exact/prefix/substring matches highest, then subsequence and 1-edit typos.
 */

function levenshtein1(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    diffs++;
    if (diffs > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return diffs + (a.length - i) + (b.length - j) <= 1;
}

export function fuzzyScore(query: string, candidate: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const target = candidate.toLowerCase();
  if (!target) return 0;

  if (target === q) return 1000;
  if (target.startsWith(q)) return 850 - Math.min(target.length - q.length, 40);
  const subIdx = target.indexOf(q);
  if (subIdx >= 0) return 700 - Math.min(subIdx, 60);

  // Ordered subsequence match (e.g. "Morng" -> "Morning focus block")
  let qi = 0;
  let ti = 0;
  let consecutive = 0;
  let firstIdx = -1;
  let lastIdx = -1;
  let gaps = 0;
  while (qi < q.length && ti < target.length) {
    if (q[qi] === target[ti]) {
      if (firstIdx === -1) firstIdx = ti;
      if (lastIdx >= 0) {
        if (ti === lastIdx + 1) consecutive++;
        else gaps += ti - lastIdx - 1;
      }
      lastIdx = ti;
      qi++;
    }
    ti++;
  }
  if (qi === q.length) {
    const score = 450 + consecutive * 25 - gaps * 6 - firstIdx * 2;
    if (score >= 120) return score;
  }

  // Single-edit typo tolerance against individual words of length >= 4
  if (q.length >= 4) {
    const words = target.split(/[^a-z0-9]+/).filter(Boolean);
    for (const w of words) {
      if (levenshtein1(q, w)) return 320;
      if (w.length > q.length && levenshtein1(q, w.slice(0, q.length))) return 280;
    }
  }
  return 0;
}

export function matchesFuzzy(query: string, fields: (string | null | undefined)[]): number {
  let best = 0;
  for (const f of fields) {
    if (!f) continue;
    const s = fuzzyScore(query, f);
    if (s > best) best = s;
  }
  return best;
}
