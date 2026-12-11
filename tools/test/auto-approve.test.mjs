// The approval bot: every way a draft fails the checks, the one way it passes, the requests the bot sends and does not
// send, and the workflow that runs it. No test touches the network: the translation project is a fake `fetch`.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { approve, assertConfig, decide, decideOffline, main, summarize } from '../auto-approve.mjs';
import { CONFIG } from '../auto-approve.config.mjs';
import { client, PROJECT_ID } from '../crowdin-project.mjs';
import { checkTranslation, textWidth } from '../lib/checks.mjs';
import { fold, parseCsv, parseGlossary, termsIn } from '../lib/glossary.mjs';
import { GROUPS, LANGUAGES } from '../lib/groups.mjs';

const root = new URL('../../', import.meta.url);
const read = (path) => readFileSync(fileURLToPath(new URL(path, root)), 'utf8');
const glossary = parseGlossary(read('crowdin/glossary.csv'));
const group = (name) => GROUPS.find((g) => g.name === name);
const icuGroup = { name: 'ui', test: /^ui\.json$/, grammar: 'icu', hant: 'ui', update: 'update_as_unapproved', excluded: [] };

/** The problems of one draft as `check` ids. */
const verdict = (source, text, { language = 'en', g = group('names-servers'), config = CONFIG, ...rest } = {}) =>
  checkTranslation({ source, text, language, group: g, glossary, ...rest }, config).problems.map((p) => p.check);

// ---------------------------------------------------------------------------------------------------------- the checks

test('a draft that keeps the variables, parses, is of a fair length and writes the glossary terms passes', () => {
  assert.deepEqual(verdict('僵尸乐园 CS2 攀岩 KZ 困难 #{n}', 'ZombiEden CS2 KZ Hard #{n}'), []);
  assert.deepEqual(verdict('僵尸乐园 CS2 攀岩 KZ 困难 #{n}', 'ZombiEden CS2 KZ 上級 #{n}', { language: 'ja' }), []);
  assert.deepEqual(verdict('僵尸乐园 CS2 攀岩 KZ 困难 #{n}', 'ZombiEden CS2 KZ 고급 #{n}', { language: 'ko' }), []);
});

test('variables: a missing, an added and a misspelt one fail, and say which', () => {
  const source = '当前人数：{players} / {capacity}';
  const g = group('reminders');
  assert.deepEqual(verdict(source, 'Players: {players}', { g }), ['variables']);
  assert.deepEqual(verdict(source, 'Players: {players} / {capacity} / {x}', { g }), ['variables']);
  assert.deepEqual(verdict(source, 'Players: {player} / {capacity}', { g }), ['variables']);
  const [problem] = checkTranslation({ source, text: 'Players: {players}', language: 'en', group: g, glossary }, CONFIG).problems;
  assert.match(problem.message, /uses players where the source uses capacity, players/);
  assert.deepEqual(verdict(source, 'Players: {players} / {capacity}', { g }), []);
});

test('the template syntax of names and reminders must parse', () => {
  assert.deepEqual(verdict('僵尸乐园 #{n}', 'ZombiEden #{n'), ['template']);
  assert.deepEqual(verdict('僵尸乐园 #{n}', 'ZombiEden #{n} }'), ['template']);
  assert.deepEqual(verdict('僵尸乐园 #{n}', 'ZombiEden #{} '), ['template']);
  assert.deepEqual(verdict('僵尸乐园 #{n}', 'ZombiEden {{#}} {n}'), []);
});

