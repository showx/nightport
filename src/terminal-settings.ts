import { invoke, isTauri } from '@tauri-apps/api/core';
import { el, errorText } from './ui';

type CursorStyle = 'block' | 'bar' | 'underline';
export interface TerminalPreferences {
  fontSize: number;
  scrollback: number;
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
}

const storageKey = 'nightport.terminal.preferences.v1';
export const defaultTerminalSettings: TerminalPreferences = {
  fontSize: 14, scrollback: 3000, cursorStyle: 'block', cursorBlink: true,
};
const fontSizes = [12, 14, 16, 18, 20, 24];
const scrollbackSizes = [1000, 3000, 5000, 10000, 20000];
const cursorStyles: Record<CursorStyle, string> = { block: '方块', bar: '竖线', underline: '下划线' };

function isCursorStyle(value: unknown): value is CursorStyle {
  return typeof value === 'string' && Object.hasOwn(cursorStyles, value);
}

async function loadSettings(): Promise<TerminalPreferences> {
  if (isTauri()) {
    const saved = await invoke<TerminalPreferences | null>('load_terminal_settings');
    if (saved) return saved;
  }
  // Browsers use Web Storage. Also recover preferences created by earlier WebViews.
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    return {
      fontSize: fontSizes.includes(saved.fontSize) ? saved.fontSize : defaultTerminalSettings.fontSize,
      scrollback: scrollbackSizes.includes(saved.scrollback) ? saved.scrollback : defaultTerminalSettings.scrollback,
      cursorStyle: isCursorStyle(saved.cursorStyle) ? saved.cursorStyle : defaultTerminalSettings.cursorStyle,
      cursorBlink: typeof saved.cursorBlink === 'boolean' ? saved.cursorBlink : defaultTerminalSettings.cursorBlink,
    };
  } catch {
    return defaultTerminalSettings;
  }
}

export function installTerminalSettings(
  current: () => TerminalPreferences,
  apply: (preferences: TerminalPreferences) => void,
  notify: (message: string) => void,
) {
  const dialog = el<HTMLDialogElement>('terminal-settings');
  const controls = el<HTMLFieldSetElement>('terminal-settings-controls');
  const open = el<HTMLButtonElement>('open-terminal-settings');
  const error = el('terminal-settings-error');
  const font = el<HTMLSelectElement>('terminal-font-size');
  const scrollback = el<HTMLSelectElement>('terminal-scrollback');
  const cursor = el<HTMLSelectElement>('terminal-cursor-style');
  const blink = el<HTMLInputElement>('terminal-cursor-blink');
  for (const size of fontSizes) font.add(new Option(`${size} px`, String(size)));
  for (const lines of scrollbackSizes) scrollback.add(new Option(`${lines.toLocaleString('zh-CN')} 行`, String(lines)));
  for (const [style, label] of Object.entries(cursorStyles)) cursor.add(new Option(label, style));

  const sample = dialog.querySelector<HTMLElement>('.terminal-sample')!;
  const preferences = el<HTMLButtonElement>('settings-preferences');
  function preview() {
    sample.style.fontSize = font.value + 'px';
    sample.dataset.cursor = cursor.value;
    sample.classList.toggle('blink', blink.checked);
  }
  function update(settings: TerminalPreferences) {
    apply(settings);
    el('preferences-summary').textContent = settings.fontSize + ' px';
  }
  for (const control of [font, cursor, blink]) control.onchange = preview;

  function fill(settings: TerminalPreferences) {
    font.value = String(settings.fontSize);
    scrollback.value = String(settings.scrollback);
    cursor.value = settings.cursorStyle;
    blink.checked = settings.cursorBlink;
    preview();
  }
  open.disabled = preferences.disabled = true;
  const ready = loadSettings().then(update).catch(e => {
    notify(`已使用默认终端设置。${errorText(e)}`);
  }).finally(() => { open.disabled = preferences.disabled = false; });
  open.onclick = () => {
    fill(current());
    error.hidden = true;
    dialog.showModal();
  };
  dialog.addEventListener('cancel', event => { if (controls.disabled) event.preventDefault(); });
  el('default-terminal-settings').onclick = () => fill(defaultTerminalSettings);
  el('terminal-settings-form').onsubmit = async event => {
    event.preventDefault();
    if (controls.disabled || !isCursorStyle(cursor.value)) return;
    const settings = {
      fontSize: Number(font.value), scrollback: Number(scrollback.value),
      cursorStyle: cursor.value, cursorBlink: blink.checked,
    };
    error.hidden = true;
    controls.disabled = true;
    try {
      if (isTauri()) await invoke('save_terminal_settings', { settings });
      else localStorage.setItem(storageKey, JSON.stringify(settings));
    } catch (e) {
      error.textContent = `设置尚未保存。${errorText(e)}`;
      error.hidden = false;
      return;
    } finally { controls.disabled = false; }
    update(settings);
    dialog.close();
    notify('终端设置已保存');
  };
  return ready;
}
