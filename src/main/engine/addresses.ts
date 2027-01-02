/**
 * Which pages of the web the AI opens without asking. An address can carry something away: a page or a
 * file may tell the AI to open https://…/?what=it-has-read. So an address counts as harmless when it was
 * there before the AI could put something into it: the person wrote it, a search found it, or a page that
 * was opened links to it. All others are asked about, but those of websites that are known or allowed.
 */

/** Documentation and packages. Nobody who writes a page there sees what others ask for */
const KNOWN = ['developer.mozilla.org', 'web.dev', 'caniuse.com', 'w3.org', 'html.spec.whatwg.org', 'wikipedia.org', 'stackoverflow.com', 'github.com', 'docs.github.com', 'raw.githubusercontent.com', 'npmjs.com', 'packagist.org', 'getcomposer.org', 'pypi.org',
  'nodejs.org', 'php.net', 'docs.python.org', 'typescriptlang.org', 'go.dev', 'pkg.go.dev', 'doc.rust-lang.org', 'docs.rs', 'learn.microsoft.com', 'electronjs.org', 'mariadb.com', 'dev.mysql.com', 'postgresql.org', 'sqlite.org', 'redis.io', 'docs.docker.com', 'nginx.org', 'httpd.apache.org',
  'react.dev', 'vuejs.org', 'svelte.dev', 'angular.dev', 'nextjs.org', 'vite.dev', 'laravel.com', 'symfony.com', 'djangoproject.com', 'tailwindcss.com', 'getbootstrap.com', 'api.jquery.com', 'playwright.dev', 'eslint.org', 'git-scm.com', 'openrouter.ai', 'platform.claude.com', 'code.claude.com', 'modelcontextprotocol.io'];
/** Names of files that could also be a website */
const FILES = /\.(md|sh|py|rs|pl|cc|so|ps|zip|mov|app|java|cs|tf)$/i;
const MAX_KEPT = 20_000;

const bare = (host: string): string => host.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
const parsed = (address: string): URL | null => {
  const url = URL.parse(/^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : `https://${address}`);
  return url && /^https?:$/.test(url.protocol) ? url : null;
};
/** '' when it says more than where the page is */
const keyOf = (url: URL): string => (url.username || url.password ? '' : bare(url.host) + url.pathname.replace(/\/+$/, '') + url.search);
export const hostOf = (address: string): string => bare(parsed(address)?.hostname || '');
const suits = (site: string, host: string): boolean => {
  const own = bare(site.replace(/^\*\./, ''));
  return host === own || host.endsWith('.' + own);
};

/** Addresses in something that was written, with and without https:// */
export const addressesIn = (text: string): string[] => {
  const whole = text.match(/https?:\/\/[^\s<>"'`\\]+/gi) || [];
  const names = (text.replace(/https?:\/\/[^\s<>"'`\\]+/gi, ' ').match(/(?<![\w@./\\-])(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}(?![\w.-])(?:\/[^\s<>"'`\\]*)?/gi) || []).filter(name => !FILES.test(name));
  // Where it ends is not always clear: a full stop, a bracket, or Thai right behind it
  return [...whole, ...names].flatMap(a => [a, a.replace(/[)\]}.,;:!?*|]+$/, ''), a.replace(/[\u0E00-\u0E7F].*$/, '').replace(/[)\]}.,;:!?*|]+$/, '')]);
};

export class Addresses {
  private readonly given = new Set<string>();

  add(addresses: string[]): void {
    for (const address of addresses) {
      const url = parsed(address);
      const key = url && keyOf(url);
      if (key && this.given.size < MAX_KEPT) this.given.add(key);
    }
  }

  /** sites: those that the person allows, such as example.com or *.example.com; both mean all of it */
  opens(address: string, sites: string[]): boolean {
    const url = parsed(address);
    if (!url) return true; // the tool itself says what is wrong with it
    const key = keyOf(url);
    return !!key && (this.given.has(key) || [...KNOWN, ...sites].some(site => suits(site, bare(url.hostname))));
  }
}
