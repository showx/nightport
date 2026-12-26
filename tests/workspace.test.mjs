import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { chromium, devices } from 'playwright-core';
import { preview } from 'vite';

let server;
let browser;
before(async () => {
  const config = JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  server = await preview({ preview: {
    host: '127.0.0.1', port: 0,
    headers: { ...config.app.security.headers, 'Content-Security-Policy': config.app.security.csp },
  } });
  browser = await chromium.launch({ executablePath: process.env.NIGHTPORT_TEST_CHROMIUM });
});
after(async () => {
  await browser?.close();
  await server?.close();
});

// Keep xterm and the production UI real. Only the native IPC boundary is replaced.
function mockNativeCommands() {
  const hosts = [
    { id: 'alpha', name: '主机 A', group: '开发', favorite: false },
    { id: 'beta', name: '主机 B', group: null, favorite: true },
  ].map(host => ({ ...host, address: host.id + '.test', port: 22, username: 'test', badge: 'servers', identityFile: null }));
  const channels = new Map();
  const sizes = [];
  window.fixture = { channels, sizes, writes: [], replies: [], manualLogin: false, acknowledged: 0 };
  window.isTauri = true;
  let callbackId = 0;
  window.__TAURI_INTERNALS__ = {
    transformCallback: () => ++callbackId,
    unregisterCallback() {},
    async invoke(command, args) {
      switch (command) {
        case 'load_terminal_settings': return JSON.parse(sessionStorage.getItem('saved-settings') ?? 'null');
        case 'save_terminal_settings':
          if (window.fixture.saveError) throw Error(window.fixture.saveError);
          sessionStorage.setItem('saved-settings', JSON.stringify(args.settings));
          return;
        case 'list_hosts': return structuredClone(hosts);
        case 'save_host': {
          window.fixture.saved = args;
          const existing = hosts.findIndex(host => host.id === args.id);
          const host = { ...args.input, id: args.id || 'imported', favorite: hosts[existing]?.favorite ?? false,
            identityFile: args.keyData ? 'keys/test-key' : args.input.identityFile };
          if (existing === -1) hosts.push(host);
          else hosts[existing] = host;
          return host;
        }
        case 'delete_host': {
          const index = hosts.findIndex(host => host.id === args.id);
          if (index === -1) throw Error('Unknown host');
          hosts.splice(index, 1);
          return;
        }
        case 'set_host_favorite':
          hosts.find(host => host.id === args.id).favorite = args.favorite;
          return;
        case 'open_session':
          channels.set(args.sessionId, args.events);
          sizes.push({ cols: args.cols, rows: args.rows });
          if (/Android|iPhone|iPad|iPod/.test(navigator.userAgent)
              || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
            if (window.fixture.manualLogin) return;
            args.events.onmessage({ type: 'prompt', prompt: { kind: 'ready', id: 1 } });
          }
          args.events.onmessage({ type: 'output', data: btoa('status: ready\r\nstatus: done\r\n') });
          return;
        case 'reply_prompt': window.fixture.replies.push(args); return;
        case 'close_session': channels.delete(args.sessionId); return;
        case 'resize_session': sizes.push(args); return;
        case 'ack_session': window.fixture.acknowledged += args.bytes; return;
        case 'write_session': window.fixture.writes.push(args); return;
        default: throw Error('Unexpected native command ' + command);
      }
    },
  };
}

async function openWorkspace(t, options = { viewport: { width: 1240, height: 820 } }, desktopIPad = false) {
  const page = await browser.newPage(options);
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(faults, []);
  });
  await page.addInitScript(mockNativeCommands);
  if (desktopIPad) await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.locator('#saved-library').waitFor();
  return page;
}

function hostCard(page, name) {
  return page.getByRole('button', { name: `连接 ${name}`, exact: true });
}

