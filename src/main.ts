import { invoke, isTauri } from '@tauri-apps/api/core';
import { hostArt } from './host-art';
import { parseSshCommand } from './ssh-command';
import { installAppearance } from './appearance';
import { Terminals } from './sessions';
import privacyPolicy from '../docs/ios/privacy.txt?raw';
import {
  addressWithPort, badges, button, el, endpoint, errorText, icon, iconButton, installIcons,
  isAndroid, isIOS, isMobile, usesCommandKey, type Badge, type Host, type HostInput,
} from './ui';
import { version } from '../package.json';
import './style.css';
import './workspace.css';
import './library.css';
import './mobile.css';

installIcons();
el('version').textContent = version;
const actions = el<HTMLDialogElement>('host-actions');
const choices = el('host-badges');
let selectedBadge: Badge = 'servers';
function chooseBadge(value: Badge) {
  selectedBadge = value;
  for (const control of choices.children) control.setAttribute('aria-pressed', String(control.id === 'badge-' + value));
}
for (const value of Object.keys(badges) as Badge[]) {
  const control = button('', 'icon-btn', () => chooseBadge(value));
  control.setAttribute('aria-label', badges[value]);
  control.title = badges[value];
  control.append(hostArt(value));
  control.id = 'badge-' + value;
  control.dataset.badge = value;
  choices.append(control);
}
const native = isTauri();
if (!native) {
  el('device-platform').textContent = '浏览器预览';
  el('preview-note').hidden = false;
  el<HTMLButtonElement>('save-host').disabled = true;
} else if (isMobile || usesCommandKey || /Win/.test(navigator.platform)) {
  el('device-platform').textContent = isIOS ? 'iOS' : isAndroid ? 'Android' : usesCommandKey ? 'macOS' : 'Windows';
}
const INPUT = (id: string) => el<HTMLInputElement>(id);
const search = INPUT('host-search');
const groupFilter = el<HTMLSelectElement>('group-filter');
const favoriteFilter = el<HTMLButtonElement>('favorite-filter');
const form = el<HTMLFormElement>('host-form');
const hostDialog = el<HTMLDialogElement>('host-dialog');
const forgetDialog = el<HTMLDialogElement>('forget-dialog');
const keyFile = INPUT('key-file');
const deleteDialog = el<HTMLDialogElement>('delete-dialog');
const libraryError = el('library-error');
const shortcuts = el<HTMLDialogElement>('shortcuts');
const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
let hosts: Host[] = [];
let onlyFavorites = false;
let editing: Host | undefined;
let retainedKey: string | null = null;
let deleting: Host | undefined;
let busy = false;
let libraryReady = false;
let page: 'hosts' | 'terminal' | 'settings' = 'hosts';
let toastTimer: ReturnType<typeof setTimeout>;

if (isMobile) {
  document.documentElement.classList.add('mobile');
  el('identity-path').hidden = true;
  el('mobile-key').hidden = false;
  el('key-help').hidden = true;
  el('auth-guide').textContent = '使用密码或私钥登录 SSH 服务器。';
  el('auth-help').textContent = '留空可用密码登录。导入的私钥副本保存在本机。';
  el('trust-guide').textContent = '请先向管理员核实密钥变更。确认安全后，点主机右侧的更多按钮，在「编辑主机」中移除旧指纹，再重新连接并核对新指纹。';
  // Some WebViews shrink only the visual viewport when the IME is open.
  const viewport = window.visualViewport;
  const fitViewport = () => {
    if (viewport && viewport.scale === 1) {
      document.documentElement.style.setProperty('--app-height', `${viewport.height}px`);
      document.documentElement.style.setProperty('--app-top', `${viewport.offsetTop}px`);
      const keyboard = viewport.height < window.innerHeight - 100;
      document.documentElement.classList.toggle('keyboard-visible', keyboard);
      document.documentElement.classList.toggle('compact-height', viewport.height <= 480 || (keyboard && viewport.height < 650));
    }
  };
  viewport?.addEventListener('resize', fitViewport);
  viewport?.addEventListener('scroll', fitViewport);
  fitViewport();
}

