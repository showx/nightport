import { Channel, invoke } from '@tauri-apps/api/core';
import { terminalColors } from './appearance';
import { LoginDialog, type LoginPrompt } from './login';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { defaultTerminalSettings, installTerminalSettings } from './terminal-settings';
import { TerminalSearch } from './terminal-search';
import '@xterm/xterm/css/xterm.css';
import { button, el, endpoint, errorText, iconButton, isIOS, isMobile, type Host } from './ui';

type SessionEvent = { type: 'prompt'; prompt: LoginPrompt } | { type: 'output'; data: string } | { type: 'exit'; message: string };
type Phase = 'starting' | 'open' | 'ended';
const phaseLabel: Record<Phase, string> = {
  starting: '正在连接', open: isMobile ? '已连接' : 'SSH 进程运行中', ended: '已结束',
};
const maxPendingInput = 1024 * 1024;
interface Session {
  id: string;
  tabId: string;
  host: Host;
  terminal: Terminal;
  fit: FitAddon;
  pane: HTMLDivElement;
  tab: HTMLDivElement;
  tabButton: HTMLButtonElement;
  tabStatus: HTMLSpanElement;
  phase: Phase;
  prompt?: LoginPrompt;
  passwordAsked?: boolean;
  message: string;
  closed: boolean;
  started: Promise<void>;
  writes: Promise<void>;
  pendingInput: number;
  lastSize: string;
  resizing: boolean;
  closing: boolean;
}

function newSessionId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // Some WebViews expose randomUUID only on HTTPS. getRandomValues is also
  // available on local app schemes. Rust accepts the compact UUID spelling.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

// Slice on character boundaries so an IPC chunk cannot split a surrogate pair.
function* inputChunks(data: string) {
  let i = 0;
  while (i < data.length) {
    let end = Math.min(i + 4096, data.length);
    if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
    yield data.slice(i, end);
    i = end;
  }
}

export class Terminals {
  readonly preferencesReady: Promise<void>;
  private readonly login = new LoginDialog();
  private sessions = new Map<string, Session>();
  private selected?: Session;
  private resizeFrame = 0;
  private visible = false;
  private preferences = defaultTerminalSettings;
  private readonly search = new TerminalSearch(() => this.selected?.fit.fit());
  private readonly pasteDialog = el<HTMLDialogElement>('paste-dialog');
  private pendingPaste?: { session: Session; text: string };