test('ICU: a message that does not parse fails, and so does one with other arguments, plurals and tags than its source', () => {
  const source = '{count, plural, other {# 张地图}}，<b>{server}</b>';
  const run = (text) => verdict(source, text, { g: icuGroup });
  assert.deepEqual(run('{count, plural, one {# map} other {# maps}}, <b>{server}</b>'), []);
  assert.deepEqual(run('{count, plural, one {# map}}, <b>{server}</b>'), ['icu'], 'a plural with no other clause');
  assert.deepEqual(run('{count, plural, one {# map} other {# maps}}, <b>{server}'), ['icu'], 'a tag never closed');
  assert.deepEqual(run('{count, plural, one {# map} other {# maps}}, {server}'), ['variables'], 'the tag is gone');
  assert.deepEqual(run('{n, plural, other {# maps}}, <b>{server}</b>'), ['variables'], 'another argument');
});

test('plain texts have no variables to keep, and braces in them are not a mistake', () => {
  assert.deepEqual(verdict('地图 {x}', 'Map {y}', { g: group('names-maps') }), []);
});

test('length: the width counts a wide character as two columns and a variable as one', () => {
  assert.equal(textWidth('僵尸'), 4);
  assert.equal(textWidth('Zombie'), 6);
  assert.equal(textWidth('#{n}'), 2);
  assert.equal(textWidth('#{players} / {capacity}'), 6);
  assert.equal(textWidth('ゾンビ 좀비'), 3 * 2 + 1 + 2 * 2);
});

test('length: a text over the limit fails and a text at the limit passes', () => {
  const g = group('names-maps');
  const source = '僵尸乐园的第二张关卡，从城堡逃到塔顶'; // 18 wide characters: 36 columns
  assert.equal(textWidth(source), 36);
  const atLimit = 'x'.repeat(108); // 3 × 36 for English
  assert.deepEqual(verdict(source, atLimit, { g }), []);
  assert.deepEqual(verdict(source, `${atLimit}x`, { g }), ['length']);
  // Japanese and Korean are held to 2.5 times: 90 columns
  assert.deepEqual(verdict(source, 'x'.repeat(90), { g, language: 'ja' }), []);
  assert.deepEqual(verdict(source, 'x'.repeat(91), { g, language: 'ko' }), ['length']);
  // A short source gets the slack: 4 columns allow 20, not 12
  assert.deepEqual(verdict('地图', `Map${'x'.repeat(17)}`, { g }), []);
  assert.deepEqual(verdict('地图', `Map${'x'.repeat(18)}`, { g }), ['length']);
  // Too short: 9 columns is a quarter of 36; 8 is under it. A source narrower than minSourceWidth has no minimum.
  assert.deepEqual(verdict(source, 'x'.repeat(9), { g }), []);
  assert.deepEqual(verdict(source, 'x'.repeat(8), { g }), ['length']);
  assert.deepEqual(verdict('僵尸', 'x', { g }), []);
});

test('the length limits are the configuration’s: a stricter one makes the same draft fail', () => {
  const g = group('names-maps');
  const strict = { ...CONFIG, length: { ...CONFIG.length, maxRatio: { en: 1, ja: 1, ko: 1 }, slack: 0 } };
  assert.deepEqual(verdict('僵尸乐园', 'Zombie Paradise Island', { g, config: strict }), ['length']);
  assert.deepEqual(verdict('僵尸乐园', 'Zombie Paradise Island', { g }), []);
});

test('the string’s own maximum length is honoured', () => {
  assert.deepEqual(verdict('装备', 'Gear', { g: group('server-labels'), maxLength: 3 }), ['max-length']);
  assert.deepEqual(verdict('装备', 'Gear', { g: group('server-labels'), maxLength: 4 }), []);
  assert.deepEqual(verdict('装备', 'Gear', { g: group('server-labels'), maxLength: 0 }), []);
});

