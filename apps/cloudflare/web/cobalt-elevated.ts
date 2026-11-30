// Enhancements are scoped to Cobalt; real inference continues in the existing app.
const cobalt = document.querySelector<HTMLElement>('[data-cobalt-edition="clarity"]');
if (cobalt) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const tabs = [...cobalt.querySelectorAll<HTMLButtonElement>('[data-cb-scar-tab]')];
  const panels = [...cobalt.querySelectorAll<HTMLElement>('[data-cb-scar-panel]')];
  let scarIndex = 0;
  let pauseScarScroll = () => {};
  function selectScar(index: number, focus = false) {
    const changed = scarIndex !== index;
    scarIndex = index;
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
    });
    panels.forEach((panel, i) => { panel.hidden = i !== index; });
    if (focus) tabs[index].focus({preventScroll:true});
    if (changed && !reduced.matches) panels[index]?.animate?.([{opacity:0},{opacity:1}],{duration:220,easing:'ease-out'});
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => {pauseScarScroll();selectScar(index);});
    tab.addEventListener('keydown', event => {
      const targets: Record<string, number> = {ArrowRight:(index+1)%tabs.length,ArrowLeft:(index+tabs.length-1)%tabs.length,Home:0,End:tabs.length-1};
      if (event.key in targets) {event.preventDefault();pauseScarScroll();selectScar(targets[event.key],true);}
    });
  });
  const scarTabs = cobalt.querySelector<HTMLElement>('.cb-scar-tabs');
  const scarGrid = cobalt.querySelector<HTMLElement>('.scar-guide-grid');
  if (scarTabs && scarGrid && panels.length === 3) {
    const runway = document.createElement('div');
    runway.className = 'cb-scar-runway';
    const stage = document.createElement('div');
    stage.className = 'cb-scar-stage';
    scarTabs.before(runway);
    runway.append(stage);
    const controls = document.createElement('div');
    controls.className = 'cb-scroll-control';
    const status = document.createElement('span');
    status.setAttribute('role','status');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    controls.append(status,toggle);
    stage.append(controls,scarTabs,scarGrid);
    let linked = true;
    let manual = false;
    let queued = 0;
    let inset = 0;
    let distance = 1;
    let insideBefore = false;
    const active = () => linked && !manual;
    function describe() {
      toggle.textContent = manual ? '스크롤 연동 다시 켜기' : linked ? '스크롤 연동 끄기' : '스크롤 연동 켜기';
      toggle.setAttribute('aria-pressed',String(active()));
      status.textContent = manual ? '선택한 유형을 보고 있어요' : linked ? '스크롤하며 아이스픽 · 박스카 · 롤링을 비교해 보세요' : '유형 이름을 눌러 비교해 보세요';
    }
    pauseScarScroll = () => {manual=true;describe();};
    scarTabs.addEventListener('focusin', pauseScarScroll);
    panels.forEach(panel=>panel.addEventListener('focusin',pauseScarScroll));
    panels.forEach(panel=>panel.querySelectorAll('details').forEach(detail=>detail.addEventListener('toggle',()=>{if(detail.open)pauseScarScroll();measure();})));
    function measure() {
      if (cobalt!.dataset.mode !== 'home') return;
      const header=(document.querySelector<HTMLElement>('.premium-header')?.offsetHeight ?? 0)+16;
      inset=Math.min(header,innerHeight-stage.offsetHeight-24);
      distance=Math.max(640,innerHeight);
      runway.dataset.linked=String(linked);
      runway.style.setProperty('--cb-scar-top',inset+'px');
      runway.style.height=linked?(stage.offsetHeight+distance)+'px':'';
      schedule();
    }
    function update() {
      queued=0;
      if (cobalt!.dataset.mode !== 'home') return;
      const rect=runway.getBoundingClientRect();
      const inside=rect.top<innerHeight && rect.bottom>0;
      if (!inside && insideBefore && manual) {manual=false;describe();}
      insideBefore=inside;
      if (!inside || !active()) return;
      const progress=Math.max(0,Math.min(1,(inset-rect.top)/distance));
      const index=Math.min(2,Math.floor(progress*3));
      if (index!==scarIndex) selectScar(index);
    }
    function schedule() {if(!queued)queued=requestAnimationFrame(update);}
    toggle.addEventListener('click',()=>{linked=manual?true:!linked;manual=false;describe();measure();});
    window.addEventListener('scroll',schedule,{passive:true});
    window.addEventListener('resize',measure,{passive:true});
    new ResizeObserver(measure).observe(stage);
    new MutationObserver(measure).observe(cobalt,{attributes:true,attributeFilter:['data-mode']});
    document.fonts?.ready.then(measure);
    describe();
    measure();
  }
  const carousel = cobalt.querySelector<HTMLElement>('[data-focus-carousel]');
  const processButtons = [...cobalt.querySelectorAll<HTMLButtonElement>('[data-focus-go]')];
  const reflectProcess = () => {
    const current = Math.max(0,processButtons.findIndex(button=>button.getAttribute('aria-pressed')==='true'));
    carousel?.style.setProperty('--cb-process-progress',((current+1)/processButtons.length*100)+'%');
  };
  const observer = new MutationObserver(reflectProcess);
  processButtons.forEach(button=>observer.observe(button,{attributes:true,attributeFilter:['aria-pressed']}));
  reflectProcess();
  const syncSkipLink = () => {
    const link = cobalt.querySelector<HTMLAnchorElement>('.skip-link');
    if (link) link.href = cobalt.dataset.mode === 'home' ? '#landing' : '#main-content';
  };
  new MutationObserver(syncSkipLink).observe(cobalt,{attributes:true,attributeFilter:['data-mode']});
  syncSkipLink();
}
