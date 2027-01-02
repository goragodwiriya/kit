/**
 * Preview of a page or drawing in an answer. The code comes from a model: it
 * runs in a sandboxed frame with an origin and a policy of its own (preview: in
 * main.ts), so it reaches neither this program nor another server.
 */
const codeOf = (block: HTMLElement): string => block.querySelector('code')!.textContent;

/** What a code block shows in a browser: 'html', 'svg' or '' for nothing. */
export function previewKind(block: HTMLElement): 'html' | 'svg' | '' {
  const lang = block.dataset.lang;
  const code = codeOf(block);
  if (!/^(html|svg|xml|)$/.test(lang!) || /<\?(?:php|=)/.test(code)) {
    return '';
  }
  const start = code.slice(0, 4000).replace(/<!--[\s\S]*?-->/g, '').trim();
  if (/^(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(start)) {
    return 'svg';
  }
  return lang === 'html' || /^<(?:!doctype html|html)[\s>]/i.test(start) ? 'html' : '';
}

/**
 * Runs first inside the frame (sent there as source text, so it must not use
 * anything from this file). Such a frame has no storage and its links lead
 * away from the page, so both get a stand-in; errors are told to the panel.
 */
function runtime() {
  const host = parent;
  const say = (kind: string, text: unknown) => host.postMessage({preview: kind, text: String(text).slice(0, 300)}, '*');
  const store: Record<string, unknown> = {
    getItem(k: string) {return Object.hasOwn(this, k) ? this[k] : null;},
    setItem(k: string, v: unknown) {this[k] = String(v);},
    removeItem(k: string) {delete this[k];},
    clear() {Object.keys(this).forEach(k => delete this[k]);},
    key(i: number) {return Object.keys(this)[i] ?? null;},
    get length() {return Object.keys(this).length;}
  };
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, name, {value: Object.create(store)});
  }
  window.addEventListener('error', e => {
    if (e.message) {
      say('error', e.message);
    } else {
      const el = e.target as HTMLScriptElement & HTMLLinkElement;
      const from = el.src || el.href;
      if (/^(script|link|img)$/.test(el.localName)) say(/^preview:/.test(from) ? 'missing' : 'load', from.replace(/^preview:\/\/[^/]*\//, ''));
    }
  }, true);
  window.addEventListener('unhandledrejection', e => say('error', (e.reason && e.reason.message) || e.reason));
  window.addEventListener('securitypolicyviolation', e => say('blocked', e.blockedURI));
  window.addEventListener('click', e => {
    const el = e.target as Element;
    const a = el.closest && el.closest('a[href]');
    const href = a ? a.getAttribute('href')!.trim() : '';
    if (!a || e.defaultPrevented || /^javascript:/i.test(href)) return;
    e.preventDefault();
    if (href === '' || href[0] === '#') {
      const id = decodeURIComponent(href.slice(1));
      (document.getElementById(id) || document.documentElement).scrollIntoView();
    } else {
      say('link', href);
    }
  });
}

/** The latest of the code blocks that holds the file a page refers to. */
export function previewFile(ref: string, blocks: HTMLElement[]): HTMLElement | undefined {
  const clean = (path: string): string => path.replace(/[?#].*$/, '').replace(/\\/g, '/').replace(/^(?:\.{0,2}\/)+/, '').toLowerCase();
  const want = clean(ref);
  return blocks.filter(b => {
    const have = clean(b.dataset.file!);
    return want && have && (have === want || have.endsWith('/' + want) || want.endsWith('/' + have));
  }).pop();
}

/**
 * One self-contained document out of a page and the stylesheets, scripts and
 * drawings it refers to, taken from the code blocks given (oldest first).
 */
export function previewBuild(target: HTMLElement, blocks: HTMLElement[]): {html: string; used: HTMLElement[]; missing: string[]} {
  const types: Record<string, string> = {css: 'text/css', javascript: 'text/javascript', svg: 'image/svg+xml', xml: 'image/svg+xml'};
  const asset = (block: HTMLElement): string => `data:${types[block.dataset.lang!]};charset=utf-8,` + encodeURIComponent(codeOf(block));
  const svg = previewKind(target) === 'svg';
  const doc = new DOMParser().parseFromString(svg
    ? '<style>body{margin:0;min-height:100vh;display:grid;place-items:center}svg{max-width:100%;max-height:100vh}svg:not([width]){width:90vmin}</style>' + codeOf(target)
    : codeOf(target), 'text/html');
  const used = [target];
  let missing: {ref: string; lang: string}[] = [];
  for (const el of doc.querySelectorAll<HTMLElement>('link[href], script[src], img[src]')) {
    const attr = el.localName === 'link' ? 'href' : 'src';
    const ref = el.getAttribute(attr)!.trim();
    if (el.localName === 'img' && /^(file:|[a-z]:[\\/])/i.test(ref)) { // a picture of this computer: main.ts knows it by its name
      el.setAttribute(attr, '/' + ref.split(/[\\/]/).pop());
    } else if (ref.startsWith('//')) {
      el.setAttribute(attr, 'https:' + ref);
    } else if (!/^[a-z][a-z\d+.-]*:/i.test(ref)) {
      const block = previewFile(ref, blocks);
      if (block && types[block.dataset.lang!]) {
        el.setAttribute(attr, asset(block));
        el.removeAttribute('integrity');
        used.push(block);
      } else if (el.localName === 'script' || (el.localName === 'link' && (el as HTMLLinkElement).relList.contains('stylesheet'))) {
        missing.push({ref, lang: el.localName === 'script' ? 'javascript' : 'css'});
        el.remove();
      }
    }
  }
  // Models do not always name the files: such a stylesheet or script belongs to the page of its own answer.
  const answer = target.closest('.msg');
  for (const lang of svg ? [] : ['css', 'javascript']) {
    const loose = blocks.filter(b => b.dataset.lang === lang && !b.dataset.file && b.closest('.msg') === answer);
    const wanted = missing.some(m => m.lang === lang) || !doc.querySelector(lang === 'css' ? 'link[rel~="stylesheet"], style' : 'script');
    if (loose.length && wanted) {
      missing = missing.filter(m => m.lang !== lang);
      for (const block of loose) {
        if (lang === 'css') {
          const el = doc.createElement('link');
          el.rel = 'stylesheet';
          el.href = asset(block);
          doc.head.append(el);
        } else {
          const el = doc.createElement('script');
          el.src = asset(block);
          doc.body.append(el);
        }
        used.push(block);
      }
    }
  }
  // The runtime comes before everything the model wrote; the parser puts it in <head>.
  return {
    html: `<!DOCTYPE html><script>(${runtime})()</script>${doc.documentElement.outerHTML}`,
    used: [...new Set(used)],
    missing: missing.map(m => m.ref)
  };
}
