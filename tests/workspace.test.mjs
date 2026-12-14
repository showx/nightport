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
  browser = await chromium.launch({ executablePath: process.env.SHELLX_TEST_CHROMIUM });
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
  ].map(host => ({ ...host, address: host.id + '.test', port: 22, username: 'test', identityFile: null }));
  const channels = new Map();
  const sizes = [];
  window.fixture = { channels, sizes, writes: [], acknowledged: 0 };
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
          const host = { ...args.input, id: args.id || 'imported', favorite: false,
            identityFile: args.keyData ? 'keys/test-key' : args.input.identityFile };
          hosts.push(host);
          return host;
        }
        case 'set_host_favorite':
          hosts.find(host => host.id === args.id).favorite = args.favorite;
          return;
        case 'open_session':
          channels.set(args.sessionId, args.events);
          sizes.push({ cols: args.cols, rows: args.rows });
          args.events.onmessage({ type: 'output', data: btoa('status: ready\r\nstatus: done\r\n') });
          return;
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

for (const mobile of [false, true]) {
  test(`主机筛选、会话查找、设置与重连（${mobile ? '移动' : '桌面'}）`, async t => {
    const page = await openWorkspace(t, mobile ? devices['Pixel 7'] : undefined);

    await page.selectOption('#group-filter', { label: '开发' });
    await page.click('#favorite-filter');
    await page.locator('#no-results').waitFor();
    await page.click('#clear-search');
    await page.click('#favorite-alpha');
    await page.click('#favorite-filter');
    await page.fill('#host-search', '开发');
    assert.deepEqual(await page.locator('.host-info h2').allTextContents(), ['主机 A']);
    await page.click('.connect');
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
    await page.click('#nav-terminal');
    await page.click('#open-terminal-settings');
    assert.equal(await page.inputValue('#terminal-font-size'), '20');
    assert.equal(await page.inputValue('#terminal-scrollback'), '5000');
    await page.click('#default-terminal-settings');
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await page.click('#open-terminal-settings');
    assert.equal(await page.inputValue('#terminal-font-size'), '20');
  });
}

for (const desktopIPad of [false, true]) {
  test(`iOS 私钥导入、隐私政策与触屏终端（${desktopIPad ? 'iPad 桌面模式' : 'iPhone'}）`, async t => {
    const options = desktopIPad
      ? { ...devices['iPad Pro 11'], userAgent: devices['Desktop Safari'].userAgent }
      : devices['iPhone 13'];
    const page = await openWorkspace(t, options, desktopIPad);
    assert.equal(await page.textContent('#device-platform'), 'iOS');
    await page.click('#open-privacy');
    await page.getByRole('heading', { name: 'ShellX 隐私政策' }).waitFor();
    assert.ok((await page.textContent('#privacy-content')).includes('私钥'));
    await page.click('#privacy-dialog button[autofocus]');
    await page.click('#new-host');
    assert.equal(await page.isVisible('#identity-path'), false);
    assert.equal(await page.isVisible('#pick-key'), true);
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
    await row.getByRole('button', { name: '编辑 移动测试' }).click();
    assert.equal(await page.textContent('#key-name'), '已导入私钥');
    assert.equal(await page.isVisible('#forget-key'), true);
    await page.click('#host-dialog [data-dismiss]');
    await row.getByRole('button', { name: '连接', exact: true }).click();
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

test('粘贴时核对含换行的文本，保留终端的括号粘贴模式', async t => {
  const page = await openWorkspace(t);
  await page.locator('.connect').first().click();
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
  await page.locator('.connect').first().click();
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
