// The checks of EXG's part word lists (exg/parts/, published by the pack tool): the rules tools/lib/exg-parts.mjs keeps,
// which are the ones the frontend's build reads them by.
//
//   node tools/check-exg-parts.mjs   exits 1 and prints one line per problem; no word lists is not a problem
//
// Neither file present means there are no word lists yet, so a build that reads them must not be given this repository
// (the frontend's NERV_TRANSLATIONS_DIR) either: it fails when the files are missing, and this check does not.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkParts } from './lib/exg-parts.mjs';

const FILES = ['exg/parts/by-goods.json', 'exg/parts/common-words.json'];

/** @returns {string[]} one message per problem */
export function checkRoot(root) {
  const present = FILES.filter((f) => existsSync(join(root, f)));
  if (present.length === 0) return [];
  if (present.length < FILES.length) return [`${FILES.find((f) => !present.includes(f))} is missing: the two files go together`];
  const read = [];
  for (const f of FILES) {
    if (!lstatSync(join(root, f)).isFile()) return [`${f} must be a regular file, not a link`];
    const raw = readFileSync(join(root, f));
    if (raw.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))) return [`${f} starts with a byte order mark`];
    try {
      read.push(JSON.parse(raw.toString('utf8')));
    } catch (e) {
      return [`${f} is not JSON: ${e.message}`];
    }
  }
  return checkParts(read[0], read[1]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const problems = checkRoot(root);
  for (const p of problems) console.error(`::error file=exg/parts::${p}`);
  if (problems.length) process.exit(1);
  console.log('The EXG part word lists are as the build reads them.');
}
