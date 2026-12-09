import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkRoot } from '../check-exg-parts.mjs';
import { checkParts, partSources } from '../lib/exg-parts.mjs';
import { buildSources } from '../lib/sources.mjs';

const common = { words: ['护目镜', '翅膀', '书包', '背包'] };
const byGoods = () => ({
  goods: { 33: { name: '白玉', list: 'models/exg/a' }, 14: { name: '夏诺雅', list: 'models/ub/b' }, 40: { name: '小老虎', list: 'models/exg/a' } },
  lists: {
    'models/exg/a': [
      { key: 'mianzhao', name: '护目镜', values: ['无', '黑色', '红色'] },
      { key: 'chibang', name: '翅膀／书包', values: ['显示', '隐藏'] },
    ],
    'models/ub/b': [{ key: 'bao', name: '书包', values: ['黑色', '红色'] }],
    'models/unused': [{ key: 'x', name: '背包', values: ['一', '二'] }],
  },
});

test('valid word lists have no problem', () => {
  assert.deepEqual(checkParts(byGoods(), common), []);
});

test('each rule the build keeps is a problem here', () => {
  const bad = (mutate, pattern, words = common) => {
    const b = byGoods();
    mutate(b);
    assert.match(checkParts(b, words).join('\n'), pattern);
  };
  bad((b) => { b.goods[7] = { name: 'x', list: 'models/none' }; }, /good 7's word list models\/none is missing/);
  bad((b) => { b.goods['0'] = { name: 'x', list: 'models/exg/a' }; }, /good "0" is not an integer/);
  bad((b) => { b.lists['models/exg/a'][0].values = ['黑色']; }, /fewer than two values/);
  bad((b) => { b.lists['models/exg/a'][0].values[1] = ' '; }, /value 1 is empty/);
  bad((b) => { b.lists['models/exg/a'][1].key = 'mianzhao'; }, /part mianzhao twice/);
  bad((b) => { b.lists['models/exg/a'][1].key = '@@skin@@'; }, /@@skin@@/);
  bad((b) => { b.lists['models/exg/a'][0].name = '头盔'; }, /"头盔" is not a common word/);
  bad((b) => { b.lists['models/exg/a'] = []; }, /no parts/);
  assert.match(checkParts({ goods: {} }, common).join(), /no goods and lists/);
  assert.match(checkParts(byGoods(), { words: [] }).join(), /not a common word/);
  for (const good of ['01', '1.5', '-3', '9007199254740993']) {
    const b = byGoods();
    b.goods[good] = { name: 'x', list: 'models/exg/a' };
    assert.match(checkParts(b, common).join(), new RegExp(`good "${good}" is not an integer`), good);
  }
  bad((b) => { b.goods[7] = { name: 'x' }; }, /good 7 names no word list/);
  assert.deepEqual(checkParts(byGoods(), { words: ["护目镜", "护目镜", "翅膀", "书包", "背包"] }), [], 'a common word named twice is not a problem for the build');
});

test("the two rules the build does not need: no # in a list's name or a part's key, and lists no good uses are checked", () => {
  const b = byGoods();
  b.lists['models/exg/a'][0].key = 'a#b';
  assert.match(checkParts(b, common).join(), /part a#b has a "#" in its key/);
  const l = byGoods();
  l.lists['models/a#b'] = [{ key: 'c', name: '书包', values: ['一', '二'] }];
  assert.match(checkParts(l, common).join(), /word list models\/a#b: its name has a "#"/);
  const u = byGoods();
  u.lists['models/unused'][0].values = ['一'];
  assert.match(checkParts(u, common).join(), /models\/unused: part x has fewer than two values/);
});

test("the sources are the values and the words of the lists a good uses, without the interface's words", () => {
  const { values, words } = partSources(byGoods());
  assert.deepEqual(values.texts, {
    'models/exg/a#mianzhao#1': '黑色',
    'models/exg/a#mianzhao#2': '红色',
    'models/ub/b#bao#0': '黑色',
    'models/ub/b#bao#1': '红色',
  });
  assert.deepEqual(Object.keys(values.contexts), Object.keys(values.texts));
  assert.match(values.contexts['models/exg/a#mianzhao#1'], /Value 2 of 3 of the part “护目镜”.*白玉, 小老虎/);
  assert.deepEqual(words.texts, { 书包: '书包', 护目镜: '护目镜', 翅膀: '翅膀' }, 'the words of a list no good uses are left out');
  assert.match(words.contexts['书包'], /翅膀／书包, 书包/);
});

test('a good without a name is called by its number in the context', () => {
  const b = byGoods();
  delete b.goods[14].name;
  assert.match(partSources(b).values.contexts['models/ub/b#bao#0'], /characters: good 14$/);
});

test('buildSources writes both sources and their context, and refuses invalid lists', () => {
  const repo = (b) => new Map([['exg/parts/by-goods.json', JSON.stringify(b)], ['exg/parts/common-words.json', JSON.stringify(common)]]);
  const { files } = buildSources(repo(byGoods()));
  for (const f of ['part-values', 'part-words']) {
    assert.ok(files.has(`i18n/zh-CN/exg/${f}.json`), f);
    assert.ok(files.has(`i18n/context/exg/${f}.json`), f);
  }
  assert.equal(buildSources(new Map()).files.size, 0, 'no word lists, no source');
  const b = byGoods();
  b.goods[7] = { name: 'x', list: 'models/none' };
  assert.throws(() => buildSources(repo(b)), /exg\/parts\/ is not valid: good 7/);
});

test('check-exg-parts reads the files of a checkout', () => {
  const root = mkdtempSync(join(tmpdir(), 'exg-parts-'));
  try {
    assert.deepEqual(checkRoot(root), [], 'no word lists is fine');
    mkdirSync(join(root, 'exg/parts'), { recursive: true });
    writeFileSync(join(root, 'exg/parts/by-goods.json'), JSON.stringify(byGoods()));
    assert.match(checkRoot(root)[0], /common-words\.json is missing/);
    writeFileSync(join(root, 'exg/parts/common-words.json'), JSON.stringify(common));
    assert.deepEqual(checkRoot(root), []);
    writeFileSync(join(root, 'exg/parts/common-words.json'), '{');
    assert.match(checkRoot(root)[0], /not JSON/);
    writeFileSync(join(root, 'exg/parts/common-words.json'), `﻿${JSON.stringify(common)}`);
    assert.match(checkRoot(root)[0], /byte order mark/);
    rmSync(join(root, 'exg/parts/common-words.json'));
    symlinkSync(join(root, 'exg/parts/by-goods.json'), join(root, 'exg/parts/common-words.json'));
    assert.match(checkRoot(root)[0], /must be a regular file, not a link/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
