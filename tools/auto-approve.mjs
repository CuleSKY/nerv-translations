// The approval bot (i18n 功能 8: “EXG 的内容过检查、抽查后成批审定”). It reads the AI drafts of the English, Japanese and
// Korean translations from the translation project, runs the checks of tools/lib/checks.mjs on each, and approves the
// ones that pass. The ones that do not pass are left alone, with the reasons in the log and the job summary. A
// translation someone has already approved is not touched, nor is one a person wrote.
//
//   node tools/auto-approve.mjs                  reads the project and reports what it would approve; approves nothing
//   node tools/auto-approve.mjs --apply          approves what passes
//   node tools/auto-approve.mjs --offline <file> checks the sample data in <file> (tools/test/fixtures/auto-approve-sample.json),
//                                                no network and no token
//
// What it may approve, and the thresholds, are in tools/auto-approve.config.mjs. The token is read from
// CROWDIN_PERSONAL_TOKEN, never from an argument. Traditional Chinese is never approved by the bot.
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG } from './auto-approve.config.mjs';
import { client, keyOf, PROJECT_ID } from './crowdin-project.mjs';
import { checkTranslation } from './lib/checks.mjs';
import { parseGlossary } from './lib/glossary.mjs';
import { GROUPS, groupOf, relativeOf, SOURCE_LANGUAGE } from './lib/groups.mjs';

/** The language the bot never approves in, whatever the configuration says: its translations are a person's to approve. */
export const NEVER_APPROVED = 'zh-TW';

/** Stops a configuration that would go beyond what the maintainer allowed. */
export function assertConfig(config) {
  if (config.languages.includes(NEVER_APPROVED) || !config.excludeLanguages.includes(NEVER_APPROVED)) throw new Error(`the bot never approves ${NEVER_APPROVED}`);
  if (config.languages.length === 0) throw new Error('the configuration has no language to approve in');
  const unknown = [...config.groups, ...config.excludeGroups].filter((g) => !GROUPS.some((x) => x.name === g));
  if (unknown.length) throw new Error(`unknown kinds of file in the configuration: ${unknown.join(', ')}`);
  for (const l of config.languages) if (!(config.length.maxRatio[l] > 0)) throw new Error(`the configuration has no length limit for ${l}`);
}

const SKIPS = {
  approved: 'already approved',
  notDraft: 'not an AI draft',
  plural: 'a plural string, which the bot does not handle',
  noSource: 'the source string is not in the project',
};

/**
 * Reads the project and decides on every translation of the configured languages.
 * @param {ReturnType<typeof client>} api
 * @param {typeof CONFIG} config
 * @param {{ term: string, forms: Record<string, string> }[]} glossary
 * @returns {Promise<Decision[]>}
 *
 * @typedef {object} Decision
 * @property {string} file the path under i18n/<language>/
 * @property {string} language
 * @property {string} key
 * @property {number} translationId
 * @property {string} text
 * @property {'approve' | 'fail' | 'skip'} verdict
 * @property {string[]} reasons why it failed or was skipped
 */
