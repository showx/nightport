import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { join } from 'node:path';
import { checkEntitlements, checkIcon, checkInfo, checkPrivacy } from './ios-preflight.mjs';
import { readFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const config = {
  identifier: 'test.example.nightport', productName: 'NightPort', version: '1.2.3', bundleVersion: '5',
  minimumSystemVersion: '17.0', purpose: '连接本地 SSH 主机',
};
const info = {
  CFBundleDisplayName: config.productName, CFBundleName: config.productName,
  CFBundleIdentifier: config.identifier, CFBundleShortVersionString: config.version,
  CFBundleVersion: config.bundleVersion, MinimumOSVersion: config.minimumSystemVersion,
  NSLocalNetworkUsageDescription: config.purpose, UIDeviceFamily: [1, 2],
  DTPlatformName: 'iphoneos', CFBundleSupportedPlatforms: ['iPhoneOS'],
  DTXcode: '2660', DTSDKName: 'iphoneos26.5',
};

test('rejects invalid pixel rows even when PNG dimensions and alpha are correct', () => {
  const file = new URL('../src-tauri/icons/ios/AppIcon-20x20@1x.png', import.meta.url);
  const data = readFileSync(file);
  checkIcon(data, 20, file.pathname);
  const rows = Buffer.alloc(20 * 61);
  rows[61] = 255;
  const compressed = deflateSync(rows);
  const idat = Buffer.alloc(12 + compressed.length);
  idat.writeUInt32BE(compressed.length);
  idat.write('IDAT', 4);
  compressed.copy(idat, 8);
  idat.writeUInt32BE(crc32(idat.subarray(4, -4)), idat.length - 4);
  const invalid = Buffer.concat([data.subarray(0,33), idat, data.subarray(-12)]);
  assert.throws(() => checkIcon(invalid, 20, 'invalid.png'), /解码图标/);
  assert.throws(() => checkIcon(data, 40, 'invalid.png'), /图标尺寸/);
});

test('checks the actual bundle against the project and rejects stale builds', () => {
  checkInfo(info, config);
  for (const [key, value] of Object.entries({
    CFBundleName: 'OldName', CFBundleDisplayName: 'OldName',
    CFBundleIdentifier: 'example.desktop', CFBundleShortVersionString: '1.2.2', CFBundleVersion: '4',
    NSLocalNetworkUsageDescription: undefined, MinimumOSVersion: '16.0', UIDeviceFamily: [1],
  })) {
    assert.throws(() => checkInfo({ ...info, [key]: value }, config), assert.AssertionError, key);
  }
});

test('rejects simulator builds and old SDKs, even on arm64', () => {
  assert.throws(() => checkInfo({ ...info, DTPlatformName: 'iphonesimulator' }, config), /真机/);
  assert.throws(() => checkInfo({ ...info, DTSDKName: 'iphoneos18.3' }, config), /SDK/);
  assert.throws(() => checkInfo({ ...info, DTXcode: '1640' }, config), /Xcode/);
});

test('flags a changed privacy declaration or missing reason', () => {
  const manifest = {
    NSPrivacyTracking: false, NSPrivacyTrackingDomains: [], NSPrivacyCollectedDataTypes: [],
    NSPrivacyAccessedAPITypes: [
      { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['3B52.1', 'C617.1'] },
      { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime', NSPrivacyAccessedAPITypeReasons: ['35F9.1'] },
    ],
  };
  checkPrivacy(manifest);
  assert.throws(() => checkPrivacy({ ...manifest, NSPrivacyTracking: true }), /跟踪/);
  manifest.NSPrivacyAccessedAPITypes[1].NSPrivacyAccessedAPITypeReasons = [];
  assert.throws(() => checkPrivacy(manifest), /SystemBootTime/);
});

test('checks debug permission, team and app ID in both signature and profile', () => {
  const signed = { 'application-identifier': 'PREFIX.' + config.identifier, 'com.apple.developer.team-identifier': 'TEAM' };
  const allowed = { ...signed, 'get-task-allow': false };
  checkEntitlements(signed, allowed, config.identifier);
  const debug = { ...signed, 'get-task-allow': true };
  assert.throws(() => checkEntitlements(debug, allowed, config.identifier), /调试/);
  assert.throws(() => checkEntitlements(signed, debug, config.identifier), /调试/);
  assert.throws(() => checkEntitlements(signed, { ...allowed, 'com.apple.developer.team-identifier': 'OTHER' }, config.identifier), /团队/);
  assert.throws(() => checkEntitlements(signed, { ...allowed, 'application-identifier': 'PREFIX.*' }, config.identifier), /App ID/);
  assert.throws(() => checkEntitlements(signed, allowed, 'test.example.other'), /App ID/);
});

test('source preflight checks committed assets and cannot pass distribution without a package',
  { skip: process.platform !== 'darwin' }, () => {
    const script = join(import.meta.dirname, 'ios-preflight.mjs');
    const sources = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.equal(sources.status, 0, sources.stderr);
    assert.match(sources.stdout, /仅检查了项目文件/);
    assert.match(sources.stdout, /com\.shengsheng\.nightport\b/);
    assert.equal(spawnSync(process.execPath, [script, '--distribution']).status, 1);
  });
