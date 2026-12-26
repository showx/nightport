// Local, read-only checks for NightPort. Xcode and App Store Connect do the final validation.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { crc32, inflateSync } from 'node:zlib';

const root = resolve(import.meta.dirname, '..');
const apple = join(root, 'src-tauri/gen/apple');
const json = path => JSON.parse(readFileSync(path, 'utf8'));

function run(command, args, input) {
  const { status, stdout, stderr, error } = spawnSync('/usr/bin/' + command, args, { input, encoding: 'utf8' });
  if (error) throw error;
  if (status !== 0) throw Error(`${command} 执行失败 ${stderr.trim() || args.at(-1)}`);
  return stdout;
}
const plist = path => JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', path]));

// https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/
const displays = {
  'iphone-medium': [['1179x2556', '1206x2622']],
  iphone: [['1260x2736', '1290x2796', '1320x2868'], ['1284x2778', '1242x2688']],
  ipad: [['2064x2752', '2048x2732']],
};

function imageSize(path) {
  const data = run('sips', ['-g', 'format', '-g', 'pixelWidth', '-g', 'pixelHeight', '-g', 'hasAlpha', path]);
  const props = Object.fromEntries([...data.matchAll(/^  (\w+): (\w+)$/gm)].map(([, k, v]) => [k, v]));
  const format = /\.png$/i.test(path) ? 'png' : 'jpeg';
  assert(props.format === format && props.hasAlpha === 'no', `请检查图片格式并移除 Alpha 通道 ${path}`);
  return [props.pixelWidth, props.pixelHeight].map(Number).sort((a, b) => a - b).join('x');
}

// The icon pipeline produces non-interlaced 8-bit RGB PNGs. Metadata alone
// cannot catch an RGBA stream accidentally tagged as RGB or an invalid filter.
export function checkIcon(data, pixels, name) {
  const invalid = '无法解码图标或像素格式不正确 ' + name;
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', invalid);
  assert.equal(data.toString('ascii', 12, 16), 'IHDR', invalid);
  assert(data.readUInt32BE(16) === pixels && data.readUInt32BE(20) === pixels, '图标尺寸不符 ' + name);
  assert.equal(data.subarray(24, 29).toString('hex'), '0802000000', invalid);
  const chunks = [];
  let complete = false;
  for (let at = 8; at + 12 <= data.length;) {
    const length = data.readUInt32BE(at);
    const type = data.toString('ascii', at + 4, at + 8);
    assert(at + 12 + length <= data.length && type !== 'tRNS', invalid);
    assert.equal(crc32(data.subarray(at + 4, at + 8 + length)), data.readUInt32BE(at + 8 + length), invalid);
    if (type === 'IDAT') chunks.push(data.subarray(at + 8, at + 8 + length));
    at += length + 12;
    if (type === 'IEND') { complete = true; break; }
  }
  assert(complete && chunks.length, invalid);
  const stride = pixels * 3 + 1;
  const rows = inflateSync(Buffer.concat(chunks), { maxOutputLength: pixels * stride });
  assert.equal(rows.length, pixels * stride, invalid);
  for (let offset = 0; offset < rows.length; offset += stride) assert(rows[offset] <= 4, invalid);
}

function checkArtwork() {
  const catalog = join(apple, 'Assets.xcassets/AppIcon.appiconset');
  const icons = json(join(catalog, 'Contents.json')).images;
  const master = readFileSync(join(root,'public/art/nightport-icon.png'));
  checkIcon(master, 1024, 'nightport-icon.png');
  assert(icons.some(i => i.idiom === 'ios-marketing'), '缺少商店图标');
  for (const icon of icons) {
    const data = readFileSync(join(catalog, icon.filename));
    checkIcon(data, parseFloat(icon.size) * parseFloat(icon.scale), icon.filename);
    const source = readFileSync(join(root, 'src-tauri/icons/ios', icon.filename));
    assert(source.equals(data), 'iOS 图标未同步 ' + icon.filename);
    if (icon.idiom === 'ios-marketing') assert(master.equals(data), '商店图标与原图不一致');
  }
  console.log('✓ 已校验 ' + icons.length + ' 个 iOS 图标的尺寸、像素数据和源文件');
  for (const [device, groups] of Object.entries(displays)) {
    const dir = join(root, 'docs/ios/screenshots', device);
    const counts = groups.map(() => 0);
    for (const file of readdirSync(dir).filter(f => /\.(png|jpe?g)$/i.test(f))) {
      const size = imageSize(join(dir, file));
      const group = groups.findIndex(sizes => sizes.includes(size));
      assert(group >= 0, `${device}/${file} 尺寸 ${size} 不属于项目的商店截图规格`);
      assert(++counts[group] <= 10, `${device} 同一屏幕规格最多上传 10 张截图`);
    }
    assert(counts.some(Boolean), `缺少 ${device} 截图`);
    const label = { iphone: '大屏 iPhone', 'iphone-medium': '中屏 iPhone', ipad: 'iPad' }[device];
    console.log(`✓ ${label} 截图 ${counts.reduce((a, b) => a + b)} 张`);
  }
}

