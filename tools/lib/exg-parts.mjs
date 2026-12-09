// EXG's part word lists (exg/parts/), which the pack tool publishes: the rules they keep and the translation sources made
// of them. The rules are the ones the frontend's build reads them by (apps/frontend/scripts/part-chunks.mjs), so data that
// passes here builds there, and two more that the build does not need: no "#" in a word list's name or a part's key (the
// keys of the values are made with it, and `a#b` + `c` would be `a` + `b#c`), and the lists no good uses are checked
// too, though no translation is made for them.
//
// - exg/parts/by-goods.json: `goods` maps EXG's good number to `{ name, list }`; `lists` maps a word list to its parts
//   `{ key, name, values }`, `values` being the part's values in EXG's order.
// - exg/parts/common-words.json: `{ words }`, the approved common words; the name of a part is these words joined by "／".
//
// A value is translated under the key `<list>#<part>#<n>` (n counts from 0), a word of a part's name under the word
// itself. 显示, 隐藏 and 无 are the interface's own words, not translated here.

export const WORD_SEPARATOR = '／';
export const INTERFACE_VALUES = new Set(['显示', '隐藏', '无']);
export const SKIN_KEY = '@@skin@@';

const isRecord = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const filled = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * What is wrong with the two files, one message each; none when they are as the build reads them.
 * @param {unknown} byGoods @param {unknown} common
 * @returns {string[]}
 */
export function checkParts(byGoods, common) {
  const problems = [];
  if (!isRecord(common) || !Array.isArray(common.words) || !common.words.every(filled)) {
    problems.push('exg/parts/common-words.json has no list of words');
  }
  if (!isRecord(byGoods) || !isRecord(byGoods.goods) || !isRecord(byGoods.lists)) {
    problems.push('exg/parts/by-goods.json has no goods and lists');
  }
  if (problems.length) return problems;
  const words = new Set(common.words);

  for (const [list, raw] of Object.entries(byGoods.lists)) {
    if (list.includes('#')) problems.push(`word list ${list}: its name has a "#", which the keys of its values are made with`);
    if (!Array.isArray(raw) || raw.length === 0) {
      problems.push(`word list ${list} has no parts`);
      continue;
    }
    const seen = new Set();
    raw.forEach((p, i) => {
      if (!isRecord(p) || !filled(p.key) || !filled(p.name) || !Array.isArray(p.values)) {
        problems.push(`word list ${list}: part ${i} is not { key, name, values }`);
        return;
      }
      if (p.key === SKIN_KEY) problems.push(`word list ${list} names ${SKIN_KEY}, which a block never has`);
      if (p.key.includes('#')) problems.push(`word list ${list}: part ${p.key} has a "#" in its key`);
      if (seen.has(p.key)) problems.push(`word list ${list} has part ${p.key} twice`);
      seen.add(p.key);
      if (p.values.length < 2) problems.push(`word list ${list}: part ${p.key} has fewer than two values`);
      p.values.forEach((v, n) => {
        if (!filled(v)) problems.push(`word list ${list}: part ${p.key} value ${n} is empty`);
      });
      for (const w of p.name.split(WORD_SEPARATOR)) {
        if (!words.has(w)) problems.push(`word list ${list}: part ${p.key}'s word ${JSON.stringify(w)} is not a common word`);
      }
    });
  }
  for (const [good, entry] of Object.entries(byGoods.goods)) {
    if (!/^[1-9][0-9]*$/u.test(good) || !Number.isSafeInteger(Number(good))) problems.push(`good ${JSON.stringify(good)} is not an integer`);
    else if (!isRecord(entry) || typeof entry.list !== 'string') problems.push(`good ${good} names no word list`);
    else if (!Object.hasOwn(byGoods.lists, entry.list)) problems.push(`good ${good}'s word list ${entry.list} is missing`);
  }
  return problems;
}

const names = (set, max) => [...set].slice(0, max).join(', ') + (set.size > max ? `, … (${set.size} in all)` : '');

/**
 * The translation sources of valid word lists: texts and the context for each text.
 * @param {{ goods: Record<string, { name: string, list: string }>, lists: Record<string, { key: string, name: string, values: string[] }[]> }} byGoods
 * @returns {{ values: { texts: Record<string, string>, contexts: Record<string, string> }, words: { texts: Record<string, string>, contexts: Record<string, string> } }}
 */
export function partSources(byGoods) {
  const goodsOf = new Map();
  for (const [good, { name, list }] of Object.entries(byGoods.goods).sort(([a], [b]) => Number(a) - Number(b))) {
    if (!goodsOf.has(list)) goodsOf.set(list, new Set());
    goodsOf.get(list).add(typeof name === 'string' && name !== '' ? name : `good ${good}`);
  }
  const values = { texts: {}, contexts: {} };
  const wordNames = new Map();
  for (const list of Object.keys(byGoods.lists).sort()) {
    const users = goodsOf.get(list);
    // a list no good uses is not offered for translation
    if (!users) continue;
    for (const part of byGoods.lists[list]) {
      part.name.split(WORD_SEPARATOR).forEach((w) => {
        if (!wordNames.has(w)) wordNames.set(w, new Set());
        wordNames.get(w).add(part.name);
      });
      part.values.forEach((value, n) => {
        if (INTERFACE_VALUES.has(value)) return;
        const key = `${list}#${part.key}#${n}`;
        values.texts[key] = value;
        values.contexts[key] = `Value ${n + 1} of ${part.values.length} of the part “${part.name}” of a character model; characters: ${names(users, 3)}`;
      });
    }
  }
  const words = { texts: {}, contexts: {} };
  for (const w of [...wordNames.keys()].sort()) {
    words.texts[w] = w;
    words.contexts[w] = `A word of the name of a part of a character model; part names it is in: ${names(wordNames.get(w), 3)}`;
  }
  return { values, words };
}
