// The checks an AI draft passes before the approval bot approves it (i18n 功能 8: “EXG 的内容过检查、抽查后成批审定”).
// Pure: a source text, a translation and the settings in, the list of what is wrong out. Nothing here reads a file or the
// network, so tools/test/auto-approve.test.mjs can run every case on sample data.
import { fold, termsIn } from './glossary.mjs';
import { parseIcu } from './icu.mjs';
import { parseTemplate } from './template.mjs';

/** The check ids, which the summary and the tests use. */
export const CHECKS = ['empty', 'template', 'icu', 'variables', 'length', 'max-length', 'glossary', 'crowdin-qa'];

const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]/u;

/** The columns a text takes: a Chinese, Japanese or Korean character or a full-width mark two, anything else one, a variable one. */
export function textWidth(text) {
  let width = 0;
  for (const c of text.replace(/\{[^{}]*\}/g, '0')) width += WIDE.test(c) ? 2 : 1;
  return width;
}

/** The names a text uses and what is wrong with its syntax, by the grammar of its file. */
function read(grammar, text) {
  if (grammar === 'template') {
    const { variables, error } = parseTemplate(text);
    return { names: variables, error, check: 'template' };
  }
  if (grammar === 'icu') {
    const { args, error } = parseIcu(text);
    return { names: args, error, check: 'icu' };
  }
  return { names: new Set() };
}

const same = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
const list = (s) => (s.size ? [...s].sort().join(', ') : 'none');

/**
 * @typedef {object} Subject
 * @property {string} source the Simplified Chinese text
 * @property {string} text the translation
 * @property {string} language en, ja or ko
 * @property {import('./groups.mjs').Group} group the kind of file the text is in
 * @property {{ term: string, forms: Record<string, string> }[]} glossary
 * @property {number} [maxLength] the string's own limit in the translation project, when it has one
 * @property {boolean} [qaFailed] whether the translation project's own QA checks failed this translation
 */

/**
 * @param {Subject} subject
 * @param {import('../auto-approve.config.mjs').CONFIG} config
 * @returns {{ ok: boolean, problems: { check: string, message: string }[] }}
 */
export function checkTranslation(subject, config) {
  const { source, text, language, group } = subject;
  const problems = [];
  const fail = (check, message) => problems.push({ check, message });

  if (text.trim() === '') {
    fail('empty', 'the translation is empty');
    return { ok: false, problems };
  }

  // 1. The syntax of the file's grammar, then the variables (or ICU arguments and tags) against the source's.
  const t = read(group.grammar, text);
  const s = read(group.grammar, source);
  if (t.error) fail(t.check, `${t.check === 'icu' ? 'not valid ICU' : 'not a valid template'}: ${t.error}`);
  else if (!s.error && !same(s.names, t.names)) fail('variables', `uses ${list(t.names)} where the source uses ${list(s.names)}`);

  // 2. Length.
  const src = textWidth(source);
  const out = textWidth(text);
  const { maxRatio, slack, minRatio, minSourceWidth } = config.length;
  const limit = Math.max(maxRatio[language] * src, src + slack);
  if (out > limit) fail('length', `${out} columns wide where the source is ${src} and at most ${limit} is allowed (${maxRatio[language]} times the source, or the source and ${slack} more)`);
  if (src >= minSourceWidth && out < minRatio * src) fail('length', `${out} columns wide where the source is ${src}: under ${minRatio} times the source`);
  if (subject.maxLength > 0 && [...text].length > subject.maxLength) fail('max-length', `${[...text].length} characters where the string allows ${subject.maxLength}`);

  // 3. The glossary: the form of every term the source holds.
  const interfaceOnly = new Set(config.glossary.interfaceOnlyTerms);
  const inInterface = config.glossary.interfaceGroups.includes(group.name);
  // A variable’s name is not text: {server} in a translation is not the word Server.
  const bare = (t) => t.replace(/\{[^{}]*\}/g, ' ');
  const folded = fold(bare(text));
  for (const term of termsIn(bare(source), subject.glossary)) {
    if (interfaceOnly.has(term) && !inInterface) continue;
    const form = subject.glossary.find((g) => g.term === term)?.forms[language];
    if (form && !folded.includes(fold(form))) fail('glossary', `the source has “${term}”, which the glossary writes “${form}”`);
  }

  // 4. What the translation project's own checks said.
  if (subject.qaFailed) fail('crowdin-qa', 'the translation project’s own QA checks failed this translation');

  return { ok: problems.length === 0, problems };
}