  constructor(
    private showTerminals: () => void,
    private notify: (message: string) => void,
    private savedHost: (id: string) => Host | undefined,
  ) {
    // If a settings sheet is already open, wait for it to close.
    document.addEventListener('close', () => this.showPrompt(), true);
    new ResizeObserver(() => this.scheduleFit()).observe(el('terminal-panes'));
    this.preferencesReady = installTerminalSettings(() => this.preferences, settings => {
      const scrollbackChanged = this.preferences.scrollback !== settings.scrollback;
      this.preferences = settings;
      for (const session of this.sessions.values()) session.terminal.options = settings;
      if (scrollbackChanged) this.search.refreshResults();
      this.scheduleFit();
    }, this.notify);
    if (isMobile) this.installTouchKeys();
    const preview = el<HTMLTextAreaElement>('paste-preview');
    const details = el<HTMLDetailsElement>('paste-details');
    details.ontoggle = () => { preview.value = details.open ? this.pendingPaste?.text ?? '' : ''; };
    this.pasteDialog.addEventListener('close', () => {
      // The WebView queues close events. A new paste may already have reopened the dialog.
      if (this.pasteDialog.open) return;
      this.pendingPaste = undefined;
      details.open = false;
      preview.value = '';
    });
    el('paste-confirm').onclick = () => {
      const paste = this.pendingPaste;
      this.pendingPaste = undefined;
      this.pasteDialog.close();
      if (paste && this.isPasteTarget(paste.session)) {
        paste.session.terminal.paste(paste.text);
      }
    };
    el('reconnect').onclick = () => void this.reconnect();
    this.refresh();
  }
  private installTouchKeys() {
    const toolbar = el('terminal-keys');
    if (isIOS) {
      const keyboard = el<HTMLButtonElement>('terminal-keyboard');
      // WebKit blurs xterm on the synthesized mousedown before it dispatches click.
      keyboard.onmousedown = event => event.preventDefault();
      keyboard.onclick = () => {
        const terminal = this.selected?.terminal;
        if (terminal?.textarea === document.activeElement) terminal.blur();
        else terminal?.focus();
      };
    }
    const keys = [
      ['Esc', 'Escape', '\x1b'], ['Tab', 'Tab', '\t'], ['Ctrl+C', '中断 Ctrl+C', '\x03'],
      ['←', '向左', 'D'], ['↓', '向下', 'B'], ['↑', '向上', 'A'], ['→', '向右', 'C'],
    ];
    for (const [label, name, sequence] of keys) {
      const key = button(label, 'terminal-key', () => {
        const s = this.selected;
        if (!s || s.phase === 'ended') return;
        const isArrow = /^[A-D]$/.test(sequence);
        const prefix = s.terminal.modes.applicationCursorKeysMode ? '\x1bO' : '\x1b[';
        this.input(s, isArrow ? prefix + sequence : sequence, false);
        s.terminal.focus();
      });
      key.setAttribute('aria-label', name);
      // Keep the software keyboard attached to xterm while tapping the key strip.
      key.addEventListener('pointerdown', e => e.preventDefault());
      toolbar.append(key);
    }
  }
  refreshColors() {
    const colors = terminalColors();
    for (const { terminal } of this.sessions.values()) {
      terminal.options.theme = { ...terminal.options.theme, ...colors };
    }
  }
  setVisible(visible: boolean) {
    this.visible = visible;
    this.search.setTerminal(visible ? this.selected?.terminal : undefined);
    this.showPrompt();
    if (visible && this.selected) {
      this.scheduleFit();
      if (this.selected.phase === 'open') this.selected.terminal.focus();
    }
  }
  connect(host: Host) {
    this.showTerminals();
    this.startSession(host);
  }
  private async reconnect() {
    const previous = this.selected;
    if (!previous || previous.phase !== 'ended' || !await this.stop(previous)) return;
    const host = this.savedHost(previous.host.id);
    if (!host) {
      previous.closing = false;
      this.refresh();
      this.notify('这台主机的配置已删除，请从主机库添加。');
      return;
    }
    this.startSession(host, previous);
  }
  private startSession(host: Host, previous?: Session) {
    const id = newSessionId();
    // Keep the tab's position and identity across independent SSH processes.
    const tabId = previous?.tabId ?? id;
    const activate = !previous || this.selected === previous;
    const pane = document.createElement('div');
    pane.className = 'terminal-pane';
    pane.setAttribute('aria-label', host.name);
    el('terminal-panes').append(pane);
    const terminal = new Terminal({
      ...this.preferences, lineHeight: 1.22,
      fontFamily: '"SFMono-Regular", Consolas, Menlo, monospace',
      // The pinned search addon uses xterm's decoration API to highlight matches.
      disableStdin: isMobile, allowProposedApi: true, allowTransparency: false,
      theme: {
        ...terminalColors(), foreground: '#e3ebf2',
        black: '#26322c', brightBlack: '#8a9b8f',
        red: '#f49c8d', green: '#a7d791', yellow: '#e8d18c', blue: '#a2bee5',
        magenta: '#d6a8d7', cyan: '#88d5c9', white: '#e5ece5',
        brightRed: '#ffb4a1', brightGreen: '#c6f474', brightYellow: '#ffe3a3',
        brightBlue: '#bacfff', brightMagenta: '#eac4ef', brightCyan: '#abebe1', brightWhite: '#f7fbf5',
      },
      linkHandler: { activate() {}, allowNonHttpProtocols: false },
    });
    // Remote escape sequences have no reason to create clickable links or touch the system clipboard.
    terminal.parser.registerOscHandler(8, () => true);
    terminal.parser.registerOscHandler(52, () => true);
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    const tab = document.createElement('div');
    tab.className = 'tab';
    const tabButton = button('', 'tab-label', () => this.select(tabId), 'terminal');
    const tabName = document.createElement('span');
    tabName.className = 'tab-name';
    tabName.textContent = host.name;
    const tabStatus = document.createElement('span');
    tabStatus.className = 'tab-status';
    tabStatus.setAttribute('aria-hidden', 'true');
    tabButton.append(tabName, tabStatus);
    const close = iconButton(`关闭 ${host.name} 会话`, 'x', () => void this.close(tabId));
    tab.append(tabButton, close);
    if (previous) {
      terminal.resize(previous.terminal.cols, previous.terminal.rows);
      this.disposePane(previous);
      previous.tab.replaceWith(tab);
    } else {
      el('session-tabs').append(tab);
    }
    const session: Session = {
      id, tabId, host, terminal, fit, pane, tab, tabButton, tabStatus, phase: 'starting', message: '',
      closed: false, started: Promise.resolve(), writes: Promise.resolve(), pendingInput: 0,
      lastSize: '', resizing: false, closing: false,
    };
    this.sessions.set(tabId, session);
    this.updateTab(session);
    if (activate) this.select(tabId);
    else {
      pane.hidden = true;
      tabButton.setAttribute('aria-pressed', 'false');
    }
    terminal.open(pane);
    terminal.textarea?.setAttribute('aria-label', '终端输入');
    pane.addEventListener('paste', event => this.paste(session, event), true);
    if (activate && this.visible) {
      fit.fit();
      if (!isMobile) terminal.focus();
    }
    terminal.onData(data => this.input(session, data, false));
    // Legacy mouse reporting emits an 8-bit packet rather than UTF-8 text.
    terminal.onBinary(data => this.input(session, data, true));
    const events = new Channel<SessionEvent>();
    events.onmessage = event => this.receive(session, event);
    const { cols, rows } = terminal;
    session.lastSize = `${cols}x${rows}`;
    session.started = invoke<void>('open_session', { hostId: host.id, target: host, sessionId: id, events, cols, rows })
      .then(() => {
        if (isMobile || session.closed || session.phase === 'ended') return;
        session.phase = 'open';
        this.updateTab(session);
        this.refresh();
        this.scheduleFit();
      }).catch(e => this.end(session, errorText(e)));
  }
  private isPasteTarget(s: Session) {
    return this.visible && this.selected === s && !s.closed && !s.closing && s.phase === 'open';
  }
  private paste(s: Session, event: ClipboardEvent) {
    // Capture before xterm translates clipboard text into terminal keystrokes.
    event.preventDefault();
    event.stopPropagation();
    if (this.pasteDialog.open || !this.isPasteTarget(s)) return;
    const text = event.clipboardData?.getData('text/plain');
    if (!text) return;
    if (s.pendingInput + text.length > maxPendingInput) {
      this.notify('待发送的输入过长，请分段粘贴。');
      return;
    }
    // Preserve tabs and line endings. Other C0/C1 controls can act as terminal commands.
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) {
      this.notify('粘贴内容包含终端控制字符，请移除后再粘贴。');
      return;
    }
    if (!/[\r\n]/.test(text)) {
      s.terminal.paste(text);
      return;
    }
    this.pendingPaste = { session: s, text };
    el('paste-target').textContent = endpoint(s.host);
    el<HTMLDetailsElement>('paste-details').open = false;
    el<HTMLTextAreaElement>('paste-preview').value = '';
    this.pasteDialog.showModal();
  }
  private input(s: Session, data: string, binary: boolean) {
    if (s.closed || s.closing || s.phase === 'ended' || (isMobile && s.phase !== 'open') || !data) return;
    if (s.pendingInput + data.length > maxPendingInput) {
      this.notify('待发送的输入过长，请分段粘贴。');
      return;
    }
    s.pendingInput += data.length;
    s.writes = s.writes.then(async () => {
      await s.started;
      for (const chunk of inputChunks(data)) {
        if (s.closed || s.closing || s.phase !== 'open') return;
        await invoke('write_session', { sessionId: s.id, data: chunk, binary });
      }
    }).catch(e => this.fail(s, e)).finally(() => { s.pendingInput -= data.length; });
  }
  private showPrompt() {
    const s = this.visible ? this.selected : undefined;
    const prompt = s?.prompt;
    if (!s || s.closing || !prompt || prompt.kind === 'ready') {
      this.login.close();
      return;
    }
    if (document.querySelector('dialog[open]:not(#login-dialog)')) return;
    this.login.show(s.host, prompt, prompt.kind === 'password' && !!s.passwordAsked, answer => {
      if (s.closed || s.closing || s.prompt !== prompt) return;
      s.prompt = undefined;
      if (prompt.kind === 'password') s.passwordAsked = true;
      this.updateTab(s);
      this.refresh();
      void invoke('reply_prompt', { sessionId: s.id, promptId: prompt.id, answer }).catch(e => this.fail(s, e));
    });
  }
  private receive(s: Session, event: SessionEvent) {
    if (s.closed || s.phase === 'ended') return;
    if (event.type === 'prompt') {
      if (s.closing || !isMobile || s.phase !== 'starting') return;
      if (event.prompt.kind === 'ready') {
        s.prompt = undefined;
        s.phase = 'open';
        s.terminal.options.disableStdin = false;
      } else s.prompt = event.prompt;
      this.updateTab(s);
      this.refresh();
      this.scheduleFit();
      return;
    }
    if (event.type === 'exit') {
      this.end(s, event.message);
      return;
    }
    const raw = atob(event.data);
    const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
    s.terminal.write(bytes, () => {
      if (s.closed || s.closing || s.phase === 'ended') return;
      void invoke('ack_session', { sessionId: s.id, bytes: bytes.length }).catch(e => {
        if (!s.closed && !s.closing && s.phase !== 'ended') this.fail(s, e);
      });
    });
  }
  private end(s: Session, message: string) {
    if (s.closed || s.phase === 'ended') return;
    s.phase = 'ended';
    s.prompt = undefined;
    s.terminal.blur();
    if (this.pendingPaste?.session === s) this.pasteDialog.close();
    s.message = message || 'SSH 会话已结束。';
    s.terminal.options.disableStdin = true;
    this.updateTab(s);
    if (s === this.selected) this.refresh();
  }
  private fail(s: Session, error: unknown) {
    if (s.closed || s.closing || s.phase === 'ended') return;
    this.end(s, errorText(error));
    void invoke('close_session', { sessionId: s.id }).catch(() => {});
  }
  private async stop(s: Session): Promise<boolean> {
    if (s.closed || s.closing) return false;
    s.closing = true;
    this.refresh();
    await s.started;
    // Closing also retries cleanup after a failed write or resize. The native
    // command accepts session IDs whose processes have already exited.
    try { await invoke('close_session', { sessionId: s.id }); }
    catch (e) {
      s.closing = false;
      this.refresh();
      this.notify(`关闭会话失败：${errorText(e)}`);
      return false;
    }
    return true;
  }
  private async close(tabId: string) {
    const s = this.sessions.get(tabId);
    if (!s || !await this.stop(s)) return;
    const order = [...this.sessions.keys()];
    const index = order.indexOf(tabId);
    const next = order[index + 1] ?? order[index - 1];
    this.disposePane(s);
    s.tab.remove();
    this.sessions.delete(tabId);
    if (this.selected === s) {
      this.selected = undefined;
      if (next) this.select(next);
    }
    this.refresh();
    if (!this.selected && this.visible) el('go-hosts').focus();
  }
  private disposePane(s: Session) {
    if (this.selected === s) this.search.setTerminal(undefined);
    s.closed = true;
    s.terminal.dispose();
    s.pane.remove();
  }
  private select(tabId: string) {
    const s = this.sessions.get(tabId);
    if (!s) return;
    this.selected = s;
    for (const item of this.sessions.values()) {
      const current = item === s;
      item.pane.hidden = !current;
      item.tab.classList.toggle('selected', current);
      item.tabButton.setAttribute('aria-pressed', String(current));
    }
    this.refresh();
    if (this.visible) s.tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.scheduleFit();
    if (this.visible && s.terminal.element && s.phase === 'open') s.terminal.focus();
  }
  private updateTab(s: Session) {
    const status = s.prompt ? '待验证' : phaseLabel[s.phase];
    s.tabButton.title = `${endpoint(s.host)} · ${status}`;
    s.tabButton.setAttribute('aria-label', `${s.host.name}，${status}`);
    s.tabStatus.textContent = s.phase === 'open' ? '' : status;
    s.tabStatus.hidden = s.phase === 'open';
  }
  private refresh() {
    el('session-count').textContent = String(this.sessions.size);
    el('session-count').hidden = !this.sessions.size;
    el('choose-host').hidden = !this.sessions.size;
    el('terminal-workspace').hidden = !this.selected;
    el('terminal-page').classList.toggle('has-session', !!this.selected);
    el('no-sessions').hidden = !!this.selected;
    const s = this.selected;
    this.showPrompt();
    el('terminal-keys').hidden = !isMobile || s?.phase !== 'open';
    el('terminal-keyboard').hidden = !isIOS || s?.phase !== 'open';
    this.search.setTerminal(this.visible ? s?.terminal : undefined);
    if (!s) return;
    el('terminal-endpoint').textContent = el('terminal-endpoint').title = endpoint(s.host);
    el('terminal-status').textContent = s.prompt ? '待验证' : phaseLabel[s.phase];
    el('terminal-status').dataset.phase = s.phase;
    el('session-end').hidden = s.phase !== 'ended';
    el('session-end-text').textContent = s.message;
    el<HTMLButtonElement>('reconnect').disabled = s.closing;
  }
  private scheduleFit() {
    if (!this.visible || this.resizeFrame || !this.selected) return;
    this.resizeFrame = requestAnimationFrame(() => {
      this.resizeFrame = 0;
      const s = this.selected;
      if (!this.visible || !s || s.closed || !s.terminal.element) return;
      this.search.fit(s.terminal, s.fit);
      void this.syncSize(s);
    });
  }
  private async syncSize(s: Session) {
    if (s.resizing) return;
    s.resizing = true;
    try {
      while (!s.closed && !s.closing && s.phase === 'open') {
        const { cols, rows } = s.terminal;
        const size = `${cols}x${rows}`;
        if (size === s.lastSize) break;
        await invoke('resize_session', { sessionId: s.id, cols, rows });
        s.lastSize = size;
      }
    } catch (e) { this.fail(s, e); }
    finally { s.resizing = false; }
  }
}