test('glossary: a term in the source must stand in its language’s form in the translation', () => {
  const src = '僵尸乐园 CS2 攀岩 KZ 困难 #{n}';
  assert.deepEqual(verdict(src, 'ZombiEden CS2 KZ Difficult #{n}'), ['glossary'], 'Hard is the English for 困难');
  assert.deepEqual(verdict(src, 'ZombiEden CS2 KZ 難しい #{n}', { language: 'ja' }), ['glossary']);
  assert.deepEqual(verdict(src, 'ZombiEden CS2 Climb Hard #{n}'), ['glossary', 'glossary'], 'the name shows as KZ, so both 攀岩 and KZ ask for it');
  assert.deepEqual(verdict(src, 'zombieden cs2 kz hard #{n}'), [], 'case is ignored');
  const [problem] = checkTranslation({ source: '装备', text: 'Equipment', language: 'en', group: group('server-labels'), glossary }, CONFIG).problems;
  assert.equal(problem.message, 'the source has “装备”, which the glossary writes “Gear”');
});

test('glossary: the longest term takes its characters, and a Latin term counts as a whole word', () => {
  assert.deepEqual(termsIn('退出登录', glossary), ['退出登录']);
  assert.deepEqual(termsIn('登录', glossary), ['登录']);
  assert.deepEqual(termsIn('魔兽混战 混战', glossary), ['魔兽混战', '混战']);
  assert.deepEqual(termsIn('ze_x zeal ZE', glossary), ['ZE']);
  assert.deepEqual(termsIn('ｋｚ', glossary), ['KZ'], 'full-width letters are the plain letters');
  assert.deepEqual(termsIn('普通的文字', glossary), []);
});

test('glossary: the term the glossary marks interface text only is required in interface files only', () => {
  const source = '服务器：{server}';
  assert.deepEqual(verdict(source, 'Host: {server}', { g: group('reminders') }), ['glossary']);
  assert.deepEqual(verdict(source, 'Server: {server}', { g: group('reminders') }), []);
  assert.deepEqual(verdict(source, 'Host: {server}', { g: group('names-servers') }), []);
});

test('glossary: the file is read as CSV, quoted commas included', () => {
  assert.equal(glossary.find((t) => t.term === '服务器').forms.ja, 'サーバー');
  assert.equal(glossary.find((t) => t.term === '长征').forms['zh-TW'], '長征');
  assert.deepEqual(parseCsv('a,"b,""c""",d\r\n1,2,3\n'), [['a', 'b,"c"', 'd'], ['1', '2', '3']]);
  assert.equal(fold('ＫＺ'), 'kz');
});

test('an empty translation fails, and so does one the translation project’s own QA failed', () => {
  assert.deepEqual(verdict('装备', '  ', { g: group('server-labels') }), ['empty']);
  assert.deepEqual(verdict('装备', 'Gear', { g: group('server-labels'), qaFailed: true }), ['crowdin-qa']);
});

test('every problem is reported, not only the first', () => {
  assert.deepEqual(verdict('僵尸乐园 CS2 攀岩 KZ 困难 #{n}', 'x'.repeat(200)), ['variables', 'length', 'glossary', 'glossary', 'glossary']);
});

// ----------------------------------------------------------------------------------------------- the sample data

const sample = JSON.parse(read('tools/test/fixtures/auto-approve-sample.json')).items;

test('the sample data: each item gets the verdict and the check it is written for', () => {
  const decisions = decideOffline(sample, CONFIG, glossary);
  assert.equal(decisions.length, sample.length);
  const seen = new Set();
  for (const [i, item] of sample.entries()) {
    const d = decisions[i];
    const [kind, check] = item.expect.split(':');
    assert.equal(d.verdict, kind === 'fail' ? 'fail' : kind, `${item.key} ${item.language}: ${d.reasons.join('; ')}`);
    if (check) {
      assert.ok(d.reasons.some((r) => r.startsWith(`${check}:`)), `${item.key} ${item.language} should fail ${check}: ${d.reasons.join('; ')}`);
      seen.add(check);
    }
  }
  // the sample has a failing draft for every check, a passing one and the three reasons for leaving a draft alone
  assert.deepEqual([...seen].sort(), ['crowdin-qa', 'empty', 'glossary', 'length', 'max-length', 'template', 'variables']);
  assert.ok(decisions.some((d) => d.verdict === 'approve'));
});