export function checkPrivacy(manifest) {
  assert(manifest.NSPrivacyTracking === false && isDeepStrictEqual(manifest.NSPrivacyTrackingDomains, [])
    && isDeepStrictEqual(manifest.NSPrivacyCollectedDataTypes, []), '隐私清单有变化，请复核跟踪、数据收集与商店问卷');
  // The current NightPort declarations, not a general list of all Apple-approved reasons.
  const apis = manifest.NSPrivacyAccessedAPITypes;
  const expected = { FileTimestamp: ['C617.1', '3B52.1'], SystemBootTime: ['35F9.1'] };
  assert(Array.isArray(apis), '隐私清单缺少 NSPrivacyAccessedAPITypes');
  for (const [category, codes] of Object.entries(expected)) {
    const record = apis.find(item => item.NSPrivacyAccessedAPIType === 'NSPrivacyAccessedAPICategory' + category);
    const reasons = record?.NSPrivacyAccessedAPITypeReasons;
    assert(Array.isArray(reasons) && codes.every(code => reasons.includes(code)), `请核对 ${category} 的 API 使用原因`);
  }
}

export function checkSources() {
  const { version, productName, identifier: baseId } = json(join(root, 'src-tauri/tauri.conf.json'));
  const { identifier, bundle: { iOS } } = json(join(root, 'src-tauri/tauri.ios.conf.json'));
  assert.equal(identifier, baseId, 'iOS 和基础配置的应用标识不一致');
  const project = readFileSync(join(apple, 'project.yml'), 'utf8');
  assert.equal(project.match(/^\s*PRODUCT_BUNDLE_IDENTIFIER:\s*(\S+)/m)?.[1], identifier,
    'XcodeGen 的 Bundle ID 与项目不一致');
  assert(/^\d+\.\d+\.\d+$/.test(version) && version === json(join(root, 'package.json')).version,
    '请核对 Tauri 和 npm 的三段版本号');
  assert(/^\d+(\.\d+){0,2}$/.test(iOS.bundleVersion), '请核对 iOS 构建号');
  const settings = Object.values(plist(join(apple, 'nightport.xcodeproj/project.pbxproj')).objects)
    .map(o => o.buildSettings?.PRODUCT_BUNDLE_IDENTIFIER).filter(Boolean);
  assert(identifier && settings.length && settings.every(id => id === identifier), 'Xcode 与 Tauri 的 Bundle ID 不一致');
  const { NSLocalNetworkUsageDescription: purpose, CFBundleDisplayName } = plist(join(root, 'src-tauri/Info.ios.plist'));
  assert(productName && CFBundleDisplayName === productName &&
    plist(join(apple, 'nightport_iOS/Info.plist')).CFBundleDisplayName === productName, 'iOS 显示名称与项目不一致');
  assert(purpose?.trim(), '缺少本地网络用途说明');
  const privacy = plist(join(apple, 'nightport_iOS/PrivacyInfo.xcprivacy'));
  checkPrivacy(privacy);
  checkArtwork();
  console.log(`✓ 项目配置、图标与隐私清单 ${identifier} ${version} (${iOS.bundleVersion})`);
  return { identifier, productName, version, ...iOS, purpose, privacy };
}

function checkIdentity(info, config) {
  assert.equal(info.CFBundleIdentifier, config.identifier, 'Bundle ID 与项目不一致');
  assert.equal(info.CFBundleShortVersionString, config.version, '版本号与项目不一致');
  assert.equal(info.CFBundleVersion, config.bundleVersion, '构建号与项目不一致');
}

// https://developer.apple.com/support/upcoming-requirements/
export function checkInfo(info, config) {
  checkIdentity(info, config);
  assert.equal(info.CFBundleDisplayName, config.productName, '应用显示名称与项目不一致');
  assert.equal(info.CFBundleName, config.productName, '应用名称与项目不一致');
  assert(info.DTPlatformName === 'iphoneos' && info.CFBundleSupportedPlatforms?.includes('iPhoneOS'),
    '请使用 iOS 真机产物，模拟器构建不能提交');
  assert(Number(info.DTXcode) >= 2600 && Number(/^iphoneos(\d+)/.exec(info.DTSDKName)?.[1]) >= 26,
    '需要用 Xcode 26 和 iOS SDK 26 或更高版本构建');
  assert.equal(info.MinimumOSVersion, config.minimumSystemVersion, '最低 iOS 版本与项目不一致');
  assert([1, 2].every(id => info.UIDeviceFamily?.includes(id)), '应同时支持 iPhone 和 iPad');
  assert.equal(info.NSLocalNetworkUsageDescription, config.purpose, '包内本地网络用途说明与项目不一致');
}

