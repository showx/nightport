import { SearchAddon, type ISearchResultChangeEvent } from '@xterm/addon-search';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
import { el, usesCommandKey } from './ui';
import './terminal-search.css';

const highlightLimit = 500;
const decorations = {
  matchBackground: '#4d482a', matchBorder: '#8a7b45', matchOverviewRuler: '#aa9952',
  activeMatchBackground: '#395136', activeMatchBorder: '#c6f474', activeMatchColorOverviewRuler: '#c6f474',
};

export class TerminalSearch {
  private readonly bar = el('terminal-search');
  private readonly toggle = el<HTMLButtonElement>('open-terminal-search');
  private readonly input = el<HTMLInputElement>('terminal-query');
  private readonly previous = el<HTMLButtonElement>('previous-match');
  private readonly next = el<HTMLButtonElement>('next-match');
  private readonly status = el('match-count');
  private readonly terms = new WeakMap<Terminal, string>();
  private terminal?: Terminal;
  private addon?: SearchAddon;
  private lastQuery = '';

  constructor(private fitTerminal: () => void) {
    const shortcut = usesCommandKey ? '⌘F' : 'Ctrl + Shift + F';
    this.toggle.title = `查找终端输出（${shortcut}）`;
    el('key-terminal-find').textContent = shortcut;
    this.toggle.onclick = () => this.addon ? this.close(true) : this.open();
    el('close-terminal-search').onclick = () => this.close(true);
    this.input.addEventListener('input', event => {
      if (!(event as InputEvent).isComposing) this.update();
    });
    this.input.addEventListener('compositionend', () => this.update());
    this.input.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        this.find(event.shiftKey);
      }
    };
    this.bar.onkeydown = event => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        this.close(true);
      }
    };
    this.previous.onclick = () => this.find(true);
    this.next.onclick = () => this.find(false);
    for (const button of [this.previous, this.next]) {
      button.onpointerdown = event => event.preventDefault();
    }

    // Intercept the local shortcut before xterm translates it into remote input.
    document.addEventListener('keydown', event => {
      const modifier = usesCommandKey ? event.metaKey && !event.ctrlKey && !event.shiftKey
        : event.ctrlKey && event.shiftKey && !event.metaKey;
      if (!this.terminal || event.isComposing || event.keyCode === 229 || !modifier || event.altKey
        || event.key.toLowerCase() !== 'f' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopPropagation();
      this.open();
    }, true);
  }

  setTerminal(terminal?: Terminal) {
    if (this.terminal === terminal) return;
    this.close(false);
    this.terminal = terminal;
  }

  refreshResults() {
    if (!this.terminal || !this.addon || !this.lastQuery) return;
    // A scrollback limit change can trim lines without firing a resize. Rebuild
    // the addon's line cache along with its decorations.
    this.addon.dispose();
    this.addon = this.createAddon(this.terminal);
    this.addon.findNext(this.lastQuery, { decorations, incremental: true });
  }

  private createAddon(terminal: Terminal) {
    const addon = new SearchAddon({ highlightLimit });
    terminal.loadAddon(addon);
    addon.onDidChangeResults(result => this.showResult(result));
    return addon;
  }

  fit(terminal: Terminal, fit: FitAddon) {
    const range = this.addon && terminal === this.terminal ? terminal.getSelectionPosition() : undefined;
    const cols = terminal.cols;
    const buffer = terminal.buffer.active;
    const marker = range ? terminal.registerMarker(range.start.y - buffer.baseY - buffer.cursorY) : undefined;
    fit.fit();
    // xterm drops the selection on a height change. Keep the active match anchored
    // when the keyboard or the exit banner changes the number of visible rows.
    if (range && marker && !marker.isDisposed && cols === terminal.cols && !terminal.hasSelection()) {
      const length = (range.end.y - range.start.y) * cols + range.end.x - range.start.x;
      terminal.select(range.start.x, marker.line, length);
    }
    marker?.dispose();
  }

  private open() {
    const terminal = this.terminal;
    if (!terminal) return;
    if (!this.addon) {
      this.addon = this.createAddon(terminal);
      this.bar.hidden = false;
      this.toggle.setAttribute('aria-expanded', 'true');
      // Reflow before selecting a match, since a PTY resize clears its selection.
      this.fitTerminal();
      this.input.value = this.terms.get(terminal) ?? '';
      this.update();
    }
    this.input.focus();
    this.input.select();
  }

  private close(focusTerminal: boolean) {
    if (!this.addon) return;
    this.addon.dispose();
    this.addon = undefined;
    if (this.terminal) {
      this.terms.set(this.terminal, this.input.value);
      if (this.lastQuery && this.terminal.element?.isConnected) this.terminal.clearSelection();
    }
    this.lastQuery = '';
    this.input.value = '';
    this.bar.hidden = true;
    this.toggle.setAttribute('aria-expanded', 'false');
    this.showResult({ resultIndex: -1, resultCount: 0 });
    if (focusTerminal) this.terminal?.focus();
  }

  private update() {
    if (!this.addon || this.lastQuery === this.input.value) return;
    this.lastQuery = this.input.value;
    this.addon.findNext(this.lastQuery, { decorations, incremental: true });
  }

  private find(backwards: boolean) {
    if (!this.addon || !this.input.value) return;
    if (backwards) this.addon.findPrevious(this.input.value, { decorations });
    else this.addon.findNext(this.input.value, { decorations });
  }

  private showResult({ resultIndex, resultCount }: ISearchResultChangeEvent) {
    this.previous.disabled = this.next.disabled = resultCount === 0;
    const count = resultCount === highlightLimit ? `${highlightLimit}+` : String(resultCount);
    if (!this.input.value) this.status.textContent = '';
    else if (!resultCount) this.status.textContent = '无匹配';
    else this.status.textContent = resultIndex < 0 ? `${count} 处` : `${resultIndex + 1} / ${count}`;
  }
}