test('the summary counts every verdict and lists why each failed draft did not pass', () => {
  const decisions = decideOffline(sample, CONFIG, glossary);
  const text = summarize(decisions, CONFIG, { apply: false });
  assert.match(text, /dry run, nothing is approved/);
  assert.match(text, /Would approve: 6./);
  assert.match(text, /Did not pass, left unapproved: 11\./);
  assert.match(text, /\| en \| names-servers \| zed\.r4 \| variables: uses none where the source uses n \|/);
  assert.match(text, /Run the workflow by hand/);
  assert.doesNotMatch(summarize(decisions, CONFIG, { apply: true, result: { approved: 5, errors: [], stopped: false, left: 0 } }), /Run the workflow by hand|dry run/);
});

// ------------------------------------------------------------------------------------------- the translation project

/** A fake translation project with one file of names, three strings and the translations given. */
function project({ translations, approvals = [], fail = () => undefined } = {}) {
  const requests = [];
  const page = (items) => ({ ok: true, status: 200, json: async () => ({ data: items.map((data) => ({ data })) }) });
  const strings = [
    { id: 11, identifier: '"zed.r4"', text: '僵尸乐园 CS2 攀岩 KZ 困难 #{n}', maxLength: 0 },
    { id: 12, identifier: '"zed.r5"', text: '僵尸乐园 CS2 连跳 简单 #{n}', maxLength: 0 },
    { id: 13, identifier: '"zed.r6"', text: '僵尸乐园 #{n}', maxLength: 0 },
  ];
  const fetchImpl = async (url, init) => {
    const path = url.replace('https://api.crowdin.com/api/v2', '');
    requests.push(`${init.method} ${path}`);
    const failed = fail(init.method, path, requests);
    if (failed) return failed;
    if (init.method === 'POST') return { ok: true, status: 201, json: async () => ({ data: {} }) };
    if (path.startsWith(`/projects/${PROJECT_ID}/files`)) {
      return page([
        { id: 5, path: '/i18n/zh-CN/servers/zed.json' },
        { id: 6, path: '/i18n/zh-CN/reminders.json' },
        { id: 7, path: '/i18n/zh-CN/hant-phrases.json' },
      ]);
    }
    if (path.startsWith(`/projects/${PROJECT_ID}/strings?fileId=5`)) return page(strings);
    if (path.startsWith(`/projects/${PROJECT_ID}/strings?fileId=6`)) return page([{ id: 21, identifier: 'title', text: '换图通知', maxLength: 0 }]);
    if (path.startsWith(`/projects/${PROJECT_ID}/approvals?fileId=`)) {
      const language = /languageId=([\w-]+)/.exec(path)[1];
      return page(path.includes('fileId=5') ? approvals.filter((a) => a.languageId === language) : []);
    }
    const m = /\/languages\/([\w-]+)\/translations\?fileId=(\d+)/.exec(path);
    if (m && m[2] === '5') return page(translations.filter((t) => t.languageId === m[1]).map(({ languageId, ...t }) => t));
    if (m && m[2] === '6') return page(m[1] === 'en' ? [{ stringId: 21, contentType: 'text/plain', translationId: 201, text: 'Map changed', provider: 'ai', isPreTranslated: true }] : []);
    return { ok: false, status: 404, text: async () => `no route ${path}` };
  };
  return { fetchImpl, requests };
}

const draft = (languageId, stringId, translationId, text, extra = {}) => ({ languageId, stringId, translationId, contentType: 'text/plain', text, provider: 'ai', isPreTranslated: true, ...extra });
const translations = [
  draft('en', 11, 101, 'ZombiEden CS2 KZ Hard #{n}'), // passes
  draft('en', 12, 102, 'ZombiEden CS2 Bhop Easy'), // loses its variable
  draft('en', 13, 103, 'ZombiEden #{n}', { provider: null, isPreTranslated: false }), // a person's
  draft('ja', 11, 111, 'ZombiEden CS2 KZ 上級 #{n}'), // passes
  draft('ja', 12, 112, 'ZombiEden CS2 Bhop 初級 #{n}'), // approved already
  draft('ko', 11, 121, 'ZombiEden CS2 KZ 어려움 #{n}'), // wrong glossary term
  draft('zh-TW', 11, 131, '殭屍樂園 CS2 攀岩 KZ 困難 #{n}'), // never read
];
const approvals = [{ id: 900, stringId: 12, languageId: 'ja', translationId: 112 }];

