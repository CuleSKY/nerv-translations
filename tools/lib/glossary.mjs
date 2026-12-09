// The glossary crowdin/glossary.csv as the approval bot reads it: for a source text, the terms it holds and the form each
// term has in the translation's language.

/** RFC 4180: fields are separated by commas, a field in double quotes may hold commas, and "" in one is a quote. */
export function parseCsv(csv) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const text = csv.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

/**
 * @param {string} csv the file, whose header names the columns "Term [zh-CN]", "Term [en]" and so on
 * @returns {{ term: string, forms: Record<string, string> }[]} each term and its form per language
 */
export function parseGlossary(csv) {
  const [header, ...rows] = parseCsv(csv);
  if (!header) return [];
  const columns = new Map();
  header.forEach((name, i) => {
    const m = /^Term \[([^\]]+)\]$/.exec(name.trim());
    if (m) columns.set(m[1], i);
  });
  const source = columns.get('zh-CN');
  if (source === undefined) throw new Error('the glossary has no “Term [zh-CN]” column');
  return rows
    .map((r) => ({
      term: (r[source] ?? '').trim(),
      forms: Object.fromEntries([...columns].filter(([l]) => l !== 'zh-CN').map(([l, i]) => [l, (r[i] ?? '').trim()])),
    }))
    .filter((t) => t.term !== '');
}

/** Compares texts the way a reader does: full-width letters as plain ones, case ignored. */
export const fold = (text) => text.normalize('NFKC').toLowerCase();

const WORD = /[a-z0-9_]/;

/**
 * The glossary terms a source text holds. A longer term takes its characters first, so that “退出登录” does not also
 * count as “登录”; a term written in Latin letters counts only as a whole word, so that “ZE” is not found in “zeal”.
 * @param {string} source
 * @param {{ term: string }[]} glossary
 * @returns {string[]} the terms, in the order they stand in the glossary
 */
export function termsIn(source, glossary) {
  const chars = [...fold(source)];
  const found = new Set();
  for (const { term } of [...glossary].sort((a, b) => [...b.term].length - [...a.term].length)) {
    const t = [...fold(term)];
    const wordy = WORD.test(t[0]) || WORD.test(t[t.length - 1]);
    for (let i = 0; i + t.length <= chars.length; i++) {
      if (!t.every((c, k) => chars[i + k] === c)) continue;
      if (wordy && (WORD.test(chars[i - 1] ?? '') || WORD.test(chars[i + t.length] ?? ''))) continue;
      found.add(term);
      for (let k = 0; k < t.length; k++) chars[i + k] = '\u0000';
      i += t.length - 1;
    }
  }
  return glossary.map((g) => g.term).filter((t) => found.has(t));
}
