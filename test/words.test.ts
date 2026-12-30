/** Every text for the person is there in Thai and in English */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {parser} from '@lezer/javascript';
import {language, languageOf, many, speak, spoken, tr} from '../src/shared/words.ts';

const root = path.join(import.meta.dirname, '../src');
const THAI = /[\u0e00-\u0e7f]/;
/** Thai that is no text of a screen: samples, characters of a font, and the name of the language */
const OTHERWISE: Record<string, RegExp> = {
  'main/documents.ts': /^'กขคงจ/,
  'main/engine/ownTools.ts': /^'Words that say what the picture shows, Thai or English/,
  'ui/pdf.ts': /^'ฐิ/,
  'ui/settings.ts': /^'ไทย'$/,
  'ui/app.ts': /^'(ภาษาไทย|ให้ reviewer .*)'$/
};

test('texts in the code: tr(Thai, English), and none is made before the language is known', () => {
  const wrong: string[] = [];
  let pairs = 0;
  for (const file of fs.readdirSync(root, {recursive: true, encoding: 'utf8'}).map(f => f.replaceAll('\\', '/')).filter(f => f.endsWith('.ts') && f !== 'shared/words.ts').sort()) {
    const code = fs.readFileSync(path.join(root, file), 'utf8');
    const at = (from: number): string => `src/${file}:${code.slice(0, from).split('\n').length}`;
    const calls: {from: number; to: number}[] = []; // the first texts of tr(): Thai belongs in them
    const walk = (node: ReturnType<ReturnType<typeof parser.parse>['cursor']>['node'], inside: boolean): void => {
      if (node.name === 'CallExpression' && node.firstChild!.name === 'VariableName' && code.slice(node.firstChild!.from, node.firstChild!.to) === 'tr') {
        const [, th, , en] = childrenOf(node.lastChild!);
        if (code.slice(th.from, th.to) === '...') return; // a pair with a name
        if (!en || en.name === ')') {
          wrong.push(`${at(node.from)} one text`);
          return;
        }
        pairs++;
        if (!inside && file.startsWith('main/')) wrong.push(`${at(node.from)} made when the program starts`);
        if (THAI.test(code.slice(en.from, en.to))) wrong.push(`${at(en.from)} Thai in the English text`);
        if (!THAI.test(code.slice(th.from, th.to)) && !code.slice(th.from, th.to).includes('…')) wrong.push(`${at(th.from)} no Thai in the Thai text: ${code.slice(th.from, th.to)}`);
        calls.push({from: th.from, to: th.to});
        for (const n of [th, en]) walk(n, inside);
        return;
      }
      if (/^(String|TemplateString|JSXText|RegExp)$/.test(node.name) && THAI.test(code.slice(node.from, node.to)) && !calls.some(c => c.from <= node.from && node.to <= c.to)) {
        const text = code.slice(node.from, node.to);
        // Of a template only its own words count: what is in ${} is looked at by itself
        const own = node.name === 'TemplateString' ? childrenOf(node).filter(n => n.name === 'Interpolation').reduceRight((t, n) => t.slice(0, n.from - node.from) + t.slice(n.to - node.from), text) : text;
        if (THAI.test(own) && !OTHERWISE[file]?.test(own)) wrong.push(`${at(node.from)} only in Thai: ${own.slice(0, 60)}`);
      }
      const deeper = inside || /^(ArrowFunction|FunctionDeclaration|FunctionExpression|MethodDeclaration)$/.test(node.name);
      for (const child of childrenOf(node)) walk(child, deeper);
    };
    walk(parser.configure({dialect: 'ts'}).parse(code).topNode, false);
  }
  assert.deepEqual(wrong, []);
  assert.ok(pairs > 400, String(pairs)); // so that a parser that finds nothing is noticed
});

const childrenOf = (node: ReturnType<ReturnType<typeof parser.parse>['cursor']>['node']): typeof node[] => {
  const list = [];
  for (let child = node.firstChild; child; child = child.nextSibling) list.push(child);
  return list;
};

test('texts of the page', () => {
  const html = fs.readFileSync(path.join(root, 'ui/index.html'), 'utf8');
  const pairs = [...html.matchAll(/\{\{([^{}|]*)\|([^{}|]*)\}\}/g)];
  assert.ok(pairs.length > 30);
  for (const [pair, th, en] of pairs) assert.ok(en.trim() && !THAI.test(en) && (THAI.test(th) || th === 'th'), pair);
  assert.doesNotMatch(html.replace(/\{\{[^}]*\}\}/g, ''), THAI);
  speak('en');
  assert.match(spoken(html), /<html lang="en">[^]*title="Settings \(Ctrl\+,\)"/);
  assert.doesNotMatch(spoken(html), /\{\{|[\u0e00-\u0e7f]/);
  speak('th');
  assert.match(spoken(html), /<html lang="th">[^]*title="ตั้งค่า \(Ctrl\+,\)"/);
});

test('the language of the computer, and English plurals', () => {
  assert.deepEqual([['th-TH', 'en'], ['th'], ['en-US', 'th'], ['de-DE'], []].map(languageOf), ['th', 'th', 'en', 'en', 'en']);
  assert.equal(language(), 'th');
  assert.equal(tr('ก', 'a'), 'ก');
  assert.deepEqual([many(1, 'file'), many(2, 'file'), many(0, 'file'), many(3, 'branch', 'branches')], ['1 file', '2 files', '0 files', '3 branches']);
});
