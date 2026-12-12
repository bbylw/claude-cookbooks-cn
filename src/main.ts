import './style.css';
import { CATEGORY_ZH, RECIPES, UPSTREAM } from './data.ts';

const PAGE_SIZE = 24;
const REPO = UPSTREAM;

type SortMode = 'registry' | 'date-desc' | 'date-asc' | 'title';

const counts = new Map<string, number>();
for (const r of RECIPES) for (const c of r.categories) counts.set(c, (counts.get(c) ?? 0) + 1);
const cats = [...counts.entries()].sort((a, b) => b[1] - a[1]);
const REGISTRY_INDEX = new Map(RECIPES.map((r, i) => [r.path, i + 1] as const));

/** Searchable text per recipe: title, description, path, and category names in English and Chinese. */
const SEARCH_TEXT = RECIPES.map((r) =>
  [
    r.title,
    r.description,
    r.path,
    ...r.categories.flatMap((c) => [c, CATEGORY_ZH[c] ?? c]),
  ]
    .join(' ')
    .toLowerCase(),
);

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

function recipeUrl(path: string) {
  return `${REPO}/blob/main/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** Flatten "a/b/guide.ipynb" into readable crumbs: a / b / guide.ipynb */
function crumb(path: string) {
  return path.split('/');
}

function parseStateFromUrl() {
  const params = new URLSearchParams(location.search);
  const catParam = params.get('cat') ?? '全部';
  const sortParam = params.get('sort');
  return {
    cat:
      catParam === '全部' || cats.some(([c]) => c === catParam) ? catParam : '全部',
    query: params.get('q') ?? '',
    sort: (sortParam === 'date-desc' || sortParam === 'date-asc' || sortParam === 'title'
      ? sortParam
      : 'registry') as SortMode,
    shown: PAGE_SIZE,
  };
}

const state = parseStateFromUrl();

const els = {
  search: document.getElementById('search') as HTMLInputElement,
  sort: document.getElementById('sort') as HTMLSelectElement,
  clear: document.getElementById('clear') as HTMLButtonElement,
  chips: document.getElementById('chips')!,
  count: document.getElementById('count')!,
  grid: document.getElementById('grid')!,
  empty: document.getElementById('empty') as HTMLElement,
  moreRow: document.getElementById('more-row') as HTMLElement,
  more: document.getElementById('more') as HTMLButtonElement,
  moreNote: document.getElementById('more-note')!,
};

els.search.value = state.query;
els.sort.value = state.sort;

const statRecipes = document.getElementById('stat-recipes');
if (statRecipes) statRecipes.textContent = String(RECIPES.length);
const statCats = document.getElementById('stat-cats');
if (statCats) statCats.textContent = String(cats.length);

function currentUrl() {
  const params = new URLSearchParams();
  if (state.cat !== '全部') params.set('cat', state.cat);
  if (state.query.trim()) params.set('q', state.query.trim());
  if (state.sort !== 'registry') params.set('sort', state.sort);
  const qs = params.toString();
  return `${location.pathname}?${qs}${location.hash}`.replace('?#', '#');
}

function syncUrl(push = false) {
  const url = currentUrl();
  if (url === location.pathname + location.search + location.hash) return;
  if (push) history.pushState(null, '', url);
  else history.replaceState(null, '', url);
}

function filtered() {
  const q = state.query.trim().toLowerCase();
  let list = RECIPES.filter(
    (r, i) =>
      (state.cat === '全部' || r.categories.includes(state.cat)) &&
      (!q || SEARCH_TEXT[i]!.includes(q)),
  );
  if (state.sort === 'date-desc') list = [...list].sort((a, b) => b.date.localeCompare(a.date));
  else if (state.sort === 'date-asc') list = [...list].sort((a, b) => a.date.localeCompare(b.date));
  else if (state.sort === 'title') list = [...list].sort((a, b) => a.title.localeCompare(b.title));
  return list;
}

function renderChips() {
  els.chips.innerHTML = [
    `<li><button type="button" class="chip ${state.cat === '全部' ? 'active' : ''}" data-cat="全部" aria-pressed="${state.cat === '全部'}"><span>全部</span><span class="dots" aria-hidden="true"></span><span class="n">${RECIPES.length}</span></button></li>`,
    ...cats.map(
      ([c, n]) =>
        `<li><button type="button" class="chip ${state.cat === c ? 'active' : ''}" data-cat="${esc(c)}" aria-pressed="${state.cat === c}"><span>${esc(CATEGORY_ZH[c] ?? c)}</span><span class="dots" aria-hidden="true"></span><span class="n">${n}</span></button></li>`,
    ),
  ].join('');
}

function cardHtml(r: (typeof RECIPES)[number], i: number, no: number) {
  const segments = crumb(r.path);
  const crumbText = segments
    .map((seg, i) =>
      i === segments.length - 1
        ? `<span class="file">${esc(seg)}</span>`
        : `<span>${esc(seg)}</span>`,
    )
    .join('<span class="sep" aria-hidden="true">/</span>');
  const noText = String(no).padStart(2, '0');
  return `
<li class="entry" style="--i:${i}">
  <span class="entry-no" aria-hidden="true">${noText}</span>
  <div class="entry-main">
    <h3><a class="entry-title" href="${esc(recipeUrl(r.path))}" target="_blank" rel="noopener">${esc(r.title)}</a></h3>
    <p class="entry-desc">${esc(r.description)}</p>
    <p class="entry-path" aria-label="路径：${esc(r.path)}">${crumbText}</p>
  </div>
  <div class="entry-meta">
    ${r.date ? `<time datetime="${esc(r.date)}">${esc(r.date)}</time>` : ''}
    ${r.categories.map((c, ci) => `<span class="tag ${ci ? 'blue' : ''}">${esc(CATEGORY_ZH[c] ?? c)}</span>`).join('')}
  </div>
</li>`;
}

function renderGrid() {
  const list = filtered();
  const visible = list.slice(0, state.shown);
  els.grid.innerHTML = visible.map((r, i) => cardHtml(r, i, REGISTRY_INDEX.get(r.path) ?? i + 1)).join('');
  els.empty.hidden = list.length !== 0;
  const activeLabel =
    state.cat === '全部' ? '' : ` · ${CATEGORY_ZH[state.cat] ?? state.cat}`;
  els.count.textContent = `找到 ${list.length} 篇${activeLabel}`;
  els.clear.hidden = state.cat === '全部' && !state.query.trim() && state.sort === 'registry';

  const remaining = list.length - visible.length;
  els.moreRow.hidden = remaining <= 0;
  if (remaining > 0) {
    els.moreNote.textContent = `已显示 ${visible.length} / ${list.length} 篇`;
  }
}

function render(pushToHistory = false) {
  renderChips();
  renderGrid();
  syncUrl(pushToHistory);
}

els.chips.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-cat]');
  if (!btn) return;
  const cat = btn.dataset.cat ?? '全部';
  if (cat === state.cat) {
    btn.focus();
    return;
  }
  state.cat = cat;
  state.shown = PAGE_SIZE;
  render(true);
  document.querySelector<HTMLElement>(`[data-cat="${CSS.escape(cat)}"]`)?.focus();
});

addEventListener('popstate', () => {
  const next = parseStateFromUrl();
  const changed =
    next.cat !== state.cat || next.query !== state.query || next.sort !== state.sort;
  Object.assign(state, next);
  els.search.value = state.query;
  els.sort.value = state.sort;
  if (changed) render();
});

let debounce = 0;
els.search.addEventListener('input', () => {
  window.clearTimeout(debounce);
  debounce = window.setTimeout(() => {
    state.query = els.search.value;
    state.shown = PAGE_SIZE;
    renderGrid();
    syncUrl();
  }, 120);
});

els.sort.addEventListener('change', () => {
  state.sort = els.sort.value as SortMode;
  state.shown = PAGE_SIZE;
  renderGrid();
  syncUrl();
});

els.more.addEventListener('click', () => {
  state.shown += PAGE_SIZE;
  renderGrid();
});

els.clear.addEventListener('click', () => {
  state.cat = '全部';
  state.query = '';
  state.sort = 'registry';
  state.shown = PAGE_SIZE;
  els.search.value = '';
  els.sort.value = 'registry';
  render(true);
  els.search.focus();
});

document.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  const typing = target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA';
  if (e.key === '/' && !typing) {
    e.preventDefault();
    els.search.focus();
    els.search.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  if (e.key === 'Escape' && target === els.search && els.search.value) {
    els.search.value = '';
    state.query = '';
    state.shown = PAGE_SIZE;
    renderGrid();
    syncUrl();
  }
});

document.getElementById('search-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  state.query = els.search.value;
  state.shown = PAGE_SIZE;
  renderGrid();
  syncUrl();
});

render();

// Back-to-top button visibility, passive scroll listener
const toTop = document.getElementById('to-top');
let ticking = false;
addEventListener(
  'scroll',
  () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      toTop?.classList.toggle('show', scrollY > 600);
      ticking = false;
    });
  },
  { passive: true },
);
toTop?.addEventListener('click', () => scrollTo({ top: 0, behavior: 'smooth' }));
