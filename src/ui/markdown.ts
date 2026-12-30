/** The answers of the models: Markdown and coloured code. Everything is escaped; no HTML of a model gets through */
import {esc, icon} from './dom.ts';
import {tr} from '../shared/words.ts';

const ALIAS: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', rb: 'ruby', rs: 'rust', cs: 'csharp',
  sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', yml: 'yaml', md: 'markdown', 'c++': 'cpp', htm: 'html', text: '', plaintext: '', txt: ''
};
const EXTENSION: Record<string, string> = {
  javascript: 'js', typescript: 'ts', python: 'py', ruby: 'rb', rust: 'rs', csharp: 'cs', bash: 'sh', yaml: 'yml', markdown: 'md', kotlin: 'kt'
};
const KEYWORDS = new Set(('abstract and as async await begin bool boolean break case catch char class const continue declare def default del delete do double echo elif else '
  + 'elseif end enum export extends extern false final finally float fn for foreach from func function global if implements import in include instanceof int interface is lambda let '
  + 'long match mut namespace new nil none None not null or package pass private protected public raise readonly require require_once return self static string struct super switch '
  + 'this throw trait true True False try type typeof undefined unset use using var void while with yield then fi done esac local').split(' '));
const SQL_KEYWORDS = new Set(('add all alter and as asc between by case check column constraint create cross default delete desc distinct drop else end exists foreign from full group '
  + 'having in index inner insert into is join key left like limit not null offset on or order outer primary references returning right select set table then union unique update using '
  + 'values view when where with').split(' '));

/**
 * Colour code for display: comments, strings, numbers, keywords, calls and
 * tags. Returns escaped HTML with .hl-* spans; not a parser, so an unusual
 * construct is at worst left uncoloured.
 */
