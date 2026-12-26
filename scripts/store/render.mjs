import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const root = resolve(import.meta.dirname, '../..');
const fileUrl = (...path) => pathToFileURL(join(root, ...path)).href;
const sets = [
  { id: 'iphone-medium', width: 1206, height: 2622, label: 'iPhone  ·  1206 × 2622' },
  { id: 'iphone-large', width: 1320, height: 2868, label: 'iPhone  ·  1320 × 2868' },
  { id: 'ipad-13', width: 2064, height: 2752, label: 'iPad  ·  2064 × 2752' },
];
const stories = [
  ['terminal', '02-terminal', '口袋里的 <em>SSH 终端</em>', 'Esc、Tab 和方向键就在屏幕上', 'fjord'],
  ['hosts', '01-hosts', '一眼找到<em>常用主机</em>', '按项目分组，按名称或地址搜索', 'iris'],
  ['import', '09-command', '粘贴一行 <em>SSH 命令</em>', '自动填入用户名、地址和端口', 'ember'],
  ['search', '08-search', '查找<em>终端输出</em>', '搜索当前会话，逐条跳转到匹配项', 'fjord'],
  ['trust', '04-trust', '登录前<em>核对指纹</em>', '首次连接时确认服务器的身份', 'iris'],
  ['settings', '03-settings', '按习惯<em>调整终端</em>', '预览字号和光标，设置历史回滚行数', 'ember'],
  ['appearance', '07-appearance', '三种<em>夜色</em>，随时切换', '从松湖、暮霞和星野中选择喜欢的配色', 'fjord'],
];
const tabletThird = ['editor', '06-editor', '为主机<em>选个图标</em>', '分组保存连接信息，按需导入登录私钥', 'ember'];
const backdrop = {fjord: '#0a1015', iris: '#0c101c', ember: '#100f19'};
const accents = {fjord: '#94f4d0', iris: '#c9baff', ember: '#ffbd92'};

export const catalog = sets.map(set => ({
  ...set,
  pages: stories.map((story, i) => {
    const tablet = set.id === 'ipad-13';
    const [key, screen, headline, detail, theme] = tablet && i === 2 ? tabletThird : story;
    const title = tablet && key === 'terminal' ? '大屏上的 <em>SSH 终端</em>' : headline;
    const family = tablet ? 'ipad' : set.id === 'iphone-medium' ? 'iphone-medium' : 'iphone';
    const source = 'screenshots/' + family + '/' + screen + '.png';
    return { title, detail, theme, source, filename: '0' + (i+1) + '-' + key + '.png' };
  }),
}));

function poster(set, story) {
  const { theme, title, detail, source } = story;
  return `<!doctype html><html lang="zh-Hans"><meta charset="utf-8">
  <style>
    *{box-sizing:border-box}body{margin:0;background:${backdrop[theme]};color:#f8fbff;
    font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;--accent:${accents[theme]};height:100vh;overflow:hidden}
    .art{position:absolute;inset:6.2vh 0 auto;height:26vh;background:url('${fileUrl('public','art',theme+'.png')}') center top / auto 100% no-repeat;image-rendering:pixelated}
    .art::after{content:"";position:absolute;inset:0;background:linear-gradient(to bottom,${backdrop[theme]},transparent 34%)}
    header{position:relative;text-align:center;padding-top:3.15vh}
    h1{margin:0;font-size:8.95vw;font-weight:750;line-height:1.2;letter-spacing:-.035em;white-space:nowrap}
    em{font-style:normal;color:var(--accent)}
    p{margin:.65vh 0 0;font-size:4.18vw;line-height:1.45;color:#e4e9f1;font-weight:500}
    .view{position:absolute;bottom:2.1vh;left:50%;transform:translateX(-50%);height:77.8vh;border-radius:8.3vw;
      box-shadow:0 0 0 .28vw #060b11,0 0 0 .45vw #aec3d58c,0 2vh 4vh #0007;
      display:block;width:auto}
    @media (min-aspect-ratio: 2/3){
      header{padding-top:2.6vh}
      .art{top:5vh;height:30vh;mask-image:linear-gradient(to right,transparent,#000 12% 88%,transparent)}
      h1{font-size:5.95vw}
      p{margin-top:.6vh;font-size:2.8vw}
      .view{border-radius:3vw;bottom:2.4vh;height:77vh}
    }
  </style>
  <div class="art"></div><header><h1>${title}</h1><p>${detail}</p></header>
  <img class="view" src="${fileUrl('docs','ios',source)}" alt=""></html>`;
}


