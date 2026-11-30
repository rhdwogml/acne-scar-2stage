import './cobalt-elevated';
import './premium';

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const desktop = matchMedia('(min-width:768px)');
const carousel = document.querySelector<HTMLElement>('[data-focus-carousel]');
if (carousel) {
  const track = carousel.querySelector<HTMLElement>('.carousel-track')!;
  const slides = [...track.querySelectorAll<HTMLElement>('.carousel-slide')];
  const pickers = [...carousel.querySelectorAll<HTMLButtonElement>('[data-focus-go]')];
  const previous = carousel.querySelector<HTMLButtonElement>('.carousel-prev')!;
  const next = carousel.querySelector<HTMLButtonElement>('.carousel-next')!;
  const count = carousel.querySelector<HTMLElement>('.carousel-count')!;
  const caption = carousel.querySelector<HTMLElement>('.focus-current')!;
  const titles = ['사진으로 흉터 후보 위치 살펴보기','영역별 유형과 분류 확률 이해하기','시술·가격 참고 자료로 상담 준비하기'];
  let current = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pauseScrollLink = () => {};
  let isScrollDriving = () => false;
  const position = (slide: HTMLElement) => slide.getBoundingClientRect().left - track.getBoundingClientRect().left + track.scrollLeft;
  function select(index: number) {
    const last = current;
    current = Math.max(0, Math.min(slides.length - 1, index));
    if (last !== current && slides[last].contains(document.activeElement)) track.focus({preventScroll:true});
    slides.forEach((slide,i) => {slide.setAttribute('aria-hidden',String(i !== current));slide.inert = i !== current;});
    pickers.forEach((button,i) => button.setAttribute('aria-pressed', String(i === current)));
    previous.disabled = current === 0;
    next.disabled = current === slides.length - 1;
    count.textContent = `${String(current+1).padStart(2,'0')} / ${String(slides.length).padStart(2,'0')}`;
    if (caption.textContent !== titles[current]) caption.textContent = titles[current];
    if ((document.activeElement === previous && previous.disabled) || (document.activeElement === next && next.disabled)) pickers[current].focus({preventScroll:true});
  }
  function go(index: number) {
    pauseScrollLink();
    clearTimeout(timer);
    select(index);
    track.scrollTo({left:position(slides[current]),behavior:reduced.matches?'instant':'smooth'});
  }
  previous.addEventListener('click',()=>go(current-1));
  next.addEventListener('click',()=>go(current+1));
  pickers.forEach((button,i)=>button.addEventListener('click',()=>go(i)));
  track.addEventListener('keydown',event=>{
    if (event.target !== track) return;
    const keys:Record<string,number> = {ArrowLeft:current-1,ArrowRight:current+1,Home:0,End:slides.length-1};
    if (event.key in keys) {event.preventDefault();go(keys[event.key]);}
  });
  track.addEventListener('scroll',()=>{
    if (isScrollDriving()) return;
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if (!track.clientWidth) return;
      let nearest=0;
      slides.forEach((slide,i)=>{if(Math.abs(position(slide)-track.scrollLeft)<Math.abs(position(slides[nearest])-track.scrollLeft))nearest=i;});
      select(nearest);
    },160);
  },{passive:true});
  let width=0;
  const align=()=>{if(track.clientWidth && width!==track.clientWidth){width=track.clientWidth;clearTimeout(timer);track.scrollTo({left:position(slides[current]),behavior:'instant'});}};
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(align).observe(track);
  else window.addEventListener('resize',align,{passive:true});
  reduced.addEventListener('change',()=>{if(reduced.matches)track.scrollTo({left:position(slides[current]),behavior:'instant'});});
  select(0);
  if (document.body.dataset.cobaltEdition === 'clarity') {
    // The browser keeps its normal vertical scrolling; no wheel/touch cancellation.
    const runway = document.createElement('div');
    runway.className = 'cb-carousel-runway';
    carousel.before(runway);
    runway.append(carousel);
    const control = document.createElement('div');
    control.className = 'cb-scroll-control';
    const status = document.createElement('span');
    status.setAttribute('role','status');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    control.append(status,toggle);
    carousel.prepend(control);
    const hint = carousel.querySelector<HTMLElement>('.carousel-hint');
    if (hint) hint.textContent = '아래로 스크롤하면 다음 과정으로, 위로 올리면 이전 과정으로 이동해요. 버튼이나 스와이프로 직접 넘길 수도 있어요.';
    let override: boolean | undefined = true;
    let manual = false;
    let frame = 0;
    let distance = 0;
    let inset = 0;
    let pinned = false;
    let wasInside = false;
    const allowed = () => override ?? !reduced.matches;
    const active = () => allowed() && !manual;
    isScrollDriving = active;
    function renderControl() {
      toggle.textContent = manual ? '스크롤 연동 다시 켜기' : allowed() ? '스크롤 연동 끄기' : '스크롤 연동 켜기';
      toggle.setAttribute('aria-pressed',String(active()));
      status.textContent = manual ? '직접 넘기는 중 · 보고 싶은 과정에 머물러 보세요' : allowed() ? '스크롤에 맞춰 이용 과정이 이어져요' : '스크롤 연동이 꺼져 있어요 · 버튼으로 넘길 수 있어요';
      carousel!.dataset.scrollLinked = String(active());
    }
    pauseScrollLink = () => { manual = true; clearTimeout(timer); renderControl(); };
    carousel.addEventListener('focusin', event => {
      if (event.target !== toggle) pauseScrollLink();
    });
    let pointer: {x:number;y:number} | undefined;
    track.addEventListener('pointerdown',event=>{pointer={x:event.clientX,y:event.clientY};});
    track.addEventListener('pointermove',event=>{
      if (pointer && Math.abs(event.clientX-pointer.x)>12 && Math.abs(event.clientX-pointer.x)>Math.abs(event.clientY-pointer.y)) {pauseScrollLink();pointer=undefined;}
    },{passive:true});
    const release = () => {pointer=undefined;};
    window.addEventListener('pointerup',release,{passive:true});
    window.addEventListener('pointercancel',release,{passive:true});
    track.addEventListener('wheel',event=>{if(Math.abs(event.deltaX)>Math.abs(event.deltaY))pauseScrollLink();},{passive:true});
    function measure() {
      if (document.body.dataset.mode !== 'home') return;
      inset = (document.querySelector<HTMLElement>('.premium-header')?.offsetHeight ?? 0)+16;
      pinned = allowed() && carousel!.offsetHeight+inset+24<=innerHeight;
      distance = Math.max(640,innerHeight);
      runway.dataset.pinned = String(pinned);
      runway.style.setProperty('--cb-carousel-top',`${inset}px`);
      runway.style.height = pinned ? `${carousel!.offsetHeight+distance}px` : '';
      schedule();
    }
    function update() {
      frame=0;
      if (document.body.dataset.mode !== 'home') return;
      const rect=runway.getBoundingClientRect();
      const inside=rect.top<innerHeight && rect.bottom>0;
      if (!inside && wasInside && manual) {manual=false;renderControl();}
      wasInside=inside;
      if (!inside || !active()) return;
      const raw=pinned?(inset-rect.top)/distance:(innerHeight*.72-track.getBoundingClientRect().top)/(innerHeight*.6);
      // Hold the first/last slide briefly so the edges don't feel rushed.
      const progress=Math.max(0,Math.min(1,(raw-.08)/.84));
      const nextIndex=Math.round(progress*(slides.length-1));
      const target=reduced.matches ? position(slides[nextIndex]) : position(slides[slides.length-1])*progress;
      clearTimeout(timer);
      track.scrollTo({left:target,behavior:'instant'});
      if (nextIndex!==current) select(nextIndex);
    }
    function schedule() {if(!frame)frame=requestAnimationFrame(update);}
    toggle.addEventListener('click',()=>{override=manual?true:!allowed();manual=false;renderControl();measure();});
    reduced.addEventListener('change',()=>{renderControl();measure();});
    window.addEventListener('scroll',schedule,{passive:true});
    window.addEventListener('resize',measure,{passive:true});
    new ResizeObserver(measure).observe(carousel);
    new MutationObserver(measure).observe(document.body,{attributes:true,attributeFilter:['data-mode']});
    document.fonts?.ready.then(measure);
    renderControl();
    measure();
  }
}