function highlight(code: string, lang: string): string {
  if (code.length > 60000 || lang === 'markdown') {
    return esc(code);
  }
  const markup = /^(html|xml|svg|vue|svelte)$/.test(lang);
  const hash = /^(python|bash|yaml|ruby|php|perl|toml|ini|dockerfile|makefile|nginx|apache)$/.test(lang);
  const sql = lang === 'sql';
  const slash = !markup && !sql && (!hash || lang === 'php');
  const rules = [
    markup && ['com', /<!--[\s\S]*?(?:-->|$)/],
    (slash || sql) && ['com', /\/\*[\s\S]*?(?:\*\/|$)/],
    slash && ['com', /(?<![:\\])\/\/[^\n]*/],
    hash && ['com', /(?<![$\w{&])#(?!\[)[^\n]*/],
    sql && ['com', /--[^\n]*/],
    markup && ['str', /(?<==)(?:"[^"]*"|'[^']*')/],
    markup && ['kw', /<\/?[A-Za-z][\w:-]*|\/?>/],
    !markup && ['str', /"""[\s\S]*?(?:"""|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n]){0,400}'|`(?:\\[\s\S]|[^`\\])*`?/],
    !markup && ['num', /\b\d[\w.]*\b/],
    !markup && ['word', /[A-Za-z_][\w]*/]
  ].filter(rule => rule !== false) as [string, RegExp][];
  const pattern = new RegExp(rules.map(([, re]) => '(' + re.source + ')').join('|'), 'g');
  let html = '';
  let last = 0;
  for (const m of code.matchAll(pattern)) {
    let kind = rules[m.slice(1).findIndex(g => g !== undefined)][0];
    if (kind === 'word') {
      kind = (sql ? SQL_KEYWORDS.has(m[0].toLowerCase()) : KEYWORDS.has(m[0])) ? 'kw' : (code[m.index + m[0].length] === '(' ? 'fn' : '');
    }
    html += esc(code.slice(last, m.index)) + (kind ? `<span class="hl-${kind}">${esc(m[0])}</span>` : m[0]);
    last = m.index + m[0].length;
  }
  return html + esc(code.slice(last));
}

/**
 * A fenced block with its header: file name or language, copy and download
 * (handled by app.ts). The file name comes from the
 * fence line (```js src/a.js) or from a first-line comment holding only a path.
 */
function codeBlock(info: string, code: string): string {
  const tokens = info.trim().split(/\s+/).filter(Boolean);
  const isPath = (t: string): boolean => /^[\w.@()[\]\\/-]*[\w)\]-]\.[A-Za-z][\w-]{0,11}$/.test(t);
  let file = (info.match(/(?:file(?:name)?|path|title)\s*[:=]\s*["']?([\w.@/\\-]+\.\w+)/i) || [])[1]
    || tokens.map(t => t.replace(/^[A-Za-z+#]+:(?=.)/, '')).find(isPath) || '';
  if (!file) {
    file = (code.split('\n', 1)[0].match(/^\s*(?:\/\/|#|<!--|\/\*|--)\s*([\w.@/-]+\.[a-z][a-z0-9]{0,7})\s*(?:-->|\*\/)?\s*$/i) || [])[1] || '';
  }
  let lang = ((tokens[0] || '').split(':')[0]).toLowerCase();
  if (!/^[a-z][a-z0-9#+-]*$/.test(lang)) {
    lang = file.split('.').pop()!.toLowerCase();
  }
  lang = lang in ALIAS ? ALIAS[lang] : lang;
  const name = file ? file.split(/[\\/]/).pop() : 'code.' + (EXTENSION[lang] || lang || 'txt');
  return `<div class="md-code" data-lang="${esc(lang)}" data-file="${esc(file)}"><div class="md-code-head"><span>${esc(file || lang || 'text')}</span>`
    + `<button type="button" data-md="copy" title="${tr('คัดลอก', 'Copy')}">${icon('copy')}</button>`
    + `<button type="button" data-md="download" data-name="${esc(name)}" title="${tr('บันทึกเป็นไฟล์', 'Save as a file')}">${icon('download')}</button></div>`
    + `<pre><code>${highlight(code, lang)}</code></pre></div>`;
}

/**
 * Markdown as the models write it → safe HTML: headings, lists, tables,
 * quotes, code, links, emphasis. Text is escaped before any tag is added and
 * only http(s)/mailto links become links. A fence still open at the end of the
 * text (an answer being streamed) already shows as a code block.
 */
export function markdown(text: string): string {
  const LIST = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(\S.*)$/;
  const FENCE = /^(\s*)(`{3,}|~{3,})([^`]*)$/;
  const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const indentOf = (line: string): number => line.match(/^\s*/)![0].length;
  const closes = (open: string[], line: string): boolean => new RegExp('^\\s*' + open[2][0] + '{' + open[2].length + ',}\\s*$').test(line);

  const inline = (raw: string): string => {
    const kept: string[] = [];
    const keep = (html: string): string => '\0' + (kept.push(html) - 1) + '\0';
    const link = (url: string): string => `<a href="${url}" target="_blank">`;
    let s = raw.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _ticks, code: string) => keep('<code>' + esc(code.trim()) + '</code>'))
      .replace(/\\([\\`*_{}[\]()#+\-.!|~>])/g, (_, c: string) => keep(esc(c)));
    s = s.replace(/!\[([^\]\n]*)\]\(files\/([0-9a-f]{32}\.(?:png|jpg|gif|webp|svg))\)/g, (_, title: string, name: string) => keep(`<img src="files/${name}" alt="${esc(title)}" title="${esc(title)}" data-do="picture" data-name="${name}">`));
    s = esc(s)
      .replace(/!?\[([^\]\n]*)\]\(\s*((?:https?:\/\/|mailto:)[^\s)\0]+)(?:\s+&quot;[^\n]*?&quot;)?\s*\)/g, (_, label: string, url: string) => keep(link(url)) + (label || url) + keep('</a>'))
      .replace(/(^|[\s(])(https?:\/\/(?:(?!&(?:quot|lt|gt);)[^\s\0])+)/g, (_, before: string, url: string) => {
        const tail = (url.match(/[.,;:!?)\]'*_]+$/) || [''])[0];
        const clean = url.slice(0, url.length - tail.length);
        return before + keep(link(clean) + clean + '</a>') + tail;
      })
      .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
      .replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])/g, '$1<em>$2</em>')
      .replace(/(^|[^\w])_(?=[^\s_])([^_\n]*[^\s_])_(?!\w)/g, '$1<em>$2</em>')
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
      .replace(/\n/g, '<br>');
    return s.replace(/\0(\d+)\0/g, (_, i: number) => kept[i]);
  };

  const cells = (line: string): string[] => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));

  const blocks = (lines: string[]): string => {
    const out: string[] = [];
    let para: string[] = [];
    let i = 0;
    const flush = (): void => {
      if (para.length) {
        out.push('<p>' + inline(para.join('\n')) + '</p>');
        para = [];
      }
    };
    const list = (first: RegExpMatchArray): void => {
      const base = first[1].length;
      const ordered = /\d/.test(first[2]);
      const items: string[][] = [];
      let m: RegExpMatchArray | null = first;
      while (m) {
        const content = m[1].length + m[2].length + Math.min(m[3].length, 4);
        const belongs = Math.min(content, base + 2);
        const item = [m[4]];
        let open = m[4].match(FENCE);
        for (i++; i < lines.length; i++) {
          const line = lines[i];
          const own = line.slice(Math.min(indentOf(line), content));
          if (open) {
            open = closes(open, line) ? null : open;
          } else if (!line.trim()) {
            const next = lines.slice(i).find(l => l.trim());
            if (!next || indentOf(next) < belongs) break;
          } else if (indentOf(line) >= belongs) {
            open = own.match(FENCE);
          } else if (LIST.test(line) || FENCE.test(line) || HEADING.test(line) || /^\s*>/.test(line)) {
            break;
          }
          item.push(own);
        }
        items.push(item);
        let next = i;
        while (next < lines.length && !lines[next].trim()) next++;
        m = next < lines.length ? lines[next].match(LIST) : null;
        if (m && Math.abs(m[1].length - base) < 2 && /\d/.test(m[2]) === ordered) {
          i = next;
        } else {
          m = null;
        }
      }
      const start = ordered ? parseInt(first[2], 10) : 1;
      out.push(`<${ordered ? 'ol' : 'ul'}${start !== 1 ? ` start="${start}"` : ''}>`
        + items.map(item => '<li>' + blocks(item).replace(/^<p>([\s\S]*?)<\/p>/, '$1').replace(/^\[( |x|X)\]\s/, (_, x: string) => (x === ' ' ? '☐ ' : '☑ ')) + '</li>').join('')
        + (ordered ? '</ol>' : '</ul>'));
    };

    while (i < lines.length) {
      const line = lines[i];
      let m = line.match(FENCE);
      if (m) {
        flush();
        const code: string[] = [];
        for (i++; i < lines.length && !closes(m!, lines[i]); i++) {
          code.push(lines[i].slice(Math.min(indentOf(lines[i]), m![1].length)));
        }
        i++;
        out.push(codeBlock(m[3], code.join('\n').replace(/\s+$/, '')));
      } else if (!line.trim()) {
        flush();
        i++;
      } else if ((m = line.match(HEADING))) {
        flush();
        out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`);
        i++;
      } else if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
        flush();
        out.push('<hr>');
        i++;
      } else if (/^ {0,3}>/.test(line)) {
        flush();
        const quote: string[] = [];
        for (; i < lines.length && /^ {0,3}>/.test(lines[i]); i++) {
          quote.push(lines[i].replace(/^ {0,3}> ?/, ''));
        }
        out.push('<blockquote>' + blocks(quote) + '</blockquote>');
      } else if (line.includes('|') && (lines[i + 1] || '').includes('|') && TABLE_RULE.test(lines[i + 1])) {
        flush();
        const align = cells(lines[i + 1]).map(c => (/^:.*:$/.test(c) ? 'center' : (/:$/.test(c) ? 'right' : '')));
        const row = (tag: string, l: string): string => '<tr>' + cells(l).map((c, n) => `<${tag}${align[n] ? ` class="${align[n]}"` : ''}>${inline(c)}</${tag}>`).join('') + '</tr>';
        const head = row('th', line);
        const body: string[] = [];
        for (i += 2; i < lines.length && lines[i].includes('|'); i++) {
          body.push(row('td', lines[i]));
        }
        out.push(`<div class="md-table"><table><thead>${head}</thead><tbody>${body.join('')}</tbody></table></div>`);
      } else if ((m = line.match(LIST))) {
        flush();
        list(m);
      } else {
        para.push(line.trim());
        i++;
      }
    }
    flush();
    return out.join('');
  };

  return blocks(text.replace(/\r\n?/g, '\n').replace(/\0/g, '').split('\n'));
}
