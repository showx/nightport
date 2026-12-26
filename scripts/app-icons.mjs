// Rebuild native assets from the full-bleed, opaque 1024px master on macOS.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const master = join(root, 'public/art/nightport-icon.png');
const native = join(root, 'src-tauri');
const icons = join(native, 'icons');
const catalog = join(native, 'gen/apple/Assets.xcassets/AppIcon.appiconset');
const android = join(native, 'gen/android/app/src/main/res');
const sips = (...args) => execFileSync('/usr/bin/sips', args, {encoding:'utf8'});
const props = sips('-g','pixelWidth','-g','pixelHeight','-g','hasAlpha',master);
assert(props.includes('pixelWidth: 1024') && props.includes('pixelHeight: 1024') && props.includes('hasAlpha: no'),
  '图标原图须为不含透明通道的 1024 × 1024 PNG');
const temp = mkdtempSync(join(tmpdir(),'nightport-icons-'));
try {
  execFileSync(join(root,'node_modules/.bin/tauri'), ['icon', master, '-o', temp], {cwd:root});
  for (const name of ['32x32.png','128x128.png','128x128@2x.png','icon.png','icon.icns','icon.ico']) {
    copyFileSync(join(temp,name), join(icons,name));
  }
  for (const density of ['mdpi','hdpi','xhdpi','xxhdpi','xxxhdpi']) {
    for (const suffix of ['', '_round', '_foreground']) {
      const path = join('mipmap-'+density,'ic_launcher'+suffix+'.png');
      copyFileSync(join(temp,'android',path),join(android,path));
    }
  }
  // Tauri's iOS exports include an alpha channel. Resize the original RGB PNG instead.
  const { images } = JSON.parse(readFileSync(join(catalog,'Contents.json'),'utf8'));
  for (const { size, scale, filename } of images) {
    const pixels = String(parseFloat(size) * parseFloat(scale));
    const file = join(icons, 'ios', filename);
    if (pixels === '1024') copyFileSync(master,file);
    else sips('-z',pixels,pixels,master,'--out',file);
    copyFileSync(file, join(catalog, filename));
  }
  console.log('✓ NightPort · macOS, Windows, Android, iPhone, iPad');
} finally {
  rmSync(temp,{recursive:true,force:true});
}