if (isIOS) {
  document.documentElement.classList.add('ios');
  const dialog = el<HTMLDialogElement>('privacy-dialog');
  const open = el<HTMLButtonElement>('open-privacy');
  const [title, ...paragraphs] = privacyPolicy.trim().split(/\n\s*\n/);
  el('privacy-heading').textContent = title;
  for (const text of paragraphs) {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    el('privacy-content').append(paragraph);
  }
  open.hidden = false;
  open.onclick = () => dialog.showModal();
}

function showKeyChoice() {
  el('key-name').textContent = keyFile.files?.[0]?.name || (retainedKey ? '已导入私钥' : '可选');
  el('clear-key').hidden = !keyFile.files?.length && !retainedKey;
}
el('pick-key').onclick = () => keyFile.click();
keyFile.onchange = showKeyChoice;
el('clear-key').onclick = () => {
  keyFile.value = '';
  retainedKey = null;
  showKeyChoice();
};
hostDialog.addEventListener('close', () => {
  keyFile.value = '';
  retainedKey = null;
});

async function encodeKey(file: File): Promise<string> {
  if (!file.size || file.size > 256 * 1024) throw new Error('请选择一个不超过 256 KiB 的非空私钥文件。');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  bytes.fill(0);
  return btoa(binary);
}
function notify(message: string) {
  el('toast').textContent = message;
  el('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el('toast').hidden = true; }, 5250);
}
const terminals = new Terminals(() => navigate('terminal'), notify, id => hosts.find(h => h.id === id));
installAppearance(() => terminals.refreshColors(), notify);
function navigate(next: typeof page) {
  page = next;
  for (const id of ['hosts', 'terminal', 'settings']) {
    const active = id === next;
    el(`${id}-page`).hidden = !active;
    el(`nav-${id}`).classList.toggle('active', active);
    if (active) el(`nav-${id}`).setAttribute('aria-current', 'page');
    else el(`nav-${id}`).removeAttribute('aria-current');
  }
  document.documentElement.dataset.page = next;
  terminals.setVisible(next === 'terminal');
}
el('nav-settings').onclick = () => navigate('settings');
el('settings-preferences').onclick = () => el('open-terminal-settings').click();
el('settings-shortcuts').onclick = () => shortcuts.showModal();
el('welcome-help').onclick = el('open-guide').onclick = () => el<HTMLDialogElement>('guide-dialog').showModal();
el('nav-hosts').onclick = () => navigate('hosts');
el('nav-terminal').onclick = () => navigate('terminal');
el('choose-host').onclick = el('go-hosts').onclick = () => {
  navigate('hosts');
  if (libraryReady && !hosts.length) { editHost(); return; }
  if (isMobile) return;
  if (hosts.length) search.focus();
  else el('welcome-add').focus();
};
navigate('hosts');

// Named groups use a prefix so user-entered names can never collide with filter options.
function groupValue(group: string | null) {
  return group ? 'group:' + group : '';
}

function refreshGroups() {
  const previous = groupFilter.value;
  const groups = [...new Set(hosts.flatMap(h => h.group ? [h.group] : []))].sort(collator.compare);
  groupFilter.replaceChildren(new Option('全部分组', 'all'), new Option('未分组', ''));
  groupFilter.append(...groups.map(group => new Option(group, groupValue(group))));
  groupFilter.value = previous;
  if (groupFilter.selectedIndex < 0) groupFilter.value = 'all';
  el('host-group-options').replaceChildren(...groups.map(group => new Option(group, group)));
}

async function setFavorite(host: Host, control: HTMLButtonElement) {
  if (busy) return;
  const favorite = !host.favorite;
  busy = true;
  control.setAttribute('aria-busy', 'true');
  try {
    await invoke('set_host_favorite', { id: host.id, favorite });
    host.favorite = favorite;
    const refocus = document.activeElement === control;
    renderHosts();
    if (refocus) (document.getElementById(control.id) ?? favoriteFilter).focus();
  } catch (e) {
    notify(`更新收藏失败：${errorText(e)}`);
  } finally {
    control.removeAttribute('aria-busy');
    busy = false;
  }
}

function renderHosts() {
  const keyword = search.value.trim().toLocaleLowerCase();
  const order = el<HTMLSelectElement>('sort').value === 'address' ? 'address' : 'name';
  const matches = hosts.filter(h =>
    (!onlyFavorites || h.favorite) && (groupFilter.value === 'all' || groupValue(h.group) === groupFilter.value) &&
    (!keyword || [h.name, endpoint(h), h.group ?? ''].some(v => v.toLocaleLowerCase().includes(keyword))))
    .sort((a, b) => collator.compare(a[order], b[order]) || collator.compare(a.name, b.name));
  el('host-count').textContent = String(hosts.length);
  el('host-count').hidden = !libraryReady;
  el('total-hosts').textContent = String(hosts.length);
  el('all-filter').setAttribute('aria-pressed', String(!onlyFavorites && groupFilter.value === 'all' && !keyword));
  groupFilter.parentElement!.classList.toggle('applied', groupFilter.value !== 'all');
  el('hosts-page').classList.toggle('welcome', libraryReady && !hosts.length);
  favoriteFilter.setAttribute('aria-pressed', String(onlyFavorites));
  el('library-import').hidden = el('new-host').hidden = !libraryReady || !hosts.length;
  const first = libraryReady && !hosts.length;
  el('go-hosts').querySelector('span')!.textContent = first ? '添加主机' : '选择主机';
  el('terminal-hint').textContent = first ? '添加主机后，就可以打开 SSH 终端。' : '选择主机，打开 SSH 终端。';
  el('first-host').hidden = !libraryReady || !!hosts.length;
  el('saved-library').hidden = !libraryReady || !hosts.length;
  el('no-results').hidden = !libraryReady || !hosts.length || !!matches.length;
  const list = el('host-list');
  list.replaceChildren();
  for (const h of matches) {
    const row = document.createElement('article');
    row.className = 'host-row';
    const connect = button('', 'connect', () => terminals.connect(h));
    connect.setAttribute('aria-label', '连接 ' + h.name);
    connect.title = endpoint(h);
    const badge = document.createElement('span');
    badge.className = 'host-emblem';
    badge.dataset.badge = h.badge ?? 'servers';
    badge.append(hostArt(h.badge ?? 'servers'));
    const labels = document.createElement('span');
    labels.className = 'host-labels';
    const heading = document.createElement('span');
    heading.className = 'host-title';
    const title = document.createElement('span');
    title.className = 'host-name';
    title.textContent = h.name;
    heading.append(title);
    if (h.favorite) {
      heading.append(icon('star'));
      connect.setAttribute('aria-description', '已收藏');
    }
    const target = document.createElement('span');
    target.className = 'host-address';
    target.textContent = endpoint(h);
    labels.append(heading, target);
    if (h.group) {
      const group = document.createElement('span');
      group.className = 'host-group-name';
      group.textContent = h.group;
      heading.append(group);
    }
    connect.append(badge, labels);
    const more = iconButton('更多操作 ' + h.name, 'more', () => {
      if (busy) return;
      el('actions-name').textContent = h.name;
      el('toggle-favorite').querySelector('span')!.textContent = h.favorite ? '取消收藏' : '添加到收藏';
      el('toggle-favorite').onclick = () => { actions.close(); void setFavorite(h, more); };
      el('edit-host').onclick = () => { actions.close(); editHost(h); };
      el('delete-host').onclick = () => { actions.close(); confirmDelete(h); };
      actions.showModal();
    });
    more.id = 'more-' + h.id;
    more.classList.add('host-more');
    more.setAttribute('aria-haspopup', 'dialog');
    row.append(connect, more);
    list.append(row);
  }
}
async function loadHosts() {
  libraryReady = false;
  libraryError.hidden = true;
  el('loading').hidden = false;
  el<HTMLButtonElement>('new-host').disabled = true;
  renderHosts();
  try {
    [hosts] = await Promise.all([native ? invoke<Host[]>('list_hosts') : [], terminals.preferencesReady]);
    refreshGroups();
    libraryReady = true;
  } catch (e) {
    libraryError.querySelector('span')!.textContent = `无法读取主机库：${errorText(e)}`;
    libraryError.hidden = false;
  } finally {
    el('loading').hidden = true;
    el<HTMLButtonElement>('new-host').disabled = !libraryReady;
    renderHosts();
  }
}
search.addEventListener('input', renderHosts);
groupFilter.addEventListener('change', renderHosts);
favoriteFilter.onclick = () => { onlyFavorites = !onlyFavorites; renderHosts(); };
el('sort').addEventListener('change', renderHosts);
el('all-filter').onclick = el('clear-search').onclick = event => {
  search.value = '';
  onlyFavorites = false;
  groupFilter.value = 'all';
  renderHosts();
  if (event.currentTarget === el('clear-search')) search.focus();
};
el('retry-list').onclick = () => void loadHosts();
function editHost(h?: Host, imported?: ReturnType<typeof parseSshCommand>) {
  if (!libraryReady || busy) return;
  editing = h;
  form.reset();
  chooseBadge(h?.badge ?? 'servers');
  INPUT('name').value = h?.name ?? imported?.address.slice(0, 128) ?? '';
  INPUT('host-group').value = h ? h.group ?? '' : (groupFilter.value.startsWith('group:') ? groupFilter.value.slice(6) : '');
  INPUT('address').value = h?.address ?? imported?.address ?? '';
  INPUT('port').value = String(h?.port ?? imported?.port ?? 22);
  INPUT('username').value = h?.username ?? imported?.username ?? '';
  if (isMobile) {
    retainedKey = h?.identityFile ?? null;
    showKeyChoice();
    el('forget-key').hidden = !h;
    el('forget-status').hidden = true;
  } else INPUT('identity').value = h?.identityFile ?? '';
  el('dialog-heading').textContent = h ? '编辑主机' : '添加主机';
  el('form-error').hidden = true;
  hostDialog.showModal();
  hostDialog.scrollTop = 0;
  if (!isMobile) INPUT('name').focus();
}
el('new-host').onclick = el('welcome-add').onclick = () => editHost();
const importDialog = el<HTMLDialogElement>('import-dialog');
const command = el<HTMLTextAreaElement>('ssh-command');
const importError = el('import-error');
el('welcome-import').onclick = el('library-import').onclick = () => {
  if (!libraryReady || busy) return;
  importError.hidden = true;
  importDialog.showModal();
};
importDialog.onclose = () => { command.value = ''; };
command.oninput = () => { importError.hidden = true; };
el<HTMLFormElement>('import-form').onsubmit = event => {
  event.preventDefault();
  if (!libraryReady || busy) return;
  let fields;
  try { fields = parseSshCommand(command.value); }
  catch (error) {
    importError.textContent = errorText(error);
    importError.hidden = false;
    return;
  }
  importDialog.close();
  editHost(undefined, fields);
};
form.addEventListener('submit', async e => {
  e.preventDefault();
  if (busy || !native) return;
  const file = isMobile ? keyFile.files?.[0] : undefined;
  const input: HostInput = {
    badge: selectedBadge, name: INPUT('name').value.trim(), address: INPUT('address').value.trim(),
    username: INPUT('username').value.trim(), port: Number(INPUT('port').value),
    group: INPUT('host-group').value.trim() || null,
    identityFile: isMobile ? (file ? null : retainedKey) : INPUT('identity').value.trim() || null,
  };
  busy = true;
  el<HTMLButtonElement>('save-host').disabled = true;
  el('form-error').hidden = true;
  try {
    const keyData = file ? await encodeKey(file) : undefined;
    const saved = await invoke<Host>('save_host', { id: editing?.id ?? null, input, keyData });
    hosts = [...hosts.filter(h => h.id !== saved.id), saved];
    refreshGroups();
    if (groupFilter.value !== 'all' && groupFilter.value !== groupValue(saved.group)) groupFilter.value = 'all';
    if (!saved.favorite) onlyFavorites = false;
    search.value = '';
    renderHosts();
    hostDialog.close();
    notify('主机配置已保存');
  } catch (e) {
    el('form-error').textContent = errorText(e);
    el('form-error').hidden = false;
  } finally { busy = false; el<HTMLButtonElement>('save-host').disabled = false; }
});
el('forget-key').onclick = () => {
  if (!isMobile || !editing || busy) return;
  el('forget-target').textContent = addressWithPort(editing);
  el('forget-error').hidden = true;
  forgetDialog.showModal();
};
el<HTMLButtonElement>('forget-confirm').onclick = async () => {
  if (!forgetDialog.open || !isMobile || !editing || busy) return;
  const { id, address, port } = editing;
  busy = true;
  el<HTMLButtonElement>('forget-confirm').disabled = true;
  el('forget-error').hidden = true;
  try {
    await invoke('forget_host_key', { hostId: id, address, port });
    el('forget-key').hidden = true;
    el('forget-status').textContent = '下次连接此服务器时，请核对新指纹。';
    el('forget-status').hidden = false;
    forgetDialog.close();
  } catch (e) {
    el('forget-error').textContent = errorText(e);
    el('forget-error').hidden = false;
  } finally { busy = false; el<HTMLButtonElement>('forget-confirm').disabled = false; }
};
function confirmDelete(h: Host) {
  if (busy) return;
  deleting = h;
  el('delete-description').textContent = `将从这台设备的主机库移除“${h.name}”。`;
  el('delete-error').hidden = true;
  deleteDialog.showModal();
}
el('delete-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!deleting || busy) return;
  busy = true;
  const id = deleting.id;
  el<HTMLButtonElement>('delete-confirm').disabled = true;
  try {
    await invoke('delete_host', { id });
    hosts = hosts.filter(h => h.id !== id);
    refreshGroups();
    if (!hosts.length) onlyFavorites = false;
    renderHosts();
    deleteDialog.close();
    notify('主机配置已删除');
  } catch (e) {
    el('delete-error').textContent = errorText(e);
    el('delete-error').hidden = false;
  } finally { busy = false; el<HTMLButtonElement>('delete-confirm').disabled = false; }
});
document.querySelectorAll<HTMLDialogElement>('dialog').forEach(dialog => {
  dialog.addEventListener('cancel', e => { if (busy) e.preventDefault(); });
  dialog.querySelectorAll<HTMLButtonElement>('[data-dismiss]').forEach(b => {
    b.onclick = () => { if (!busy) dialog.close(); };
  });
});
const modifier = usesCommandKey ? '⌘' : 'Ctrl + ';
el('search-hint').textContent = el('key-search').textContent = modifier + 'K';
el('key-new').textContent = modifier + 'N';
el('key-help').onclick = () => shortcuts.showModal();
document.addEventListener('keydown', e => {
  if (page !== 'hosts' || document.querySelector('dialog[open]') || e.isComposing || e.shiftKey || e.altKey || !(usesCommandKey ? e.metaKey : e.ctrlKey)) return;
  const key = e.key.toLowerCase();
  if (key === 'k' && hosts.length) { e.preventDefault(); search.focus(); search.select(); }
  if (key === 'n') { e.preventDefault(); editHost(); }
});
void loadHosts();