test('the bot reads every kind of file it has a language for, never zh-TW, and decides each translation', async () => {
  const { fetchImpl, requests } = project({ translations, approvals });
  const decisions = await decide(client({ token: 't', apply: false, fetchImpl, log: () => {} }), CONFIG, glossary);
  const show = decisions.map((d) => `${d.language} ${d.key} ${d.verdict}`);
  assert.deepEqual(show, [
    'en zed.r4 approve',
    'en zed.r5 fail',
    'en zed.r6 skip',
    'ja zed.r4 approve',
    'ja zed.r5 skip',
    'ko zed.r4 fail',
    'en title approve',
  ]);
  assert.deepEqual(decisions.find((d) => d.language === 'en' && d.key === 'zed.r6').reasons, ['not an AI draft']);
  assert.deepEqual(decisions.find((d) => d.language === 'ja' && d.key === 'zed.r5').reasons, ['already approved']);
  assert.match(decisions.find((d) => d.language === 'ko').reasons[0], /^glossary: the source has “困难”/);
  assert.ok(requests.every((r) => r.startsWith('GET ')), 'reading only');
  assert.ok(!requests.some((r) => r.includes('zh-TW')), 'Traditional Chinese is never even read');
  assert.ok(requests.some((r) => r.includes('fileId=6')), 'reminders are read: interface text is in the bot\'s range');
  assert.ok(!requests.some((r) => r.includes('fileId=7')), 'the phrase corrections are Traditional Chinese only, so no language of the bot is left for them');
});

test('a dry run sends no approval; with --apply only the passing drafts are approved, once each', async () => {
  const dry = project({ translations, approvals });
  const dryApi = client({ token: 't', apply: false, fetchImpl: dry.fetchImpl, log: () => {} });
  const decisions = await decide(dryApi, CONFIG, glossary);
  const dryResult = await approve(dryApi, decisions, CONFIG, () => {});
  assert.deepEqual(dry.requests.filter((r) => r.startsWith('POST')), [], 'a client that is not applying sends nothing');
  assert.equal(dryResult.approved, 3, 'a client that is not applying only counts the requests it would send');

  const live = project({ translations, approvals });
  const api = client({ token: 't', apply: true, fetchImpl: live.fetchImpl, log: () => {} });
  const result = await approve(api, await decide(api, CONFIG, glossary), CONFIG, () => {});
  assert.deepEqual(live.requests.filter((r) => r.startsWith('POST')), Array(3).fill(`POST /projects/${PROJECT_ID}/approvals`));
  assert.deepEqual(api.sent.map((s) => s.body), [{ translationId: 101 }, { translationId: 111 }, { translationId: 201 }]);
  assert.deepEqual([result.approved, result.errors, result.stopped, result.left], [3, [], false, 0]);
});

test('an approval request that fails is not sent again, and a few failures stop the run', async () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ id: 20 + i, text: `x ${i}` }));
  let posts = 0;
  const fetchImpl = async (url, init) => {
    posts++;
    return { ok: false, status: 500, text: async () => 'boom\n::set-output name=x::y', headers: new Headers() };
  };
  const api = client({ token: 't', apply: true, fetchImpl, log: () => {}, sleep: async () => {} });
  const decisions = many.map((m) => ({ verdict: 'approve', translationId: m.id, language: 'en', file: 'f', key: m.text, text: 't', reasons: [] }));
  const logs = [];
  const result = await approve(api, decisions, { ...CONFIG, maxApprovalErrors: 3 }, (m) => logs.push(m));
  assert.equal(posts, 3, 'three requests, none of them repeated, and then the run stops');
  assert.equal(result.stopped, true);
  assert.equal(result.errors.length, 3);
  assert.ok(result.errors.every((e) => !e.includes('\n')), 'no line break to start a workflow command in the log');
  assert.equal(result.left, 5);
});

