// What the approval bot (tools/auto-approve.mjs) may approve and how strict its checks are. Everything a maintainer is
// likely to want to change is here; the code reads nothing else. tools/test/auto-approve.test.mjs checks that this file
// stays inside what the maintainer allowed: English, Japanese and Korean only, never Traditional Chinese.

export const CONFIG = {
  // The languages the bot approves in. Traditional Chinese (zh-TW) is not here and the code refuses it: its translations
  // are OpenCC's conversion until the proofreader approves them, and only a person approves those.
  languages: ['en', 'ja', 'ko'],

  // The kinds of file (tools/lib/groups.mjs) whose AI drafts the bot may approve. i18n 功能 8: “界面文字逐条审定；EXG 的
  // 内容过检查、抽查后成批审定”. Interface text, which the maintainer approves one by one, is left out: that is the
  // `reminders` file today, and the interface and EXG files when they join the project (add the EXG ones here, not the
  // interface one). `hant-phrases` is Traditional Chinese only.
  groups: ['names-servers', 'server-labels', 'map-tags', 'names-maps'],

  // Only a translation the translation project's AI wrote is a draft the bot may approve. A suggestion a person made, or
  // an AI draft a person then changed, is that person's and is left for a maintainer.
  draftProviders: ['ai'],

  // A run approves at most this many translations, and stops after this many failed approval requests (a revoked token or
  // a project in trouble would otherwise fail the same way for every string).
  maxApprovalsPerRun: 500,
  maxApprovalErrors: 5,

  // Length: the width of the translation against the width of the source, both measured in columns: a Chinese, Japanese
  // or Korean character is two columns, anything else one, and a variable counts as one column so that its value, which
  // is the same in both, does not matter.
  //
  // Why the multiples: Simplified Chinese is the densest of the five languages. The same sentence runs about 1.5 to 2.5
  // times as wide in English once the characters are counted by column, and about 1.3 to 2 times as wide in Japanese
  // and Korean, which write one Chinese character as one or two characters of their own. A translation wider than the
  // limit has usually been padded with an explanation or the model's remarks, or has repeated itself; one narrower than
  // the minimum has usually dropped part of the text.
  //   - en 3: above the usual 2.5 by a margin that still stops a text twice as long as it needs to be.
  //   - ja and ko 2.5: above their usual 2 by the same margin.
  // `slack` is added to the source's width before the multiple is applied to short texts: a two-character word, which
  // may be a two-word phrase in English, would otherwise be held to six columns. `minRatio` applies only when the source
  // is at least `minSourceWidth` columns wide, because a one-word source can be a one-word translation of any width.
  length: {
    maxRatio: { en: 3, ja: 2.5, ko: 2.5 },
    slack: 16,
    minRatio: 0.25,
    minSourceWidth: 16,
  },

  // The glossary crowdin/glossary.csv: when the source holds a term, the translation holds the term's form in its
  // language. A term the glossary marks “interface text only” (the word for a server, which server names leave out) is
  // required only in the files of `interfaceGroups`.
  glossary: {
    path: 'crowdin/glossary.csv',
    interfaceOnlyTerms: ['服务器'],
    interfaceGroups: ['reminders'],
  },

  // Reading from the translation project is retried this many times after a network error, a 429 or a 5xx, waiting
  // `baseDelayMs`, then twice that, and so on (or what Retry-After says). An approval request is never retried.
  readRetries: 3,
  baseDelayMs: 1000,

  // The summary lists at most this many strings that did not pass; the counts are always complete.
  summaryProblemLimit: 100,
};
