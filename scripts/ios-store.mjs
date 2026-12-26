// Build a local submission kit. No developer account, credentials or network access needed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { checkSources } from './ios-preflight.mjs';
import { catalog, renderStoreMedia } from './store/render.mjs';

const root = resolve(import.meta.dirname, '..');
const sources = join(root, 'docs/ios');
const read = name => readFileSync(join(sources, name), 'utf8').trim();
const { version, identifier, bundleVersion: build, minimumSystemVersion: minOS } = checkSources();
const store = JSON.parse(read('materials/listing.json'));
const notes = read('materials/review-notes.en.txt');
const description = read('materials/description.txt');
const fields = [];
function field(section, label, value, limit, bytes = false) {
  assert(value?.trim() && !value.includes('{{'), label + ' 还需要填写');
  const length = bytes ? Buffer.byteLength(value) : [...value].length;
  assert(!limit || length <= limit, label + ' 超过长度限制');
  const stat = limit ? length + ' / ' + limit + (bytes ? ' 字节' : ' 字符') : '';
  fields.push([section, label, value, stat]);
}
assert.equal(store.locale, 'zh-Hans');
assert([...store.name].length >= 2 && !description.includes('<'));
assert(store.keywords.split(',').every(k => k.trim() === k && [...k].length > 2));
field('record', '应用名称', store.name, 30);
field('record', '副标题', store.subtitle, 30);
field('record', 'Bundle ID', identifier);
field('record', 'SKU（建议）', store.sku_suggestion);
field('fields', '推广文本', store.promotional_text, 170);
field('fields', '关键词', store.keywords, 100, true);
field('fields', '描述', description, 4000);
assert.deepEqual(notes.match(/{{[^}]+}}/g), ['{{SSH_HOST}}','{{SSH_PORT}}','{{SSH_SHA256}}']);
assert(Buffer.byteLength(notes) + 253 + 5 + 51 <= 4000, '请精简英文审核备注');
const listing = [
  'NightPort  /  ' + store.locale + '  /  ' + version + ' (' + build + ')  /  iOS ' + minOS + '+',
  '以下为简体中文建档建议和版本文案。请逐项复制，名称及 SKU 的可用性待确认。',
  '主要类别（建议）\n' + store.primary_category + '\n次要类别（可选）\n' + store.secondary_category,
  ...fields.map(([, label, value]) => label + '\n' + value),
].join('\n\n') + '\n';

// Embed the stylesheet and artwork so the two public HTML files can be deployed as-is.
const artwork = readFileSync(join(sources, 'site-template/fjord.png')).toString('base64');
const brandIconPath = join(root, 'public/art/nightport-icon.png');
const brandIcon = readFileSync(brandIconPath).toString('base64');
const iconRef = '../../../public/art/nightport-icon.png';
const css = read('site-template/style.css')
  .replace(/^body\[data-publisher[^\n]*\n[^}]*\}/m, '')
  .replace('url("fjord.png")', 'url("data:image/png;base64,' + artwork + '")');
assert(css.includes('data:image/png') && !css.includes('本地草稿'));
const drafts = {};
const templates = {};
const policyMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">`;
for (const key of ['privacy', 'support']) {
  const html = read('site-template/' + key + '.html');
  const link = '<link rel="stylesheet" href="style.css">';
  assert(html.includes(link) && html.includes('{{PUBLISHER}}') && html.includes('{{EMAIL}}'));
  assert(html.includes(iconRef), '网页模板缺少 NightPort 图标');
  drafts[key] = html.replaceAll(iconRef, 'nightport-icon.png');
  templates[key] = html.replaceAll(iconRef, 'data:image/png;base64,' + brandIcon)
    .replace(link, () => policyMeta + '\n<style>\n' + css + '\n</style>');
}
const policy = [...templates.privacy.matchAll(/<(h1|p)>(.*?)<\/\1>/g)].map(match => match[2]).join('\n\n');
assert.equal(policy, read('privacy.txt'), '网页政策与应用内政策不一致');
const groups = catalog.map(({ id, label, pages }) => ({
  id, label, pages: pages.map(p => ({filename: p.filename, label: p.title.replace(/<[^>]+>/g, '')})),
}));
const payload = JSON.stringify({version, build, minOS, fields, groups, templates, notes}).replaceAll('<', '\\u003c');
const desk = readFileSync(join(import.meta.dirname, 'store/desk.html'), 'utf8');
assert.equal(desk.split('__PAYLOAD__').length, 2);
const name = 'NightPort-AppStore-' + version + '-' + build;
const packages = join(root, 'target/packages');
mkdirSync(packages, {recursive:true});
const stage = mkdtempSync(join(packages, '.store-'));
const out = join(stage, name);
const target = join(packages, name);
const zip = name + '.zip';

function include(file, src = join(sources, file)) {
  mkdirSync(dirname(join(out, file)), {recursive:true});
  copyFileSync(src, join(out, file));
}

try {
  // Explicitly include only the public templates, guidance and selected demo screenshots.
  for (const file of ['README.md', 'compliance.md', 'privacy.txt', 'support.md',
    'materials/listing.json', 'materials/description.txt', 'materials/review-notes.en.txt',
    'materials/testflight.zh-Hans.txt', 'site-template/style.css', 'site-template/fjord.png']) include(file);
  include('site-template/nightport-icon.png', brandIconPath);
  for (const [key, html] of Object.entries(drafts)) writeFileSync(join(out, 'site-template', key + '.html'), html);
  for (const set of catalog) {
    const folder = dirname(set.pages[0].source);
    const images = new Set(set.pages.map(p => p.source));
    for (const file of ['05-welcome.png','06-editor.png']) images.add(join(folder,file));
    for (const file of images) include(file);
  }
  const icons = join(root, 'src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset');
  const icon = JSON.parse(readFileSync(join(icons, 'Contents.json'), 'utf8')).images.find(i => i.idiom === 'ios-marketing');
  include('app-icon-1024.png', join(icons, icon.filename));
  writeFileSync(join(out, 'listing-zh-Hans.txt'), listing);
  writeFileSync(join(out, 'index.html'), desk.replace('__PAYLOAD__', () => payload));
  await renderStoreMedia(out);
  execFileSync('/usr/bin/zip', ['-Xqr', zip, name, '-x', '*/.DS_Store'], {cwd: stage});
  execFileSync('/usr/bin/unzip', ['-tq', zip], {cwd: stage});
  if (existsSync(target)) {
    const backup = mkdtempSync(join(root, 'target/store-previous-'));
    renameSync(target, join(backup, name));
    console.log('旧资料目录保留在', backup);
  }
  renameSync(out, target);
  renameSync(join(stage, zip), join(packages, zip));
  console.log('✓ 本地填写页', join(target, 'index.html'));
  console.log('✓ 资料压缩包', join(packages, zip));
} finally {
  rmSync(stage, {recursive: true, force:true});
}