test('a run approves at most maxApprovalsPerRun and leaves the rest for the next', async () => {
  const fetchImpl = async () => ({ ok: true, status: 201, json: async () => ({}) });
  const api = client({ token: 't', apply: true, fetchImpl, log: () => {} });
  const decisions = Array.from({ length: 5 }, (_, i) => ({ verdict: 'approve', translationId: i, language: 'en', file: 'f', key: `k${i}`, text: 't', reasons: [] }));
  const result = await approve(api, decisions, { ...CONFIG, maxApprovalsPerRun: 3 }, () => {});
  assert.equal(result.approved, 3);
  assert.equal(result.left, 2);
});

test('the program approves nothing unless it is given --apply, and then only what passed', async () => {
  const logs = [];
  const run = async (argv, extra = {}) => {
    const p = project({ translations, approvals, ...extra });
    const code = await main(argv, { CROWDIN_PERSONAL_TOKEN: 'tok' }, { fetchImpl: p.fetchImpl, log: (m) => logs.push(m), sleep: async () => {} });
    return { code, posts: p.requests.filter((r) => r.startsWith('POST')).length };
  };
  assert.deepEqual(await run([]), { code: 0, posts: 0 });
  assert.match(logs.join('\n'), /dry run, nothing is approved/);
  assert.match(logs.join('\n'), /Would approve: 3./);
  assert.match(logs.join('\n'), /not approved: en servers\/zed\.json zed\.r5: variables: uses none where the source uses n/);
  assert.deepEqual(await run(['--apply']), { code: 0, posts: 3 });
  // an approval the project refuses makes the run fail, and is not sent again
  const refuse = { fail: (method) => (method === 'POST' ? { ok: false, status: 403, text: async () => 'forbidden' } : undefined) };
  assert.deepEqual(await run(['--apply'], refuse), { code: 1, posts: 3 });
});

test('the program writes its summary to the job summary file when there is one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'approve-'));
  const file = join(dir, 'summary.md');
  const p = project({ translations, approvals });
  await main([], { CROWDIN_PERSONAL_TOKEN: 'tok', GITHUB_STEP_SUMMARY: file }, { fetchImpl: p.fetchImpl, log: () => {} });
  assert.match(readFileSync(file, 'utf8'), /^## Approval bot: dry run/);
});

test('the program needs the token, and checks sample data without it', async () => {
  await assert.rejects(main([], {}, { log: () => {} }), /CROWDIN_PERSONAL_TOKEN is not set/);
  const lines = [];
  const code = await main(['--offline', fileURLToPath(new URL('tools/test/fixtures/auto-approve-sample.json', root))], {}, { log: (m) => lines.push(m), fetchImpl: () => assert.fail('no network') });
  assert.equal(code, 0);
  assert.match(lines.join('\n'), /Checked 20 translation\(s\)/);
  await assert.rejects(main(['--offline', 'x.json', '--apply'], {}, { log: () => {} }), /do not combine/);
});

