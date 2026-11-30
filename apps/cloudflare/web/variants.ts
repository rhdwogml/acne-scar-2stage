import './main';

const landing = document.getElementById('landing')!;
const main = document.getElementById('main-content')!;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function openApp() {
  landing.hidden = true;
  main.hidden = false;
  document.body.dataset.mode = 'app';
  document.querySelectorAll<HTMLButtonElement>('[data-start]').forEach(button => button.hidden = true);
  document.querySelector<HTMLElement>('[data-step]:not([hidden]) h1, [data-step]:not([hidden]) h2')?.focus({preventScroll:true});
  window.scrollTo({top:0,behavior:'instant'});
}
function openHome(section?: string) {
  if (document.getElementById('analyze-form')?.getAttribute('aria-busy') === 'true') return;
  landing.hidden = false;
  main.hidden = true;
  document.body.dataset.mode = 'home';
  document.querySelectorAll<HTMLButtonElement>('[data-start]').forEach(button => button.hidden = false);
  if (section) {
    const target = document.getElementById(section);
    target?.scrollIntoView({behavior: reducedMotion.matches ? 'instant' : 'smooth',block:'start'});
    target?.focus({preventScroll:true});
  } else {
    window.scrollTo({top:0,behavior:'instant'});
    const heading = landing.querySelector<HTMLElement>('h1');
    if (heading) {heading.tabIndex = -1; heading.focus({preventScroll:true});}
  }
}
document.querySelectorAll<HTMLButtonElement>('[data-start]').forEach(button => button.addEventListener('click',openApp));
document.querySelectorAll<HTMLButtonElement>('[data-home]').forEach(button => button.addEventListener('click',()=>openHome()));
document.querySelectorAll<HTMLButtonElement>('[data-section]').forEach(button => button.addEventListener('click',()=>openHome(button.dataset.section)));
document.querySelectorAll<HTMLButtonElement>('[data-scroll]').forEach(button => button.addEventListener('click',()=>openHome(button.dataset.scroll)));

const search = document.getElementById('price-search') as HTMLInputElement;
function filterPrices() {
  const query = search.value.trim().toLocaleLowerCase('ko-KR');
  const cards = [...document.querySelectorAll<HTMLElement>('#price-treatments .price-card')];
  let count = 0;
  cards.forEach(card => {
    const match = (card.querySelector('h4')?.textContent ?? '').toLocaleLowerCase('ko-KR').includes(query);
    card.hidden = !match;
    if (match) count++;
  });
  document.getElementById('price-search-status')!.textContent = `시술 ${count}개 / 전체 ${cards.length}개`;
  document.getElementById('price-empty')!.hidden = !query || count > 0;
}
search.addEventListener('input',filterPrices);
document.addEventListener('painkiller:prices',filterPrices);
const clearSearch = () => {search.value='';filterPrices();};
if (['cobalt', 'muse'].includes(document.body.dataset.ux ?? '')) document.addEventListener('painkiller:reset', clearSearch);
else document.getElementById('reset')!.addEventListener('click', clearSearch);
