/**
 * Every text for the person, in Thai and in English side by side: neither can be forgotten. The page gets its
 * language from the program; the program, from the settings or from the computer.
 */
export type Language = 'th' | 'en';

const page = (globalThis as {document?: {documentElement: {lang: string}}}).document?.documentElement.lang;
let now: Language = page === 'en' ? 'en' : 'th';

export const tr = (th: string, en: string): string => (now === 'th' ? th : en);
export const language = (): Language => now;
export const speak = (next: Language): void => {
  now = next;
};
/** Those of the computer, the most wanted first: Thai for who has it, English for everybody else */
export const languageOf = (wanted: string[]): Language => (/^th\b/i.test(wanted[0] || '') ? 'th' : 'en');
/** A page with its texts as {{ไทย|English}} */
export const spoken = (html: string): string => html.replace(/\{\{([^{}|]*)\|([^{}|]*)\}\}/g, (_, th, en) => tr(th, en));
/** For dates: 30 ธ.ค. and 30 Dec */
export const locale = (): string => (now === 'th' ? 'th-TH' : 'en-GB');
/** English: 1 file, 2 files */
export const many = (n: number, one: string, more = one + 's'): string => `${n} ${n === 1 ? one : more}`;
