/** The editor of the project's files. Loaded when the first file is opened */
import {defaultKeymap, history, historyKeymap, indentWithTab} from '@codemirror/commands';
import {css} from '@codemirror/lang-css';
import {html} from '@codemirror/lang-html';
import {javascript} from '@codemirror/lang-javascript';
import {json} from '@codemirror/lang-json';
import {markdown} from '@codemirror/lang-markdown';
import {php} from '@codemirror/lang-php';
import {python} from '@codemirror/lang-python';
import {sql} from '@codemirror/lang-sql';
import {xml} from '@codemirror/lang-xml';
import {yaml} from '@codemirror/lang-yaml';
import {HighlightStyle, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting} from '@codemirror/language';
import {highlightSelectionMatches, search, searchKeymap} from '@codemirror/search';
import {EditorState, type Extension} from '@codemirror/state';
import {EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers} from '@codemirror/view';
import {tags as t} from '@lezer/highlight';
import {tr} from '../shared/words.ts';

const script = (o: {typescript?: boolean; jsx?: boolean} = {}) => (): Extension => javascript(o);
const LANGUAGES: Record<string, () => Extension> = {
  php, css, scss: css, html, htm: html, vue: html, json, sql, md: markdown, py: python, xml, svg: xml, yml: yaml, yaml,
  js: script({jsx: true}), mjs: script(), cjs: script(), jsx: script({jsx: true}), ts: script({typescript: true}), mts: script({typescript: true}), tsx: script({typescript: true, jsx: true})
};
const color = (light: string, dark: string): {color: string} => ({color: `light-dark(${light}, ${dark})`});
const COLORS = HighlightStyle.define([
  {tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword], ...color('#a3297a', '#f49ac1')},
  {tag: [t.string, t.special(t.string), t.attributeValue], ...color('#0a7d55', '#7ddba6')},
  {tag: [t.number, t.bool, t.null, t.atom, t.unit, t.color], ...color('#a05a00', '#ffc861')},
  {tag: [t.comment, t.meta], ...color('#5b7178', '#93a7ae')},
  {tag: [t.function(t.variableName), t.function(t.propertyName), t.tagName, t.heading], ...color('#0b5fa5', '#82c4ff')},
  {tag: [t.className, t.typeName, t.namespace], ...color('#0b7285', '#58bccd')},
  {tag: [t.propertyName, t.attributeName], ...color('#5a4a9c', '#c3b6ff')},
  {tag: t.heading, fontWeight: 'bold'},
  {tag: t.link, textDecoration: 'underline'}
]);
const LOOK = EditorView.theme({
  '&': {height: '100%', backgroundColor: 'var(--back)', color: 'var(--text)', fontSize: '.82rem'},
  '&.cm-focused': {outline: 'none'},
  '.cm-scroller': {fontFamily: 'var(--mono)', lineHeight: '1.6'},
  '.cm-gutters': {backgroundColor: 'var(--back)', color: 'var(--muted)', border: 'none'},
  '.cm-activeLine, .cm-activeLineGutter': {backgroundColor: 'var(--hover)'},
  '.cm-cursor': {borderLeftColor: 'var(--text)'},
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {backgroundColor: 'color-mix(in srgb, var(--main) 35%, transparent)'},
  '.cm-panels': {backgroundColor: 'var(--side)', color: 'var(--text)', borderColor: 'var(--line)'},
  '.cm-searchMatch': {backgroundColor: 'color-mix(in srgb, var(--warn) 35%, transparent)'}
});
const THAI = EditorState.phrases.of({
  Find: tr('ค้นหา', 'Find'), Replace: tr('แทนที่ด้วย', 'Replace with'), next: tr('ถัดไป', 'Next'), previous: tr('ก่อนหน้า', 'Previous'), all: tr('ทั้งหมด', 'All'), 'match case': tr('ตรงตัวพิมพ์', 'Match case'), 'by word': tr('ทั้งคำ', 'Whole words'), regexp: 'regexp',
  replace: tr('แทนที่', 'Replace'), 'replace all': tr('แทนที่ทั้งหมด', 'Replace all'), close: tr('ปิด', 'Close'), 'Go to line': tr('ไปบรรทัด', 'Go to line'), go: tr('ไป', 'Go')
});

/** The file keeps its line ends, also when they are mixed */
const lineEnd = (text: string): string => (text.includes('\r\n') && !/(^|[^\r])\n/.test(text) ? '\r\n' : '\n');
/** As the file indents, else with 4 spaces */
const indentOf = (text: string): string => (/^\t/m.test(text) ? '\t' : /^( {2}| {4})\S/m.exec(text)?.[1] || '    ');

export class Editor {
  private readonly view: EditorView;
  private readonly changed: () => void;
  private readonly save: () => void;

  constructor(parent: HTMLElement, o: {changed: () => void; save: () => void}) {
    this.view = new EditorView({parent});
    this.changed = o.changed;
    this.save = o.save;
  }

  /** A file as the editor holds it, with its history */
  make(file: string, text: string): EditorState {
    const language = LANGUAGES[file.split('.').pop()!.toLowerCase()];
    return EditorState.create({doc: text, extensions: [
      EditorState.lineSeparator.of(lineEnd(text)), indentUnit.of(indentOf(text)), EditorState.tabSize.of(4), lineNumbers(), highlightActiveLineGutter(), history(), drawSelection(), indentOnInput(),
      bracketMatching(), highlightActiveLine(), highlightSelectionMatches(), search({top: true}), THAI, LOOK, syntaxHighlighting(COLORS), language ? language() : [],
      keymap.of([{key: 'Mod-s', run: () => (this.save(), true)}, indentWithTab, ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
      EditorView.updateListener.of(update => update.docChanged && this.changed())
    ]});
  }

  show(state: EditorState): void {
    this.view.setState(state);
  }

  get state(): EditorState {
    return this.view.state;
  }

  focus(): void {
    this.view.focus();
  }

  /** Bring in what the file holds now; the place of the reader and the history stay */
  replace(text: string): void {
    const insert = this.view.state.toText(text);
    const old = this.view.state.doc.toString();
    const fresh = insert.toString();
    const most = Math.min(old.length, fresh.length);
    let start = 0;
    while (start < most && old[start] === fresh[start]) start++;
    let end = 0;
    while (end < most - start && old[old.length - 1 - end] === fresh[fresh.length - 1 - end]) end++;
    this.view.dispatch({changes: {from: start, to: old.length - end, insert: insert.slice(start, fresh.length - end)}});
  }

  text(state = this.view.state): string {
    return state.sliceDoc();
  }

  /** What is selected and its first and last line, null when nothing is */
  get selection(): {text: string; from: number; to: number} | null {
    const {state} = this.view;
    const {from, to, empty} = state.selection.main;
    return empty ? null : {text: state.sliceDoc(from, to), from: state.doc.lineAt(from).number, to: state.doc.lineAt(to).number};
  }
}