// Inspect the profile before upload. Apple re-signs after submission.
// https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles
export function checkEntitlements(signed, allowed, identifier) {
  const appId = signed['application-identifier'];
  const team = signed['com.apple.developer.team-identifier'];
  assert(!signed['get-task-allow'] && !allowed['get-task-allow'], '检测到允许调试的签名或描述文件');
  assert(team && team === allowed['com.apple.developer.team-identifier'], '签名与描述文件的团队不一致');
  assert(appId?.indexOf('.') > 0 && appId.slice(appId.indexOf('.') + 1) === identifier && appId === allowed['application-identifier'],
    '签名或描述文件与 App ID 不一致');
}

function checkDistribution(app, identifier) {
  run('codesign', ['--verify', '--strict', '--deep', '--test-requirement', '=anchor apple generic', app]);
  const { stderr } = spawnSync('/usr/bin/codesign', ['-dvv', app], { encoding: 'utf8' });
  assert(/^Authority=(Apple|iPhone) Distribution:/m.test(stderr),
    '缺少 Apple 分发签名，请在 Xcode 中选择 App Store Connect 分发并检查导出的 IPA');
  const xml = run('codesign', ['--display', '--entitlements', '-', '--xml', app]);
  const signed = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', '-'], xml));
  const profile = run('security', ['cms', '-D', '-i', join(app, 'embedded.mobileprovision')]);
  const keys = run('plutil', ['-convert', 'xml1', '-o', '-', '-'], profile);
  assert(!/<key>(ProvisionedDevices|ProvisionsAllDevices)<\/key>/.test(keys), '描述文件不属于 App Store 分发');
  const expiry = run('plutil', ['-extract', 'ExpirationDate', 'raw', '-'], profile);
  assert(Date.parse(expiry) > Date.now(), '分发描述文件已过期');
  const allowed = JSON.parse(run('plutil', ['-extract', 'Entitlements', 'json', '-o', '-', '-'], profile));
  checkEntitlements(signed, allowed, identifier);
  console.log('✓ 已检查分发签名、描述文件和调试权限，提交前仍需通过 Apple 验证');
}

function checkApp(app, config, distribution) {
  const info = plist(join(app, 'Info.plist'));
  checkInfo(info, config);
  const binary = join(app, info.CFBundleExecutable);
  assert(run('lipo', ['-archs', binary]).trim() === 'arm64', '应为 arm64 真机可执行文件');
  assert(existsSync(join(app, info.UILaunchStoryboardName + '.storyboardc')), '包内缺少启动画面');
  const icons = JSON.parse(run('assetutil', ['--info', join(app, 'Assets.car')]));
  assert(icons.some(i => i.Idiom === 'marketing' && i.PixelWidth === 1024 && i.PixelHeight === 1024 && i.Opaque),
    '包内缺少不透明的 1024 × 1024 商店图标');
  assert.deepEqual(plist(join(app, 'PrivacyInfo.xcprivacy')), config.privacy, '包内隐私清单与项目不一致');
  console.log(`✓ 已检查真机包内容 ${info.DTSDKName} arm64`);
  if (distribution) checkDistribution(app, config.identifier);
  else console.log('未检查分发签名。请对导出的 IPA 使用 --distribution 复核。');
}

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true,
    options: { distribution: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
  const usage = '用法为 node scripts/ios-preflight.mjs [--distribution] [路径.app | 路径.xcarchive | 路径.ipa]';
  if (values.help) return console.log(usage);
  assert(process.platform === 'darwin', '需要安装 Xcode 的 macOS 环境');
  assert(positionals.length <= 1 && (!values.distribution || positionals.length), usage);
  const config = checkSources();
  if (!positionals.length) return console.log('仅检查了项目文件。传入路径可继续检查构建产物。');
  const path = resolve(positionals[0]);
  if (path.endsWith('.app')) return checkApp(path, config, values.distribution);
  if (path.endsWith('.xcarchive')) {
    const props = JSON.parse(run('plutil', ['-extract', 'ApplicationProperties', 'json', '-o', '-', join(path, 'Info.plist')]));
    checkIdentity(props, config);
    return checkApp(join(path, 'Products', props.ApplicationPath), config, values.distribution);
  }
  assert(path.endsWith('.ipa'), usage);
  const temp = mkdtempSync(join(tmpdir(), 'nightport-preflight-'));
  try {
    run('ditto', ['-x', '-k', path, temp]);
    const payload = join(temp, 'Payload');
    const apps = readdirSync(payload).filter(file => file.endsWith('.app'));
    assert.equal(apps.length, 1, 'IPA 的 Payload 应只有一个主应用');
    checkApp(join(payload, apps[0]), config, values.distribution);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`预检未通过，${error.message}`);
    process.exitCode = 1;
  }
}