export async function decide(api, config, glossary) {
  assertConfig(config);
  const decisions = [];
  const files = await api.all(`/projects/${PROJECT_ID}/files`);
  for (const file of files) {
    const rel = relativeOf(file.path.replace(/^\//, ''), SOURCE_LANGUAGE);
    const group = rel === null ? undefined : groupOf(rel);
    if (!group || !config.groups.includes(group.name)) continue;
    if (config.languages.every((l) => group.excluded.includes(l))) continue;
    const strings = new Map((await api.all(`/projects/${PROJECT_ID}/strings?fileId=${file.id}&denormalizePlaceholders=1`)).map((s) => [s.id, s]));
    for (const language of config.languages) {
      if (group.excluded.includes(language)) continue;
      const approved = new Set((await api.all(`/projects/${PROJECT_ID}/approvals?fileId=${file.id}&languageId=${language}`)).map((a) => a.stringId));
      const translations = await api.all(`/projects/${PROJECT_ID}/languages/${language}/translations?fileId=${file.id}&denormalizePlaceholders=1`);
      for (const tr of translations) {
        const string = strings.get(tr.stringId);
        const base = { file: rel, language, key: string ? keyOf(string.identifier) : `string ${tr.stringId}`, translationId: tr.translationId, text: tr.text ?? '' };
        const skip = (reason) => decisions.push({ ...base, verdict: 'skip', reasons: [reason] });
        if (approved.has(tr.stringId)) skip(SKIPS.approved);
        else if (tr.translationId === undefined || typeof tr.text !== 'string') skip(SKIPS.plural);
        else if (!string || typeof string.text !== 'string') skip(SKIPS.noSource);
        else if (!config.draftProviders.includes(tr.provider)) skip(SKIPS.notDraft);
        else {
          const { ok, problems } = checkTranslation(
            { source: string.text, text: tr.text, language, group, glossary, maxLength: string.maxLength, qaFailed: tr.qaIssuesStatus === 'failed' },
            config,
          );
          decisions.push({ ...base, verdict: ok ? 'approve' : 'fail', reasons: problems.map((p) => `${p.check}: ${p.message}`) });
        }
      }
    }
  }
  return decisions;
}

/** The decisions of sample data: no network. Each item names its kind of file, language, key, source text and translation. */
export function decideOffline(items, config, glossary) {
  assertConfig(config);
  return items.map((item, i) => {
    const group = GROUPS.find((g) => g.name === item.group);
    const base = { file: item.group, language: item.language, key: item.key ?? `item ${i + 1}`, translationId: item.translationId ?? i + 1, text: item.text };
    if (!group) return { ...base, verdict: 'fail', reasons: [`unknown kind of file ${item.group}`] };
    if (!config.languages.includes(item.language)) return { ...base, verdict: 'skip', reasons: [`${item.language} is not a language the bot approves`] };
    if (!config.groups.includes(item.group)) return { ...base, verdict: 'skip', reasons: [`${item.group} is not a kind of file the bot approves`] };
    if (item.approved) return { ...base, verdict: 'skip', reasons: [SKIPS.approved] };
    if (item.provider !== undefined && !config.draftProviders.includes(item.provider)) return { ...base, verdict: 'skip', reasons: [SKIPS.notDraft] };
    const { ok, problems } = checkTranslation({ source: item.source, text: item.text, language: item.language, group, glossary, maxLength: item.maxLength, qaFailed: item.qaFailed }, config);
    return { ...base, verdict: ok ? 'approve' : 'fail', reasons: problems.map((p) => `${p.check}: ${p.message}`) };
  });
}

/**
 * Approves the decisions that passed, one request each. A request that fails is not sent again: it may have taken effect.
 * @returns {Promise<{ approved: number, errors: string[], stopped: boolean, left: number }>}
 */
export async function approve(api, decisions, config, log = console.log) {
  const wanted = decisions.filter((d) => d.verdict === 'approve');
  const batch = wanted.slice(0, config.maxApprovalsPerRun);
  let approved = 0;
  const errors = [];
  let stopped = false;
  for (const d of batch) {
    try {
      await api.request('POST', `/projects/${PROJECT_ID}/approvals`, { translationId: d.translationId });
      approved++;
    } catch (e) {
      errors.push(oneLine(`${d.language} ${d.file} ${d.key}: ${e instanceof Error ? e.message : e}`));
      log(`::error::approval failed: ${errors.at(-1)}`);
      if (errors.length >= config.maxApprovalErrors) {
        stopped = true;
        log(`::error::stopping after ${errors.length} failed approval requests`);
        break;
      }
    }
  }
  return { approved, errors, stopped, left: wanted.length - approved - errors.length };
}

/** The counts and the strings that did not pass, as Markdown for the job summary and as plain lines for the log. */
export function summarize(decisions, config, { apply, result } = {}) {
  const count = (v) => decisions.filter((d) => d.verdict === v).length;
  const failed = decisions.filter((d) => d.verdict === 'fail');
  const skips = new Map();
  for (const d of decisions.filter((x) => x.verdict === 'skip')) skips.set(d.reasons[0], (skips.get(d.reasons[0]) ?? 0) + 1);
  const lines = [];
  lines.push(`## Approval bot: ${apply ? 'approving' : 'dry run, nothing is approved'}`);
  lines.push('');
  lines.push(`- Checked ${decisions.length} translation(s) in ${config.languages.join(', ')}.`);
  lines.push(`- ${apply ? 'Passed' : 'Would approve'}: ${count('approve')}.`);
  if (apply && result) lines.push(`- Approved: ${result.approved}${result.left > 0 ? `; ${result.left} passed but were left for the next run` : ''}${result.errors.length ? `; ${result.errors.length} request(s) failed` : ''}.`);
  lines.push(`- Did not pass, left unapproved: ${count('fail')}.`);
  for (const [reason, n] of skips) lines.push(`- Left alone, ${reason}: ${n}.`);
  if (failed.length) {
    lines.push('');
    lines.push('### Did not pass');
    lines.push('');
    lines.push('| Language | File | Key | Why |');
    lines.push('| --- | --- | --- | --- |');
    for (const d of failed.slice(0, config.summaryProblemLimit)) {
      lines.push(`| ${d.language} | ${d.file} | ${cell(d.key)} | ${d.reasons.map(cell).join('<br>')} |`);
    }
    if (failed.length > config.summaryProblemLimit) lines.push(`\n…and ${failed.length - config.summaryProblemLimit} more.`);
  }
  if (!apply && count('approve')) {
    lines.push('');
    lines.push('Run the workflow by hand with “approve” switched on to approve them.');
  }
  return lines.join('\n');
}

/** One line of text: a line break in a translation or an error must not start a workflow command in the log. */
const oneLine = (text) => String(text).replace(/[\r\n]+/g, ' ');

const cell = (text) => oneLine(text).replace(/\|/g, '\\|');

function loadGlossary(root, config) {
  return parseGlossary(readFileSync(join(root, config.glossary.path), 'utf8'));
}

/**
 * The program. Returns the exit code: 0 when it did what was asked, 1 when an approval request failed.
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 * @param {{ fetchImpl?: typeof fetch, log?: (line: string) => void, sleep?: (ms: number) => Promise<void> }} [deps]
 */
export async function main(argv, env, { fetchImpl = fetch, log = console.log, sleep } = {}) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const apply = argv.includes('--apply');
  const offline = argv.includes('--offline') ? argv[argv.indexOf('--offline') + 1] : undefined;
  assertConfig(CONFIG);
  const glossary = loadGlossary(root, CONFIG);

  if (offline) {
    if (apply) throw new Error('--offline checks sample data and approves nothing; do not combine it with --apply');
    const decisions = decideOffline(JSON.parse(readFileSync(offline, 'utf8')).items, CONFIG, glossary);
    return report(decisions, { apply: false }, env, log);
  }
  const token = env.CROWDIN_PERSONAL_TOKEN;
  if (!token) throw new Error('CROWDIN_PERSONAL_TOKEN is not set.');
  const api = client({ token, apply, fetchImpl, log, sleep, retries: CONFIG.readRetries, baseDelayMs: CONFIG.baseDelayMs });
  const decisions = await decide(api, CONFIG, glossary);
  let result;
  if (apply) result = await approve(api, decisions, CONFIG, log);
  return report(decisions, { apply, result }, env, log);
}

function report(decisions, { apply, result }, env, log) {
  const markdown = summarize(decisions, CONFIG, { apply, result });
  log(markdown.replace(/<br>/g, '; '));
  for (const d of decisions.filter((x) => x.verdict === 'fail')) log(oneLine(`not approved: ${d.language} ${d.file} ${d.key}: ${d.reasons.join('; ')}`));
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  return result && (result.errors.length || result.stopped) ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`::error::${e instanceof Error ? e.message : e}`);
      process.exit(1);
    },
  );
}