test('应用标题、图标和设置页使用相同的 NightPort 品牌', async t => {
  const page = await openWorkspace(t);
  assert.equal(await page.title(), 'NightPort');
  assert.equal(await page.locator('.dock .brand').innerText(), 'NightPort');
  const favicon = await page.locator('link[rel="icon"]').getAttribute('href');
  const images = await page.locator('.brand-icon').evaluateAll(async nodes => {
    await Promise.all(nodes.map(node => node.decode()));
    return nodes.map(node => [node.getAttribute('src'), node.naturalWidth, node.naturalHeight]);
  });
  assert.deepEqual(images, Array(3).fill([favicon, 1024, 1024]));
  await page.locator('#nav-settings').click();
  assert.match(await page.locator('.settings-brand').innerText(), /^NightPort\s/);
});

async function hostAction(page, name, action) {
  const row = page.locator('.host-row').filter({ has: hostCard(page, name) });
  await row.locator('.host-more').click();
  assert.equal(await page.textContent('#actions-name'), name);
  await page.locator(`#host-actions #${action}`).click();
  await page.locator('#host-actions').waitFor({ state: 'hidden' });
}

for (const mobile of [false, true]) {
  test(`主机筛选、会话查找、设置与重连（${mobile ? '移动' : '桌面'}）`, async t => {
    const page = await openWorkspace(t, mobile ? devices['Pixel 7'] : undefined);

    await page.selectOption('#group-filter', { label: '开发' });
    assert.deepEqual(await page.locator('.host-labels .host-name').allTextContents(), ['主机 A']);
    await page.fill('#host-search', 'beta.test');
    await page.locator('#no-results').waitFor();
    await page.click('#clear-search');
    await page.click('#favorite-filter');
    assert.deepEqual(await page.locator('.host-labels .host-name').allTextContents(), ['主机 B']);
    await page.click('#all-filter');
    await hostAction(page, '主机 A', 'toggle-favorite');
    await page.click('#favorite-filter');
    await page.fill('#host-search', 'alpha.test');
    assert.deepEqual(await page.locator('.host-labels .host-name').allTextContents(), ['主机 A']);
    await hostCard(page, '主机 A').click();
    await page.locator('#terminal-status[data-phase=open]').waitFor();

    // Applying a larger font must resize the PTY, even if the pane's box does not change.
    const columns = await page.evaluate(() => window.fixture.sizes.at(-1).cols);
    await page.click('#open-terminal-settings');
    await page.selectOption('#terminal-font-size', '20');
    await page.selectOption('#terminal-scrollback', '5000');
    await page.click('#terminal-settings-form button[type=submit]');
    await page.waitForFunction(old => window.fixture.sizes.at(-1).cols < old, columns);

    await page.click('#open-terminal-search');
    await page.fill('#terminal-query', 'status');
    await page.waitForFunction(() => /[12] \/ 2/.test(document.querySelector('#match-count').textContent));
    const first = await page.textContent('#match-count');
    await page.press('#terminal-query', 'Enter');
    assert.notEqual(await page.textContent('#match-count'), first);
    await page.press('#terminal-query', 'Shift+Enter');
    assert.equal(await page.textContent('#match-count'), first);
    await page.evaluate(() => window.fixture.channels.values().next().value.onmessage({ type: 'exit', message: '连接结束' }));
    await page.locator('#session-end').waitFor();
    await page.fill('#terminal-query', 'done');
    await page.waitForFunction(() => document.querySelector('#match-count').textContent === '1 / 1');
    const oldId = await page.evaluate(() => window.fixture.channels.keys().next().value);
    await page.click('#reconnect');
    await page.locator('#terminal-status[data-phase=open]').waitFor();
    assert.equal(await page.locator('.tab').count(), 1);
    assert.notEqual(await page.evaluate(() => window.fixture.channels.keys().next().value), oldId);
    assert.equal(await page.locator('#terminal-search').isVisible(), false);

    await page.reload();
    await page.click('#nav-settings');
    await page.click('#settings-preferences');
    assert.equal(await page.inputValue('#terminal-font-size'), '20');
    assert.equal(await page.inputValue('#terminal-scrollback'), '5000');
    await page.click('#default-terminal-settings');
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.click('#settings-preferences');
    assert.equal(await page.inputValue('#terminal-font-size'), '20');
  });
}

