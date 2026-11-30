import './variants';
import { motionPreference as prefersReducedMotion } from './motion-preference';

const animations = new Set<Animation>();
function playEntrance(element: HTMLElement) {
  if (prefersReducedMotion.matches || typeof element.animate !== 'function') return;
  const animation = element.animate([
    { opacity: 0, transform: 'translateY(24px)' },
    { opacity: 1, transform: 'translateY(0)' },
  ], { duration: 380, easing: 'cubic-bezier(.2,.65,.3,1)' });
  animations.add(animation);
  animation.finished.then(() => animations.delete(animation)).catch(() => animations.delete(animation));
}
if ('IntersectionObserver' in window) {
  const reveal = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      reveal.unobserve(entry.target);
      playEntrance(entry.target as HTMLElement);
    });
  }, { threshold: .12 });
  document.querySelectorAll<HTMLElement>('[data-reveal]').forEach(node => reveal.observe(node));
}
prefersReducedMotion.addEventListener('change', () => {
  if (prefersReducedMotion.matches) animations.forEach(animation => animation.finish());
});

document.querySelectorAll<HTMLElement>('[data-carousel]').forEach(carousel => {
  const track = carousel.querySelector<HTMLElement>('.carousel-track')!;
  const slides = [...track.querySelectorAll<HTMLElement>('.carousel-slide')];
  const previous = carousel.querySelector<HTMLButtonElement>('.carousel-prev')!;
  const next = carousel.querySelector<HTMLButtonElement>('.carousel-next')!;
  const dots = [...carousel.querySelectorAll<HTMLButtonElement>('[data-slide-to]')];
  const counter = carousel.querySelector<HTMLElement>('.carousel-count')!;
  let current = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const originalTabIndex = new Map<HTMLElement, string | null>();
  slides.forEach(slide => slide.querySelectorAll<HTMLElement>('button,a,input,select,[tabindex]').forEach(control => originalTabIndex.set(control,control.getAttribute('tabindex'))));
  function update(index: number) {
    current = Math.max(0, Math.min(slides.length - 1, index));
    previous.disabled = current === 0;
    next.disabled = current === slides.length - 1;
    dots.forEach((dot, i) => {
      if (i === current) dot.setAttribute('aria-current', 'true');
      else dot.removeAttribute('aria-current');
    });
    counter.textContent = `${String(current+1).padStart(2,'0')} / ${String(slides.length).padStart(2,'0')}`;
    slides.forEach((slide, i) => {
      slide.setAttribute('aria-hidden', String(i !== current));
      slide.querySelectorAll<HTMLElement>('button,a,input,select,[tabindex]').forEach(control => {
        if (i !== current) control.tabIndex = -1;
        else {
          const saved = originalTabIndex.get(control);
          if (saved == null) control.removeAttribute('tabindex');
          else control.setAttribute('tabindex',saved);
        }
      });
    });
  }
  function go(index: number) {
    const target = Math.max(0, Math.min(slides.length - 1,index));
    if (target === current) return;
    update(target);
    if ((document.activeElement === previous && previous.disabled) || (document.activeElement === next && next.disabled)) {
      dots[target]?.focus({preventScroll:true});
    }
    track.scrollTo({left:target*track.clientWidth,behavior:prefersReducedMotion.matches?'instant':'smooth'});
  }
  previous.addEventListener('click',()=>go(current-1));
  next.addEventListener('click',()=>go(current+1));
  dots.forEach(dot=>dot.addEventListener('click',()=>go(Number(dot.dataset.slideTo))));
  track.addEventListener('keydown',event=>{
    if (event.target !== track) return;
    const offsets: Record<string, number> = {ArrowLeft:current-1,ArrowRight:current+1,Home:0,End:slides.length-1};
    if (event.key in offsets) {event.preventDefault();go(offsets[event.key]);}
  });
  track.addEventListener('scroll',()=>{
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if (!track.clientWidth) return;
      const focused = document.activeElement as HTMLElement | null;
      const index=Math.round(track.scrollLeft/track.clientWidth);
      if (index!==current) {
        if (focused && slides[current].contains(focused)) track.focus({preventScroll:true});
        update(index);
      }
    },160);
  },{passive:true});
  if ('ResizeObserver' in window) {
    let previousWidth=0;
    new ResizeObserver(()=>{
      if (track.clientWidth && track.clientWidth !== previousWidth) {
        previousWidth=track.clientWidth;
        track.scrollTo({left:current*previousWidth,behavior:'instant'});
      }
    }).observe(track);
  }
  update(0);
});

const stories=[...document.querySelectorAll<HTMLElement>('[data-story]')].map(element=>({
  element,
  chapters:[...element.querySelectorAll<HTMLElement>('[data-story-chapter]')],
  labels:[...element.querySelectorAll<HTMLElement>('[data-story-label]')],
}));
const progress=document.querySelector<HTMLElement>('.reading-progress');
let queued=false;
function reflectScroll() {
  queued=false;
  const home=document.body.dataset.mode==='home';
  if(progress){
    progress.hidden=!home;
    const total=document.documentElement.scrollHeight-innerHeight;
    progress.style.transform=`scaleX(${home&&total>0?Math.max(0,Math.min(1,scrollY/total)):0})`;
  }
  if(!home)return;
  stories.forEach(story=>{
    const anchor=innerHeight*.45;
    let active=0;
    story.chapters.forEach((chapter,i)=>{if(chapter.getBoundingClientRect().top<=anchor)active=i;});
    story.labels.forEach((label,i)=>{
      if(i===active)label.setAttribute('aria-current','step');
      else label.removeAttribute('aria-current');
    });
  });
}
function requestScrollUpdate(){if(!queued){queued=true;requestAnimationFrame(reflectScroll);}}
window.addEventListener('scroll',requestScrollUpdate,{passive:true});
window.addEventListener('resize',requestScrollUpdate,{passive:true});
new MutationObserver(requestScrollUpdate).observe(document.body,{attributes:true,attributeFilter:['data-mode']});
document.querySelectorAll<HTMLButtonElement>('[data-top]').forEach(button=>button.addEventListener('click',()=>{
  window.scrollTo({top:0,behavior:prefersReducedMotion.matches?'instant':'smooth'});
  document.querySelector<HTMLButtonElement>('.premium-header [data-home]')?.focus({preventScroll:true});
}));
document.querySelector<HTMLAnchorElement>('.skip-link')?.addEventListener('click',event=>{
  event.preventDefault();
  const target=document.body.dataset.mode==='home'?document.getElementById('how-it-works'):document.getElementById('main-content');
  if(target){target.tabIndex=-1;target.focus({preventScroll:true});target.scrollIntoView({behavior:'instant'});}
});
reflectScroll();