const scene = document.querySelector<HTMLElement>('[data-cobalt-scroll]');
const hero = scene?.querySelector<HTMLElement>('.cobalt-hero');
const header = document.querySelector<HTMLElement>('.premium-header');
if (scene && hero && header) {
  const container=scene, panel=hero, chrome=header;
  const photo=panel.querySelector<HTMLElement>('.cobalt-hero-photo')!;
  let frame=0, dirty=true, inset=0, distance=240, pinned=false, last='';
  const clamp=(n:number)=>Math.max(0,Math.min(1,n));
  function update() {
    frame=0;
    if(document.body.dataset.mode!=='home')return;
    if(dirty){
      dirty=false;inset=chrome.offsetHeight;
      const height=panel.offsetHeight;
      distance=Math.min(320,Math.max(180,innerHeight*.4));
      pinned=desktop.matches && !reduced.matches && height+inset+16<=innerHeight;
      container.style.setProperty('--focus-top',`${inset}px`);
      container.style.setProperty('--focus-hero-height',`${height}px`);
      container.style.setProperty('--focus-distance',`${distance}px`);
      container.dataset.pinned=String(pinned);
    }
    const progress=reduced.matches?1:desktop.matches
      ?clamp((inset-container.getBoundingClientRect().top)/(pinned?distance:Math.min(240,innerHeight*.32)))
      :clamp((innerHeight*.85-photo.getBoundingClientRect().top)/(innerHeight*.6));
    const minimum=desktop.matches ? .82 : .94;
    const scale=(minimum+(1-minimum)*progress).toFixed(4);
    if(scale!==last){container.style.setProperty('--focus-photo-scale',scale);last=scale;}
  }
  function schedule(){if(!frame)frame=requestAnimationFrame(update);}
  function measure(){dirty=true;schedule();}
  window.addEventListener('scroll',schedule,{passive:true});
  window.addEventListener('resize',measure,{passive:true});
  desktop.addEventListener('change',measure);reduced.addEventListener('change',measure);
  new MutationObserver(measure).observe(document.body,{attributes:true,attributeFilter:['data-mode']});
  if('ResizeObserver' in window){const observer=new ResizeObserver(measure);observer.observe(panel);observer.observe(chrome);}
  document.fonts?.ready.then(measure);
  update();
}
