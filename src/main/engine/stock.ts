/** The pictures that come with Kit (pictures/): samples that may be used in any project */
import fs from 'node:fs';
import path from 'node:path';

interface Picture {
  id: string;
  title: string;
  title_en?: string;
  tags: string[];
  width: number;
  height: number;
}
interface Catalog {
  categories: Record<string, string>;
  images: Picture[];
}

const MANY = 24;
/** Thai is written without spaces: ร้านกาแฟ also finds what has only กาแฟ in its title */
const thai = new Intl.Segmenter('th', {granularity: 'word'});
const piecesOf = (word: string): string[] => [...thai.segment(word)].map(s => s.segment).filter(s => s.length > 1 && s !== word);

export class Stock {
  private readonly folder: string;
  private read: Catalog | null = null;

  constructor(folder: string) {
    this.folder = folder;
  }

  private get catalog(): Catalog {
    return this.read ||= JSON.parse(fs.readFileSync(path.join(this.folder, 'catalog.json'), 'utf8'));
  }

  /** For the description of the tool */
  get categories(): string[] {
    return Object.keys(this.catalog.categories);
  }

  file(id: string, small = false): string {
    return path.join(this.folder, small ? 'thumbs' : 'images', id + '.webp');
  }

  /** Those that have most of the words, in Thai or English */
  find(text: string, category: string): {hits: Picture[]; more: number} {
    const words = text.toLowerCase().split(/[\s,/|]+/).filter(w => w.length > 1).map(whole => ({whole, pieces: piecesOf(whole)}));
    const {images, categories} = this.catalog;
    const scored = images.filter(p => !category || p.tags.includes(category)).map(p => {
      const name = `${p.id.replace(/-/g, ' ')} ${p.title} ${p.title_en || ''}`.toLowerCase();
      const about = p.tags.map(t => `${t} ${categories[t]}`).join(' ').toLowerCase();
      return {p, score: words.reduce((sum, w) => sum + (name.includes(w.whole) ? 4 : about.includes(w.whole) ? 1 : 0) + w.pieces.reduce((n, piece) => n + (name.includes(piece) ? 2 : 0), 0), 0)};
    }).filter(s => !words.length || s.score).sort((a, b) => b.score - a.score);
    return {hits: scored.slice(0, MANY).map(s => s.p), more: Math.max(0, scored.length - MANY)};
  }

  /** What the AI is told */
  tell(text: string, category: string): string {
    const {hits, more} = this.find(text, category);
    const {categories, images} = this.catalog;
    if (!hits.length) {
      return `No picture for that. Try other words, Thai or English, or list a category: ${Object.entries(categories).map(([id, name]) => `${id} (${name}, ${images.filter(p => p.tags.includes(id)).length})`).join(', ')}`;
    }
    return hits.map(p => `${this.file(p.id)} | ${p.width}x${p.height} | ${p.title}${p.title_en ? ` / ${p.title_en}` : ''} | ${p.tags.join(', ')}`).join('\n') + (more ? `\n(${more} more: use narrower words)` : '');
  }
}
