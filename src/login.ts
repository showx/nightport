import { el, endpoint, icon, type Host } from './ui';

export type LoginPrompt = { id: number } & (
  | { kind: 'hostKey'; endpoint: string; algorithm: string; fingerprint: string }
  | { kind: 'password'; username: string; address: string }
  | { kind: 'passphrase' }
  | { kind: 'interactive'; prompt: string; context: string; echo: boolean }
  | { kind: 'ready' }
);

type Challenge = Exclude<LoginPrompt, { kind: 'ready' }>;

// Only structured native messages can open this dialog. Never infer a login
// request from terminal output, and never route a response through the PTY.
export class LoginDialog {
  private dialog = el<HTMLDialogElement>('login-dialog');
  private answer = el<HTMLInputElement>('login-answer');
  private current?: Challenge;
  private respond?: (value: string | null) => void;

  constructor() {
    this.dialog.oncancel = event => {
      event.preventDefault();
      this.finish(null);
    };
    el('login-cancel').onclick = () => this.finish(null);
    el('login-form').onsubmit = event => {
      event.preventDefault();
      if (this.current?.kind === 'hostKey') {
        // Only an explicit action on the trust button can accept a key.
        if (event.submitter === el('login-confirm')) this.finish('yes');
        return;
      }
      if (new TextEncoder().encode(this.answer.value).length > 4096 || this.answer.value.includes('\0')) {
        el('login-error').textContent = '输入不能包含空字符或超过 4096 字节。';
        el('login-error').hidden = false;
        return;
      }
      this.finish(this.answer.value);
    };
  }

  private finish(value: string | null) {
    const respond = this.respond;
    this.close();
    respond?.(value);
  }

  close() {
    if (!this.current) return;
    this.current = undefined;
    this.respond = undefined;
    this.answer.value = '';
    this.dialog.close();
    el('login-context').textContent = el('login-label').textContent = '';
    el('login-fingerprint').textContent = el('login-host').textContent = '';
  }

  show(host: Host, prompt: Challenge, retry: boolean, respond: (value: string | null) => void) {
    if (this.current === prompt) return;
    if (this.current) this.close();
    this.current = prompt;
    this.respond = respond;
    this.answer.value = '';
    const trust = prompt.kind === 'hostKey';
    this.answer.disabled = trust;
    el('login-icon').replaceChildren(icon(trust ? 'fingerprint' : 'key'));
    el('login-host').textContent = endpoint(host);
    el('login-key').hidden = !trust;
    el('login-fields').hidden = trust;
    el('login-error').hidden = !retry;
    el('login-error').textContent = retry ? '密码验证未通过，请重试。' : '';
    if (trust) {
      el('login-heading').textContent = '核对主机指纹';
      el('login-algorithm').textContent = prompt.algorithm;
      el('login-fingerprint').textContent = prompt.fingerprint;
      el('login-confirm').textContent = '信任并连接';
      el('login-help').textContent = '首次连接这台主机。请与管理员核对指纹，确认一致后再继续。';
    } else {
      const key = prompt.kind === 'passphrase';
      const interactive = prompt.kind === 'interactive';
      el('login-heading').textContent = key ? '解锁私钥' : interactive ? '交互式认证' : '登录主机';
      el('login-confirm').textContent = key ? '解锁' : interactive ? '继续' : '登录';
      el('login-help').textContent = key ? '口令仅用于在本机解锁私钥。'
        : interactive ? '以上问题来自这台服务器。请勿提供私钥口令。' : 'NightPort 不会保存你的登录密码。';
      this.answer.type = interactive && prompt.echo ? 'text' : 'password';
      el('login-label').textContent = interactive ? prompt.prompt || '服务器验证' : key ? '私钥口令' : '登录密码';
      el('login-context').textContent = interactive ? prompt.context : '';
    }
    this.dialog.showModal();
    if (!trust) this.answer.focus();
  }
}
