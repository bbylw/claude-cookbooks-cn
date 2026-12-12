import { CATEGORY_ZH, RECIPES, UPSTREAM } from './data.ts';

export { CATEGORY_ZH, RECIPES, UPSTREAM };
export type Recipe = (typeof RECIPES)[number];

export const REPO = UPSTREAM;

const counts = new Map<string, number>();
for (const r of RECIPES) for (const c of r.categories) counts.set(c, (counts.get(c) ?? 0) + 1);

/** Categories sorted by recipe count, descending. */
export const cats: [string, number][] = [...counts.entries()].sort((a, b) => b[1] - a[1]);

export const REGISTRY_INDEX = new Map(RECIPES.map((r, i) => [r.path, i + 1] as const));

/** Searchable text per recipe: title, description, path, and category names in English and Chinese. */
export const SEARCH_TEXT: string[] = RECIPES.map((r) =>
  [
    r.title,
    r.description,
    r.path,
    ...r.categories.flatMap((c) => [c, CATEGORY_ZH[c] ?? c]),
  ]
    .join(' ')
    .toLowerCase(),
);

export function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

export function recipeUrl(path: string) {
  return `${REPO}/blob/main/${path.split('/').map(encodeURIComponent).join('/')}`;
}

export function tagsHtml(r: Recipe) {
  return r.categories
    .map((c, ci) => `<span class="tag ${ci ? 'blue' : ''}">${esc(CATEGORY_ZH[c] ?? c)}</span>`)
    .join('');
}

export function catHref(cat: string) {
  return cat === '全部' ? './docs.html' : `./docs.html?cat=${encodeURIComponent(cat)}`;
}
