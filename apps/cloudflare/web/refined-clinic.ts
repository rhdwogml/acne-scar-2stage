// Educational illustrations remain separate from the real inference result.
export {};
const study = document.querySelector<HTMLElement>('[data-clinic-study]');
const choices = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-clinic-type]'));
choices.forEach((button, index) => {
  button.addEventListener('click', () => {
    choices.forEach((item, i) => item.setAttribute('aria-pressed', String(i === index)));
    study?.querySelectorAll<HTMLElement>('[data-clinic-example]').forEach((item, i) => { item.hidden = i !== index; });
  });
});

const checks = Array.from(document.querySelectorAll<HTMLInputElement>('[data-consultation-question]'));
const copy = document.querySelector<HTMLButtonElement>('[data-copy-questions]');
const status = document.querySelector<HTMLElement>('[data-question-status]');
function updateQuestions() {
  const count = checks.filter(item => item.checked).length;
  if (copy) copy.disabled = count === 0;
  if (status) status.textContent = count ? `${count}개의 질문을 선택했어요. 이 페이지에서만 보관해요.` : '상담에서 물어볼 질문을 골라 주세요.';
}
checks.forEach(item => item.addEventListener('change', updateQuestions));
copy?.addEventListener('click', async () => {
  const value = ['패인킬러 · 상담에서 나눌 질문', ...checks.filter(item => item.checked).map(item => `• ${item.value}`)].join('\n');
  try {
    await navigator.clipboard.writeText(value);
    if (status) status.textContent = '선택한 질문을 복사했어요. 메모 앱에 붙여 넣어 보세요.';
  } catch {
    const area = document.querySelector<HTMLTextAreaElement>('[data-question-copy-fallback]');
    if (area) { area.hidden = false; area.value = value; area.focus(); area.select(); }
    if (status) status.textContent = '아래 문장을 선택했어요. 직접 복사해 주세요.';
  }
});
document.getElementById('ux-reset-confirm')?.addEventListener('click', () => {
  checks.forEach(item => { item.checked = false; });
  const area = document.querySelector<HTMLTextAreaElement>('[data-question-copy-fallback]');
  if (area) { area.value = ''; area.hidden = true; }
  updateQuestions();
});
updateQuestions();
