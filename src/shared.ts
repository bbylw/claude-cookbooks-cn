import { CATEGORY_ZH, RECIPES, UPSTREAM } from './data.ts';
import translationsIndex from './translations-index.json' with { type: 'json' };

export { CATEGORY_ZH, RECIPES, UPSTREAM };
export type Recipe = (typeof RECIPES)[number];

export const REPO = UPSTREAM;

type Translation = { title: string; desc: string; slug: string };
export const TRANSLATIONS: Record<string, Translation> = translationsIndex;

/** Map upstream path -> translation stem key (path without suffix, '/' -> '__'). */
export function stemFor(path: string): string {
  return path.replace(/\.ipynb$/, '').split('/').join('__');
}

export function translationFor(path: string): Translation | undefined {
  return TRANSLATIONS[stemFor(path)];
}

/** Chinese title if translated, else upstream English title. */
export function displayTitle(r: Recipe): string {
  const t = translationFor(r.path);
  return t?.title || r.title;
}

/** Chinese description if translated, else upstream description. */
export function displayDesc(r: Recipe): string {
  const t = translationFor(r.path);
  return t?.desc || r.description;
}

/** Link to the local Chinese full-text page when translated, else GitHub. */
export function docHref(r: Recipe): string {
  const t = translationFor(r.path);
  return t ? `./docs/${t.slug}/` : recipeUrl(r.path);
}

export function hasTranslation(r: Recipe): boolean {
  return translationFor(r.path) != null;
}

const counts = new Map<string, number>();
for (const r of RECIPES) for (const c of r.categories) counts.set(c, (counts.get(c) ?? 0) + 1);

/** Categories sorted by recipe count, descending. */
export const cats: [string, number][] = [...counts.entries()].sort((a, b) => b[1] - a[1]);

export const REGISTRY_INDEX = new Map(RECIPES.map((r, i) => [r.path, i + 1] as const));

/** Searchable text per recipe: Chinese + English titles/descriptions, path, and category names in English and Chinese. */
export const SEARCH_TEXT: string[] = RECIPES.map((r) => {
  const t = translationFor(r.path);
  return [
    r.title,
    r.description,
    t?.title ?? '',
    t?.desc ?? '',
    r.path,
    ...r.categories.flatMap((c) => [c, CATEGORY_ZH[c] ?? c]),
  ]
    .join(' ')
    .toLowerCase();
});

export function esc(s: string) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function recipeUrl(path: string) {
  return `${REPO}/blob/main/${path.split('/').map(encodeURIComponent).join('/')}`;
}

export function tagsHtml(r: Recipe) {
  return r.categories
    .map((c, ci) => `<span class=\"tag ${ci ? 'blue' : ''}\">${esc(CATEGORY_ZH[c] ?? c)}</span>`)
    .join('');
}

export function catHref(cat: string) {
  return cat === '全部' ? './docs.html' : `./docs.html?cat=${encodeURIComponent(cat)}`;
}