for (const desktopIPad of [false, true]) {
  test(`iOS 私钥导入、隐私政策与触屏终端（${desktopIPad ? 'iPad 桌面模式' : 'iPhone'}）`, async t => {
    const options = desktopIPad
      ? { ...devices['iPad Pro 11'], userAgent: devices['Desktop Safari'].userAgent }
      : devices['iPhone 13'];
    const page = await openWorkspace(t, options, desktopIPad);
    await page.click('#nav-settings');
    assert.equal(await page.textContent('#device-platform'), 'iOS');
    await page.click('#open-guide');
    await page.locator('#guide-dialog [data-dismiss]').click();
    await page.click('#open-privacy');
    await page.getByRole('heading', { name: 'NightPort 隐私政策' }).waitFor();
    assert.ok((await page.textContent('#privacy-content')).includes('私钥'));
    await page.click('#privacy-dialog button[autofocus]');
    await page.click('#nav-hosts');
    await page.click('#new-host');
    assert.equal(await page.isVisible('#identity-path'), false);
    assert.equal(await page.isVisible('#pick-key'), true);
    await page.click('#badge-cloud');
    await page.fill('#name', '移动测试');
    await page.fill('#address', 'ios.example');
    await page.fill('#username', 'demo');
    await page.locator('#key-file').setInputFiles({
      name: 'fixture-key', mimeType: 'application/octet-stream', buffer: Buffer.from('file import fixture'),
    });
    assert.equal(await page.textContent('#key-name'), 'fixture-key');
    await page.click('#save-host');
    const row = page.locator('.host-row').filter({ hasText: '移动测试' });
    await row.waitFor();
    const saved = await page.evaluate(() => window.fixture.saved);
    assert.equal(saved.keyData, Buffer.from('file import fixture').toString('base64'));
    assert.equal(saved.input.identityFile, null);
    assert.equal(saved.input.badge, 'cloud');
    assert.equal(await row.locator('.host-emblem').getAttribute('data-badge'), 'cloud');
    await hostAction(page, '移动测试', 'edit-host');
    assert.equal(await page.getAttribute('#badge-cloud', 'aria-pressed'), 'true');
    assert.equal(await page.textContent('#key-name'), '已导入私钥');
    assert.equal(await page.isVisible('#forget-key'), true);
    await page.click('#host-dialog .dialog-heading [data-dismiss]');
    await hostCard(page, '移动测试').click();
    await page.locator('#terminal-status[data-phase=open]').waitFor();
    assert.equal(await page.isVisible('#terminal-keyboard'), true);
    await page.getByRole('button', { name: 'Tab', exact: true }).tap();
    await page.getByRole('button', { name: '向上' }).tap();
    await page.waitForFunction(() => window.fixture.writes.length === 2);
    assert.deepEqual(await page.evaluate(() => window.fixture.writes.map(write => write.data)), ['\t', '\x1b[A']);
    await page.tap('#terminal-keyboard');
    assert.equal(await page.locator('.xterm-helper-textarea:focus').count(), 0);
    await page.tap('#terminal-keyboard');
    assert.equal(await page.locator('.xterm-helper-textarea:focus').count(), 1);
  });
}