// Chromium restricts file URLs from data: pages. Keep the renderer on the local filesystem.
async function layout(page, html) {
  await page.goto(fileUrl('docs','ios','site-template','support.html'));
  await page.setContent(html);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map(image => image.decode()));
  });
}

function inspectPNG(file, set) {
  const b = readFileSync(file);
  assert.equal(b.toString('ascii', 1, 4), 'PNG');
  assert.equal(b.readUInt32BE(16), set.width);
  assert.equal(b.readUInt32BE(20), set.height);
  assert.equal(b[25], 2, '需要不含透明通道的 RGB 图片 ' + file);
}

export async function renderStoreMedia(out) {
  const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const browser = await chromium.launch({executablePath: process.env.NIGHTPORT_TEST_CHROMIUM || (existsSync(chrome) ? chrome : undefined)});
  try {
    for (const set of catalog) {
      const dest = join(out,'upload',set.id);
      mkdirSync(dest,{recursive:true});
      const page = await browser.newPage({viewport:{width:set.width,height:set.height}, offline:true});
      for (const story of set.pages) {
        inspectPNG(join(root,'docs','ios',story.source), set);
        await layout(page, poster(set, story));
        const good = await page.evaluate(() => {
          const frame = document.querySelector('.view').getBoundingClientRect();
          const title = document.querySelector('header');
          return frame.top > title.getBoundingClientRect().bottom && frame.left > 0 &&
            frame.bottom < innerHeight && frame.right < innerWidth && title.scrollWidth <= innerWidth;
        });
        assert(good, '截图排版越界 ' + story.filename);
        const file = join(dest,story.filename);
        await page.screenshot({path:file});
        inspectPNG(file,set);
      }
      await page.close();
      console.log(set.label,set.pages.length+' 张 RGB PNG');
    }
    const preview=await browser.newPage({viewport:{width:1776,height:700},offline:true});
    const markup = `<!doctype html><html lang="zh-Hans"><meta charset="utf-8"><style>
      body{margin:0;padding:48px 48px 36px;background:#101922;color:#f1f8fa;font:24px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
      header{display:flex;gap:18px;align-items:center;font-size:40px;font-weight:700}
      header span{font:20px Menlo,monospace;color:#9caebd;margin-left:auto}
      header img{width:54px;height:54px;border-radius:23%} h2{font-size:22px;color:#a0b4c1;font-weight:500;margin:36px 0 18px}
      main{display:grid;grid-template-columns:repeat(7,1fr);gap:14px}img{display:block;width:100%;border-radius:8px;box-shadow:0 0 0 1px #ffffff16}
      </style><header><img src="${fileUrl('public','art','nightport-icon.png')}" alt="">NightPort <span>APP STORE  /  zh-Hans</span></header>
      ${catalog.map(s=>'<h2>'+s.label+'</h2><main>'+s.pages.map(p=>'<img src="'+pathToFileURL(join(out,'upload',s.id,p.filename)).href+'">').join('')+'</main>').join('')}</html>`;
    await layout(preview,markup);
    await preview.screenshot({path:join(out,'overview.png'),fullPage:true});
    // A readable storefront preview of the first three iPhone screenshots.
    await preview.setViewportSize({width:1140,height:886});
    await preview.evaluate(() => {
      const row = document.querySelector('main');
      const heading = document.querySelector('header');
      heading.style.cssText = 'font-size:28px;gap:12px;margin-bottom:20px';
      heading.querySelector('img').style.cssText = 'width:44px;height:44px';
      document.body.replaceChildren(heading,row);
      document.body.style.cssText = 'padding:24px;background:#101922';
      row.style.cssText = 'grid-template-columns:repeat(3,1fr);gap:18px';
      [...row.children].slice(3).forEach(item => item.remove());
    });
    await preview.screenshot({path:join(out,'preview.png')});
  } finally { await browser.close(); }
}
