import './style.css';
import {
  CATEGORY_ZH,
  RECIPES,
  REGISTRY_INDEX,
  SEARCH_TEXT,
  cats,
  catHref,
  displayDesc,
  displayTitle,
  docHref,
  esc,
  hasTranslation,
  tagsHtml,
  type Recipe,
} from './shared.ts';

const PAGE_SIZE = 24;

type SortMode = 'registry' | 'date-desc' | 'date-asc' | 'title';

function parseStateFromUrl() {
  const params = new URLSearchParams(location.search);
  const catParam = params.get('cat') ?? '全部';
  const sortParam = params.get('sort');
  return {
    cat: catParam === '全部' || cats.some(([c]) => c === catParam) ? catParam : '全部',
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
  nav: document.getElementById('side-nav')!,
  count: document.getElementById('count')!,
  grid: document.getElementById('grid')!,
  empty: document.getElementById('empty') as HTMLElement,
  moreRow: document.getElementById('more-row') as HTMLElement,
  more: document.getElementById('more') as HTMLButtonElement,
  moreNote: document.getElementById('more-note')!,
  crumbCat: document.getElementById('crumb-cat')!,
  sidebar: document.getElementById('docs-sidebar') as HTMLElement,
  backdrop: document.getElementById('backdrop') as HTMLElement,
  menuBtn: document.getElementById('menu-btn')!,
  closeBtn: document.getElementById('side-close')!,
};

els.search.value = state.query;
els.sort.value = state.sort;

function currentUrl() {
  const params = new URLSearchParams();
  if (state.cat !== '全部') params.set('cat', state.cat);
  if (state.query.trim()) params.set('q', state.query.trim());
  if (state.sort !== 'registry') params.set('sort', state.sort);
  const qs = params.toString();
  return `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`;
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
  else if (state.sort === 'title') list = [...list].sort((a, b) => displayTitle(a).localeCompare(displayTitle(b), 'zh-CN'));
  return list;
}

function renderSideNav() {
  els.nav.innerHTML = [
    `<li><a class="side-link" href="${catHref('全部')}" data-cat="全部"><span>全部食谱</span><span class="n">${RECIPES.length}</span></a></li>`,
    ...cats.map(
      ([c, n]) =>
        `<li><a class="side-link" href="${catHref(c)}" data-cat="${esc(c)}"><span>${esc(CATEGORY_ZH[c] ?? c)}</span><span class="n">${n}</span></a></li>`,
    ),
  ].join('');
  updateSideNav();
}

function updateSideNav() {
  els.nav.querySelectorAll<HTMLAnchorElement>('.side-link').forEach((a) => {
    const active = a.dataset.cat === state.cat;
    a.classList.toggle('active', active);
    if (active) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  els.crumbCat.textContent = state.cat === '全部' ? '全部食谱' : (CATEGORY_ZH[state.cat] ?? state.cat);
}

function docHtml(r: Recipe, no: number) {
  const file = r.path.split('/').pop() ?? r.path;
  const zh = hasTranslation(r);
  const external = !zh;
  return `
<li class="doc-item">
  <span class="doc-no" aria-hidden="true">${String(no).padStart(2, '0')}</span>
  <div class="doc-main">
    <h3><a class="doc-title" href="${esc(docHref(r))}"${external ? ' target="_blank" rel="noopener"' : ''}>${esc(displayTitle(r))}</a></h3>
    ${zh ? `<p class="doc-en" lang="en">${esc(r.title)}</p>` : ''}
    <p class="doc-desc">${esc(displayDesc(r))}</p>
    <p class="doc-path" aria-label="路径：${esc(r.path)}">${esc(file)}</p>
  </div>
  <div class="doc-meta">
    ${r.date ? `<time datetime="${esc(r.date)}">${esc(r.date)}</time>` : ''}
    <span class="doc-state">${zh ? '中文全文' : '原文（GitHub）'}</span>
    <span class="doc-tags">${tagsHtml(r)}</span>
  </div>
</li>`;
}

function renderGrid() {
  const list = filtered();
  const visible = list.slice(0, state.shown);
  els.grid.innerHTML = visible
    .map((r) => docHtml(r, REGISTRY_INDEX.get(r.path) ?? 0))
    .join('');
  els.empty.hidden = list.length !== 0;
  const activeLabel = state.cat === '全部' ? '' : ` · ${CATEGORY_ZH[state.cat] ?? state.cat}`;
  els.count.textContent = `找到 ${list.length} 篇${activeLabel}`;
  els.clear.hidden = state.cat === '全部' && !state.query.trim() && state.sort === 'registry';

  const remaining = list.length - visible.length;
  els.moreRow.hidden = remaining <= 0;
  if (remaining > 0) {
    els.moreNote.textContent = `已显示 ${visible.length} / ${list.length} 篇`;
  }
}

function render(pushToHistory = false) {
  updateSideNav();
  renderGrid();
  syncUrl(pushToHistory);
}

function applyCategory(cat: string) {
  if (cat === state.cat) return;
  state.cat = cat;
  state.shown = PAGE_SIZE;
  render(true);
}

function closeDrawer() {
  els.sidebar.classList.remove('open');
  els.backdrop.hidden = true;
  document.body.style.overflow = '';
  els.menuBtn.setAttribute('aria-expanded', 'false');
}

function openDrawer() {
  els.sidebar.classList.add('open');
  els.backdrop.hidden = false;
  document.body.style.overflow = 'hidden';
  els.menuBtn.setAttribute('aria-expanded', 'true');
}

els.nav.addEventListener('click', (e) => {
  const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a.side-link');
  if (!link) return;
  e.preventDefault();
  const wasOpen = els.sidebar.classList.contains('open');
  applyCategory(link.dataset.cat ?? '全部');
  if (wasOpen) {
    closeDrawer();
    document.getElementById('docs-title')?.focus();
  }
  window.scrollTo({ top: 0 });
});

els.menuBtn.addEventListener('click', () => {
  if (els.sidebar.classList.contains('open')) closeDrawer();
  else openDrawer();
});
els.closeBtn.addEventListener('click', closeDrawer);
els.backdrop.addEventListener('click', closeDrawer);

addEventListener('resize', () => {
  if (innerWidth >= 896) closeDrawer();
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
  syncUrl(true);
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
  }
  if (e.key === 'Escape') {
    if (els.sidebar.classList.contains('open')) {
      closeDrawer();
      els.menuBtn.focus();
      return;
    }
    if (target === els.search && els.search.value) {
      els.search.value = '';
      state.query = '';
      state.shown = PAGE_SIZE;
      renderGrid();
      syncUrl();
    }
  }
});

document.getElementById('search-form')?.addEventListener('submit', (e) => {
  e.preventDefault();
  state.query = els.search.value;
  state.shown = PAGE_SIZE;
  renderGrid();
  syncUrl();
});

renderSideNav();
render();