test('reads are sent again after a network error, a 429 or a 5xx; an approval is sent once', async () => {
  const waits = [];
  const sleep = async (ms) => void waits.push(ms);
  const outcomes = [new Error('socket hang up'), { ok: false, status: 503, text: async () => 'busy' }, { ok: false, status: 429, text: async () => 'slow', headers: new Headers({ 'retry-after': '7' }) }, { ok: true, status: 200, json: async () => ({ data: [] }) }];
  let calls = 0;
  const fetchImpl = async () => {
    const o = outcomes[calls++];
    if (o instanceof Error) throw o;
    return o;
  };
  const api = client({ token: 't', apply: true, fetchImpl, log: () => {}, sleep, baseDelayMs: 100 });
  assert.deepEqual(await api.all('/projects/1/files'), []);
  assert.equal(calls, 4);
  assert.deepEqual(waits, [100, 200, 7000], 'doubling, and what Retry-After says');

  calls = 0;
  const post = client({ token: 't', apply: true, fetchImpl: async () => { calls++; throw new Error('socket hang up'); }, log: () => {}, sleep });
  await assert.rejects(post.request('POST', '/projects/1/approvals', { translationId: 1 }), /socket hang up/);
  assert.equal(calls, 1, 'a request that may have taken effect is not repeated');
  calls = 0;
  const fivexx = client({ token: 't', apply: true, fetchImpl: async () => { calls++; return { ok: false, status: 502, text: async () => 'bad gateway' }; }, log: () => {}, sleep });
  await assert.rejects(fivexx.request('POST', '/projects/1/approvals', { translationId: 1 }), /502/);
  assert.equal(calls, 1);
  calls = 0;
  const gives = client({ token: 't', apply: true, fetchImpl: async () => { calls++; return { ok: false, status: 500, text: async () => 'no' }; }, log: () => {}, sleep, retries: 2 });
  await assert.rejects(gives.request('GET', '/projects/1/files'), /500/);
  assert.equal(calls, 3, 'a read is given up after its retries');
  calls = 0;
  const notFound = client({ token: 't', apply: true, fetchImpl: async () => { calls++; return { ok: false, status: 404, text: async () => 'no' }; }, log: () => {}, sleep });
  await assert.rejects(notFound.request('GET', '/projects/1/files'), /404/);
  assert.equal(calls, 1, 'a 4xx other than 429 is the request’s own fault and is not retried');
});

test('the error of a failed request never carries the token', async () => {
  const api = client({ token: 'secret-token', apply: true, fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); }, log: () => {}, sleep: async () => {}, retries: 0 });
  await assert.rejects(api.request('GET', '/projects/1'), (e) => !e.message.includes('secret-token'));
});

// ---------------------------------------------------------------------------------------- what the bot is allowed

test('the bot approves in every language but Traditional Chinese, and the code refuses to be configured otherwise', () => {
  assert.deepEqual(CONFIG.excludeLanguages, ['zh-TW']);
  assert.deepEqual(CONFIG.languages, ['en', 'ja', 'ko']);
  assert.equal(CONFIG.languages.length, LANGUAGES.filter((l) => l !== 'zh-TW').length, 'the list is the project languages less the excluded ones');
  assert.doesNotThrow(() => assertConfig(CONFIG));
  assert.throws(() => assertConfig({ ...CONFIG, languages: ['en', 'zh-TW'] }), /never approves zh-TW/);
  assert.throws(() => assertConfig({ ...CONFIG, excludeLanguages: [] }), /never approves zh-TW/);
  assert.throws(() => assertConfig({ ...CONFIG, languages: [] }), /no language/);
  assert.throws(() => assertConfig({ ...CONFIG, groups: ['nope'] }), /unknown kinds of file/);
  assert.throws(() => assertConfig({ ...CONFIG, excludeGroups: ['nope'] }), /unknown kinds of file/);
  assert.throws(() => assertConfig({ ...CONFIG, length: { ...CONFIG.length, maxRatio: { en: 3 } } }), /no length limit for ja/);
});

test('the bot approves in every kind of file of the project: names, tags, reminders and, when they come, interface and EXG files', () => {
  assert.deepEqual(CONFIG.excludeGroups, [], 'nothing is left out by name');
  assert.deepEqual(CONFIG.groups, GROUPS.map((g) => g.name));
  assert.ok(CONFIG.groups.includes('reminders'));
  // a kind of file added to the table later is in without a change here
  const later = { name: 'ui', test: /^ui\.json$/, grammar: 'icu', hant: 'ui', update: 'update_as_unapproved', excluded: [] };
  const config = { ...CONFIG, groups: [...GROUPS, later].map((g) => g.name).filter((n) => !CONFIG.excludeGroups.includes(n)) };
  assert.ok(config.groups.includes('ui'));
});

