import { invoke, isTauri } from '@tauri-apps/api/core';
import { Terminals } from './sessions';
import privacyPolicy from '../docs/ios/privacy.txt?raw';
import { addressWithPort, button, el, endpoint, errorText, iconButton, installIcons, isAndroid, isIOS, isMobile, usesCommandKey, type Host, type HostInput } from './ui';
import './style.css';
import './workspace.css';
import './mobile.css';
import './library.css';

installIcons();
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
let page: 'hosts' | 'terminal' = 'hosts';
let toastTimer: ReturnType<typeof setTimeout>;

if (isMobile) {
  document.documentElement.classList.add('mobile');
  el('identity-path').hidden = true;
  el('mobile-key').hidden = false;
  el('key-help').hidden = true;
  el('auth-guide').textContent = '可从设备导入登录私钥，也可在终端提示时输入密码。';
  el('auth-help').textContent = '私钥会保存在此应用中。留空可在终端输入密码。';
  // Some WebViews shrink only the visual viewport when the IME is open.
  const viewport = window.visualViewport;
  const fitViewport = () => {
    if (viewport && viewport.scale === 1) {
      document.documentElement.style.setProperty('--app-height', `${viewport.height}px`);
      document.documentElement.style.setProperty('--app-top', `${viewport.offsetTop}px`);
      document.documentElement.classList.toggle('compact-height', viewport.height <= 480);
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
  el('key-name').textContent = keyFile.files?.[0]?.name || (retainedKey ? '已导入私钥' : '未选择');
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
  return btoa(binary);
}
function notify(message: string) {
  el('toast').textContent = message;
  el('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el('toast').hidden = true; }, 5250);
}
const terminals = new Terminals(() => navigate('terminal'), notify, id => hosts.find(h => h.id === id));
function navigate(next: typeof page) {
  page = next;
  for (const id of ['hosts', 'terminal']) {
    const active = id === next;
    el(`${id}-page`).hidden = !active;
    el(`nav-${id}`).classList.toggle('active', active);
    if (active) el(`nav-${id}`).setAttribute('aria-current', 'page');
    else el(`nav-${id}`).removeAttribute('aria-current');
  }
  el('crumb-page').textContent = next === 'hosts' ? '主机库' : '终端会话';
  terminals.setVisible(next === 'terminal');
}
el('nav-hosts').onclick = () => navigate('hosts');
el('nav-terminal').onclick = () => navigate('terminal');
el('choose-host').onclick = el('go-hosts').onclick = () => {
  navigate('hosts');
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
  const filtered = keyword || onlyFavorites || groupFilter.value !== 'all';
  let summary = '在这台设备上管理你的 SSH 连接。';
  if (libraryReady && hosts.length) summary = filtered
    ? `显示 ${matches.length} 台，共 ${hosts.length} 台主机。` : `本机已保存 ${hosts.length} 台主机。`;
  el('library-summary').textContent = summary;
  favoriteFilter.setAttribute('aria-pressed', String(onlyFavorites));
  el('new-host').hidden = !libraryReady || !hosts.length;
  el('first-host').hidden = !libraryReady || !!hosts.length;
  el('saved-library').hidden = !libraryReady || !hosts.length;
  el('no-results').hidden = !libraryReady || !hosts.length || !!matches.length;
  const list = el('host-list');
  list.replaceChildren();
  for (const h of matches) {
    const row = document.createElement('article');
    row.className = 'host-row';
    const star = iconButton(`收藏 ${h.name}`, 'star', () => void setFavorite(h, star));
    star.id = `favorite-${h.id}`;
    star.classList.add('host-star');
    star.title = h.favorite ? '取消收藏' : '添加到收藏';
    star.setAttribute('aria-pressed', String(h.favorite));
    const info = document.createElement('div');
    info.className = 'host-info';
    const title = document.createElement('h2');
    title.textContent = h.name;
    title.title = h.name;
    const target = document.createElement('p');
    target.className = 'host-address';
    target.textContent = target.title = endpoint(h);
    const labels = document.createElement('div');
    labels.className = 'host-labels';
    labels.append(title);
    if (h.group) {
      const group = document.createElement('p');
      group.className = 'host-group-name';
      group.textContent = group.title = h.group;
      labels.append(group);
    }
    info.append(star, labels);
    const actions = document.createElement('div');
    actions.className = 'row-actions';
    actions.append(
      button('连接', 'btn connect', () => terminals.connect(h), 'terminal'),
      iconButton(`编辑 ${h.name}`, 'edit', () => editHost(h)),
      iconButton(`删除 ${h.name}`, 'trash', () => confirmDelete(h)),
    );
    row.append(info, target, actions);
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
el('clear-search').onclick = () => {
  search.value = '';
  onlyFavorites = false;
  groupFilter.value = 'all';
  renderHosts();
  search.focus();
};
el('retry-list').onclick = () => void loadHosts();
function editHost(h?: Host) {
  if (!libraryReady || busy) return;
  editing = h;
  form.reset();
  INPUT('name').value = h?.name ?? '';
  INPUT('host-group').value = h ? h.group ?? '' : (groupFilter.value.startsWith('group:') ? groupFilter.value.slice(6) : '');
  INPUT('address').value = h?.address ?? '';
  INPUT('port').value = String(h?.port ?? 22);
  INPUT('username').value = h?.username ?? '';
  if (isMobile) {
    retainedKey = h?.identityFile ?? null;
    showKeyChoice();
    el('forget-key').hidden = !h;
    el('forget-status').hidden = true;
  } else INPUT('identity').value = h?.identityFile ?? '';
  el('dialog-heading').textContent = h ? '编辑主机' : '添加主机';
  el('form-error').hidden = true;
  hostDialog.showModal();
  INPUT('name').focus();
}
el('new-host').onclick = el('welcome-add').onclick = () => editHost();
form.addEventListener('submit', async e => {
  e.preventDefault();
  if (busy || !native) return;
  const file = isMobile ? keyFile.files?.[0] : undefined;
  const input: HostInput = {
    name: INPUT('name').value.trim(), address: INPUT('address').value.trim(),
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
