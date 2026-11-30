const systemMotion = matchMedia('(prefers-reduced-motion: reduce)');
const motionWindow = window as Window & { painkillerMotionState?: { events: EventTarget; choice?: boolean; mounted: boolean } };
const shared = motionWindow.painkillerMotionState ??= { events: new EventTarget(), mounted: false };
const preferenceChanges = shared.events;
const isMuse = document.documentElement.dataset.motion === 'muse';
export const motionPreference = {
  get matches() { return isMuse && shared.choice !== undefined ? !shared.choice : systemMotion.matches; },
  addEventListener(_type: 'change', callback: EventListener) { preferenceChanges.addEventListener('change', callback); },
};
function publishPreference() {
  if (isMuse) document.documentElement.dataset.motionChoice = motionPreference.matches ? 'off' : 'on';
  preferenceChanges.dispatchEvent(new Event('change'));
}
systemMotion.addEventListener('change', publishPreference);
if (isMuse && !shared.mounted) {
  shared.mounted = true;
  const bar = document.createElement('div');
  bar.className = 'muse-motion-control';
  const text = document.createElement('span');
  text.id = 'muse-motion-status';
  text.setAttribute('aria-live', 'polite');
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('aria-describedby', text.id);
  const render = () => {
    const reduced = motionPreference.matches;
    text.textContent = reduced
      ? (shared.choice === undefined ? '기기의 움직임 줄이기 설정으로 효과가 꺼져 있어요.' : '스크롤 효과가 꺼져 있어요.')
      : '스크롤에 따라 화보와 그림이 움직여요.';
    button.textContent = reduced ? '효과 켜기' : '효과 끄기';
    button.setAttribute('aria-pressed', String(!reduced));
  };
  button.addEventListener('click', () => { shared.choice = motionPreference.matches; publishPreference(); render(); });
  preferenceChanges.addEventListener('change', render);
  bar.append(text, button);
  document.querySelector('[data-muse-scroll]')?.before(bar);
  publishPreference();
  render();
}