test('主机菜单的编辑和删除只影响选中的主机', async t => {
  const page = await openWorkspace(t);
  await hostAction(page, '主机 B', 'edit-host');
  assert.equal(await page.inputValue('#address'), 'beta.test');
  await page.fill('#name', '已改名');
  await page.click('#save-host');
  await hostCard(page, '已改名').waitFor();
  await hostAction(page, '已改名', 'delete-host');
  await page.locator('#delete-dialog button[data-dismiss].secondary').click();
  assert.equal(await hostCard(page, '已改名').isVisible(), true);
  await hostAction(page, '已改名', 'delete-host');
  await page.click('#delete-confirm');
  await hostCard(page, '已改名').waitFor({ state: 'detached' });
  await page.locator('#delete-dialog').waitFor({ state: 'hidden' });
  await hostCard(page, '主机 A').waitFor();
  assert.deepEqual(await page.locator('.host-labels .host-name').allTextContents(), ['主机 A']);
});

const hostKey = {
  kind: 'hostKey', endpoint: 'alpha.test', algorithm: 'ssh-ed25519',
  fingerprint: 'SHA256:0123456789abcdefghijklmnopqrstuvwxyzABCDEFG',
};
const password = { kind: 'password', username: 'test', address: 'alpha.test' };

async function startMobileLogin(t, device) {
  const page = await openWorkspace(t, devices[device]);
  await page.evaluate(() => { window.fixture.manualLogin = true; });
  await hostCard(page, '主机 A').tap();
  await page.waitForFunction(() => window.fixture.channels.size === 1);
  const sessionId = await page.evaluate(() => window.fixture.channels.keys().next().value);
  const emit = event => page.evaluate(({ sessionId, event }) => {
    window.fixture.channels.get(sessionId).onmessage(event);
  }, { sessionId, event });
  const ask = async (id, prompt) => {
    await emit({ type: 'prompt', prompt: { ...prompt, id } });
    await page.locator('#login-dialog').waitFor();
  };
  const exit = async () => {
    await emit({ type: 'exit', message: '连接结束' });
    await page.locator('#session-end').waitFor();
    await page.locator('#login-dialog').waitFor({ state: 'hidden' });
  };
  return { page, sessionId, emit, ask, exit };
}

test('iOS 单独提交主机信任、私钥口令、密码和交互式认证，登录后才发送终端输入', async t => {
  const { page, sessionId, emit, ask } = await startMobileLogin(t, 'iPhone 13');
  const answer = page.locator('#login-answer');
  const confirm = page.locator('#login-confirm');
  await ask(1, hostKey);
  assert.equal(await answer.isVisible(), false);
  assert.equal(await page.textContent('#login-fingerprint'), hostKey.fingerprint);
  assert.ok((await page.textContent('#login-algorithm')).includes(hostKey.algorithm));
  assert.equal(await confirm.textContent(), '信任并连接');
  await confirm.tap();
  await page.locator('#login-dialog').waitFor({ state: 'hidden' });

  const prompts = [
    [{ kind: 'passphrase' }, '  私钥口令  '],
    [password, '  test-pass  '],
    [{ kind: 'interactive', prompt: 'Token <b>code</b>', context: 'Second factor', echo: false }, '000123'],
    [{ kind: 'interactive', prompt: 'Account', context: '', echo: true }, 'test'],
  ];
  for (const [i, [prompt, value]] of prompts.entries()) {
    await ask(i + 2, prompt);
    assert.equal(await answer.inputValue(), '');
    assert.equal(await answer.getAttribute('type'), prompt.echo ? 'text' : 'password');
    if (prompt.kind === 'interactive') {
      assert.ok((await page.textContent('#login-label')).includes(prompt.prompt));
      assert.equal(await page.locator('#login-label b').count(), 0);
    }
    await answer.fill(value);
    await confirm.tap();
    await page.locator('#login-dialog').waitFor({ state: 'hidden' });
    assert.equal(await answer.inputValue(), '');
  }
  await emit({ type: 'prompt', prompt: { kind: 'ready', id: 6 } });
  await page.locator('#terminal-status[data-phase=open]').waitFor();
  const replies = ['yes', ...prompts.map(([, value]) => value)]
    .map((answer, i) => ({ sessionId, promptId: i + 1, answer }));
  assert.deepEqual(await page.evaluate(() => window.fixture.replies), replies);
  assert.deepEqual(await page.evaluate(() => window.fixture.writes), []);
  await page.getByRole('button', { name: 'Tab', exact: true }).tap();
  await page.waitForFunction(() => window.fixture.writes.length > 0);
  assert.deepEqual(await page.evaluate(() => window.fixture.writes.map(w => w.data)), ['\t']);
});

