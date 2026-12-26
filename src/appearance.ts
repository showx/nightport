import { el } from './ui';

const key = 'nightport.appearance';
const root = document.documentElement;
const themes = Array.from(el('themes').querySelectorAll('button'));
const cycle = el<HTMLButtonElement>('cycle-theme');

export function installAppearance(refresh: () => void, notify: (message: string) => void) {
  function select(button: HTMLButtonElement, save: boolean) {
    const theme = button.dataset.theme!;
    root.dataset.theme = theme;
    for (const item of themes) item.setAttribute('aria-pressed', String(item === button));
    cycle.title = '切换配色，当前为' + button.textContent;
    cycle.setAttribute('aria-label', cycle.title);
    document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content = terminalColors().background;
    refresh();
    if (!save) return;
    try { localStorage.setItem(key, theme); }
    catch { notify('本机无法保存外观，配色仅本次有效。'); }
  }
  let saved: string | null = null;
  try { saved = localStorage.getItem(key); } catch { /* Storage can be unavailable. */ }
  select(themes.find(button => button.dataset.theme === saved) ?? themes[0], false);
  for (const button of themes) button.onclick = () => select(button, true);
  cycle.onclick = () => {
    const current = themes.findIndex(button => button.dataset.theme === root.dataset.theme);
    select(themes[(current + 1) % themes.length], true);
  };
}

export function terminalColors() {
  const styles = getComputedStyle(root);
  const background = styles.getPropertyValue('--paper').trim();
  const cursor = styles.getPropertyValue('--accent').trim();
  return { background, cursor, cursorAccent: background, selectionBackground: styles.getPropertyValue('--selection').trim() };
}
