import './style.css';
import { RECIPES, cats } from './shared.ts';

const statRecipes = document.getElementById('stat-recipes');
if (statRecipes) statRecipes.textContent = String(RECIPES.length);
const statCats = document.getElementById('stat-cats');
if (statCats) statCats.textContent = String(cats.length);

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