test('Android 拒绝服务器指纹仅发送取消答复，收到退出事件后可重连', async t => {
  const { page, sessionId, ask, exit } = await startMobileLogin(t, 'Pixel 7');
  await ask(1, hostKey);
  await page.tap('#login-cancel');
  await page.waitForFunction(() => window.fixture.replies.length > 0);
  assert.deepEqual(await page.evaluate(() => window.fixture.replies), [{ sessionId, promptId: 1, answer: null }]);
  assert.equal(await page.isVisible('#reconnect'), false);
  await exit();
  assert.equal(await page.isVisible('#reconnect'), true);
  assert.deepEqual(await page.evaluate(() => window.fixture.writes), []);
});

test('登录时远端断开会清空未提交的密码并关闭对话框', async t => {
  const { page, ask, exit } = await startMobileLogin(t, 'iPhone 13');
  await ask(1, password);
  await page.fill('#login-answer', 'unsent secret');
  await exit();
  assert.equal(await page.inputValue('#login-answer'), '');
  assert.deepEqual(await page.evaluate(() => window.fixture.replies), []);
  assert.deepEqual(await page.evaluate(() => window.fixture.writes), []);
});

test('粘贴时核对含换行的文本，保留终端的括号粘贴模式', async t => {
  const page = await openWorkspace(t);
  await hostCard(page, '主机 A').click();
  await page.locator('#terminal-status[data-phase=open]').waitFor();
  const paste = text => page.locator('.xterm-helper-textarea').evaluate((input, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', value);
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, text);
  const sent = () => page.evaluate(() => window.fixture.writes.map(write => write.data));

  await paste('single');
  await page.waitForFunction(() => window.fixture.writes.length === 1);
  await paste('first\nsecond');
  await page.locator('#paste-dialog').waitFor();
  assert.equal(await page.textContent('#paste-target'), 'test@alpha.test:22');
  assert.equal(await page.locator('#paste-dialog [autofocus]').evaluate(button => button === document.activeElement), true);
  await page.click('#paste-details summary');
  await page.waitForFunction(() => document.querySelector('#paste-preview').value === 'first\nsecond');
  await page.press('#paste-preview', 'Escape');
  assert.deepEqual(await sent(), ['single']);

  await paste('second\n');
  await page.click('#paste-confirm');
  await page.waitForFunction(() => window.fixture.writes.length === 2);
  assert.deepEqual(await sent(), ['single', 'second\r']);
  await paste('bell\x07');
  await page.locator('#toast').filter({ hasText: '控制字符' }).waitFor();
  assert.deepEqual(await sent(), ['single', 'second\r']);

  // Interactive editors request bracketed paste to receive literal multiline input.
  const before = await page.evaluate(() => {
    const count = window.fixture.acknowledged;
    window.fixture.channels.values().next().value.onmessage({ type: 'output', data: btoa('\x1b[?2004h') });
    return count;
  });
  await page.waitForFunction(count => window.fixture.acknowledged > count, before);
  await paste('first\nsecond');
  await page.locator('#paste-dialog').waitFor();
  assert.deepEqual(await sent(), ['single', 'second\r']);
  await page.click('#paste-confirm');
  await page.waitForFunction(() => window.fixture.writes.length === 3);
  assert.equal((await sent()).at(-1), '\x1b[200~first\rsecond\x1b[201~');
  assert.equal(await page.isVisible('#paste-dialog'), false);

  await paste('pending\n');
  await page.click('#paste-details summary');
  await page.waitForFunction(() => document.querySelector('#paste-preview').value === 'pending\n');
  await page.evaluate(() => window.fixture.channels.values().next().value.onmessage({ type: 'exit', message: '连接结束' }));
  await page.locator('#paste-dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('#paste-preview').value === '');
  await page.click('#reconnect');
  await page.locator('#terminal-status[data-phase=open]').waitFor();
  assert.equal((await sent()).length, 3);
});

test('缩短回滚长度后更新已打开的搜索结果', async t => {
  const page = await openWorkspace(t);
  await hostCard(page, '主机 A').click();
  await page.locator('#terminal-status[data-phase=open]').waitFor();
  await page.evaluate(() => {
    const output = 'earliest line\r\n' + 'newer line\r\n'.repeat(1400);
    window.fixture.channels.values().next().value.onmessage({ type: 'output', data: btoa(output) });
  });
  await page.click('#open-terminal-search');
  await page.fill('#terminal-query', 'earliest');
  await page.waitForFunction(() => document.querySelector('#match-count').textContent === '1 / 1');
  await page.click('#open-terminal-settings');
  await page.selectOption('#terminal-scrollback', '1000');
  await page.click('#terminal-settings-form button[type=submit]');
  await page.waitForFunction(() => document.querySelector('#match-count').textContent === '无匹配');
  assert.equal(await page.locator('#next-match').isDisabled(), true);
});

test('终端设置写入失败时保留编辑内容，可重试保存', async t => {
  const page = await openWorkspace(t);
  await page.click('#nav-terminal');
  await page.click('#open-terminal-settings');
  await page.selectOption('#terminal-font-size', '18');
  await page.evaluate(() => { window.fixture.saveError = '磁盘写入失败'; });
  const apply = page.getByRole('button', { name: '应用设置' });
  await apply.click();
  await page.locator('#terminal-settings-error').waitFor();
  assert.equal(await page.inputValue('#terminal-font-size'), '18');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('saved-settings')), null);
  await page.evaluate(() => { delete window.fixture.saveError; });
  await apply.click();
  await page.locator('#terminal-settings').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem('saved-settings')).fontSize), 18);
});