test('a kind of file that is left out by name is not approved', () => {
  const config = { ...CONFIG, excludeGroups: ['reminders'], groups: CONFIG.groups.filter((n) => n !== 'reminders') };
  const sample = [{ key: 'title', group: 'reminders', language: 'en', source: '换图通知', text: 'Map changed' }];
  assert.equal(decideOffline(sample, config, glossary)[0].verdict, 'skip');
  assert.equal(decideOffline(sample, CONFIG, glossary)[0].verdict, 'approve');
});

test('reminders are checked like the rest: variables, and the interface-only glossary term', () => {
  const run = (text) => decideOffline([{ key: 'server', group: 'reminders', language: 'ja', source: '服务器：{server}', text }], CONFIG, glossary)[0];
  assert.equal(run('サーバー：{server}').verdict, 'approve');
  assert.match(run('ホスト：{server}').reasons[0], /^glossary:/);
  assert.match(run('サーバー：{host}').reasons[0], /^variables:/);
});

test('each language has a length limit with its reasons written beside it', () => {
  for (const l of CONFIG.languages) assert.ok(CONFIG.length.maxRatio[l] > 1, l);
  assert.match(read('tools/auto-approve.config.mjs'), /Why the multiples/);
});

// -------------------------------------------------------------------------------------------------- the workflow

const workflow = parse(read('.github/workflows/auto-approve.yml'));
const step = workflow.jobs.approve.steps.find((s) => s.run?.includes('auto-approve.mjs'));

test('the workflow runs on a schedule and by hand, and the switch to really approve is off by default', () => {
  assert.ok(workflow.on.schedule.length >= 1);
  const input = workflow.on.workflow_dispatch.inputs.approve;
  assert.equal(input.type, 'boolean');
  assert.equal(input.default, false);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
});

test('the workflow approves only when asked: the switch by hand, or a repository variable on a schedule', () => {
  const env = step.env.APPROVE;
  assert.match(env, /inputs\.approve/);
  assert.match(env, /vars\.AUTO_APPROVE_SCHEDULED == 'true'/);
  assert.match(step.run, /\[ "\$APPROVE" = "true" \]/);
  assert.equal([...step.run.matchAll(/--apply/g)].length, 1, '--apply appears once, behind the test');
});

test('the workflow uses the project’s token only through the secret, and no other secret', () => {
  const text = read('.github/workflows/auto-approve.yml');
  assert.deepEqual([...text.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]), ['CROWDIN_PERSONAL_TOKEN']);
  assert.equal(step.env.CROWDIN_PERSONAL_TOKEN, '${{ secrets.CROWDIN_PERSONAL_TOKEN }}');
  assert.ok(!/echo[^\n]*CROWDIN|set -x|ACTIONS_STEP_DEBUG/.test(text), 'nothing prints the token');
});

test('the workflow shares the translation project’s concurrency group, so it never runs beside the download', () => {
  assert.equal(workflow.concurrency.group, 'crowdin');
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  assert.equal(parse(read('.github/workflows/crowdin-download.yml')).concurrency.group, 'crowdin');
});

test('the workflow and the tools carry no agent files and no AI attribution', () => {
  for (const path of ['.github/workflows/auto-approve.yml', 'tools/auto-approve.mjs', 'tools/auto-approve.config.mjs', 'tools/lib/checks.mjs', 'tools/lib/glossary.mjs']) {
    assert.doesNotMatch(read(path), /Co-Authored-By|\.claude|AGENTS\.md|Claude|Sonnet|Opus|GPT-|Codex/i, path);
  }
});