test('后台标签的登录请求只在切回对应终端后显示', async t => {
  const { page, sessionId, emit } = await startMobileLogin(t, 'iPhone 13');
  await page.tap('#nav-hosts');
  await hostCard(page, '主机 B').tap();
  await emit({ type: 'prompt', prompt: { ...password, id: 1 } });
  assert.equal(await page.isVisible('#login-dialog'), false);
  await page.locator('.tab-label').first().tap();
  await page.locator('#login-dialog').waitFor();
  assert.equal(await page.textContent('#login-host'), 'test@alpha.test:22');
  await page.fill('#login-answer', 'temporary');
  await page.press('#login-answer', 'Escape');
  await page.locator('#login-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.inputValue('#login-answer'), '');
  assert.deepEqual(await page.evaluate(() => window.fixture.replies), [{ sessionId, promptId: 1, answer: null }]);
  assert.deepEqual(await page.evaluate(() => window.fixture.writes), []);
});

test('窄屏首次使用引导和终端设置预览', async t => {
  const page = await openWorkspace(t, { ...devices['iPhone 13'], viewport: { width: 320, height: 568 } });
  for (const name of ['主机 A', '主机 B']) {
    await hostAction(page, name, 'delete-host');
    await page.click('#delete-confirm');
    await page.locator('#delete-dialog').waitFor({ state: 'hidden' });
  }
  for (const [width, height] of [[667, 375], [852, 393], [320, 568]]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(() => {
      const main = document.querySelector('#hosts-page');
      const last = document.querySelector('#welcome-import').getBoundingClientRect();
      return main.scrollWidth <= main.clientWidth && last.bottom <= main.getBoundingClientRect().bottom;
    });
  }
  await page.tap('#welcome-add');
  await page.locator('#host-form').waitFor();
  assert.equal(await page.locator('#host-dialog').evaluate(d => d.scrollWidth <= d.clientWidth), true);
  await page.click('#host-dialog .dialog-heading [data-dismiss]');
  await page.tap('#nav-settings');
  await page.tap('#settings-preferences');
  await page.selectOption('#terminal-font-size', '24');
  await page.selectOption('#terminal-cursor-style', 'underline');
  const sample = page.locator('.terminal-sample');
  assert.equal(await sample.getAttribute('data-cursor'), 'underline');
  assert.equal(await sample.evaluate(el => getComputedStyle(el).fontSize), '24px');
  assert.equal(await page.locator('#terminal-settings').evaluate(d => d.scrollWidth <= d.clientWidth), true);
  await page.getByRole('button', { name: '取消', exact: true }).tap();
  assert.equal(await page.textContent('#preferences-summary'), '14 px');
});

test('从 SSH 命令填写主机，核对并保存前不创建主机或建立连接', async t => {
  const page = await openWorkspace(t, devices['iPhone 13']);
  await page.tap('#library-import');
  const input = page.locator('#ssh-command');
  await input.fill('ssh test@work.example\nwhoami');
  await page.tap('#import-form [type=submit]');
  await page.locator('#import-error').waitFor();
  assert.equal(await page.isVisible('#host-dialog'), false);
  await input.fill('ssh -p 2200 test@work.example');
  await page.tap('#import-form [type=submit]');
  await page.locator('#host-dialog').waitFor();
  // The dialog close event is queued, even when the next sheet is already open.
  await page.waitForFunction(() => !document.querySelector('#ssh-command').value);
  assert.equal(await page.inputValue('#name'), 'work.example');
  assert.equal(await page.inputValue('#address'), 'work.example');
  assert.equal(await page.inputValue('#username'), 'test');
  assert.equal(await page.inputValue('#port'), '2200');
  assert.equal(await page.evaluate(() => window.fixture.saved), undefined);
  await page.fill('#name', '工作机');
  await page.tap('#save-host');
  await hostCard(page, '工作机').waitFor();
  assert.equal(await page.evaluate(() => window.fixture.channels.size), 0);
  assert.equal(await page.evaluate(() => window.fixture.saved.input.port), 2200);
  await page.tap('#library-import');
  await input.fill('ssh invalid');
  await page.tap('#import-dialog .secondary');
  await page.waitForFunction(() => !document.querySelector('#ssh-command').value);
});

test('外观可从设置切换并在重启后保留，首页和终端共用配色', async t => {
  const page = await openWorkspace(t, devices['iPhone 13']);
  await hostCard(page, '主机 A').tap();
  await page.locator('#terminal-status[data-phase=open]').waitFor();
  await page.tap('#nav-settings');
  await page.tap('#themes [data-theme=ember]');
  const theme = () => page.getAttribute('html', 'data-theme');
  assert.equal(await theme(), 'ember');
  await page.tap('#nav-terminal');
  assert.equal(await page.locator('.xterm-viewport').evaluate(e => getComputedStyle(e).backgroundColor), 'rgb(16, 15, 25)');
  await page.reload();
  await page.locator('#saved-library').waitFor();
  assert.equal(await theme(), 'ember');
  for (const name of ['主机 A', '主机 B']) {
    await hostAction(page, name, 'delete-host');
    await page.tap('#delete-confirm');
    await page.locator('#delete-dialog').waitFor({ state: 'hidden' });
  }
  await page.tap('#cycle-theme');
  assert.equal(await theme(), 'iris');
  await page.tap('#welcome-import');
  await page.locator('#ssh-command').waitFor();
  await page.tap('#import-dialog .secondary');
  await page.tap('#nav-settings');
  assert.equal(await page.getAttribute('#themes [aria-pressed=true]', 'data-theme'), 'iris');
});
