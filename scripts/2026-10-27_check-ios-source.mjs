import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, access } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFile(resolve(root, path), 'utf8');
const pkg = JSON.parse(await read('package.json'));
const lock = JSON.parse(await read('package-lock.json'));
const info = await read('ios/App/App/Info.plist');
const privacy = await read('ios/App/App/PrivacyInfo.xcprivacy');
const project = await read('ios/App/App.xcodeproj/project.pbxproj');
const podfile = await read('ios/App/Podfile');
const config = await read('capacitor.config.ts');
const delegate = await read('ios/App/App/AppDelegate.swift');
const scheme = await read('ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme');

assert.match(config, /appId:\s*'com\.traq\.app'/);
assert.match(config, /webDir:\s*'out'/);
assert.doesNotMatch(config, /(?:^|\n)\s*url:\s*['"]https?:/);
for (const name of ['@capacitor/core', '@capacitor/ios', '@capacitor/cli']) {
  const locked = lock.packages[`node_modules/${name}`]?.version;
  const installed = JSON.parse(await read(`node_modules/${name}/package.json`)).version;
  assert.ok(locked?.startsWith('7.'), `${name}: expected the current Capacitor 7 release line`);
  assert.equal(installed, locked, `${name}: run npm ci to match the lockfile`);
}
assert.equal(lock.packages['node_modules/@capacitor/core'].version, lock.packages['node_modules/@capacitor/ios'].version);
for (const [, path] of podfile.matchAll(/:path\s*=>\s*'([^']+)'/g)) {
  assert.ok(!path.includes('\\') && !/^[A-Za-z]:/.test(path), `Nonportable Pod path: ${path}`);
  await access(resolve(root, 'ios/App', path));
}
for (const name of Object.keys(pkg.dependencies).filter((name) => name.startsWith('@capacitor/') && !['@capacitor/android', '@capacitor/core', '@capacitor/ios', '@capacitor/cli'].includes(name))) {
  assert.ok(podfile.includes(`../../node_modules/${name}`), `Missing plugin Pod: ${name}`);
}
for (const key of ['NSCameraUsageDescription', 'NSLocationWhenInUseUsageDescription', 'NSLocationAlwaysAndWhenInUseUsageDescription', 'NSPhotoLibraryUsageDescription', 'NSPhotoLibraryAddUsageDescription']) {
  assert.match(info, new RegExp(`<key>${key}</key>\\s*<string>[^<]+</string>`), `Missing privacy explanation: ${key}`);
}
assert.doesNotMatch(info, /<key>UIBackgroundModes<\/key>|<key>NSAllowsArbitraryLoads<\/key>/);
assert.match(info, /<key>CFBundleURLSchemes<\/key>\s*<array>\s*<string>com\.traq\.app<\/string>/);
assert.match(delegate, /ApplicationDelegateProxy\.shared\.application\(app, open: url, options: options\)/);
for (const value of ['NSPrivacyAccessedAPICategoryFileTimestamp', 'C617.1', 'NSPrivacyAccessedAPICategoryUserDefaults', 'CA92.1']) assert.ok(privacy.includes(value), `Missing privacy API declaration: ${value}`);
assert.match(project, /PrivacyInfo\.xcprivacy in Resources/);
assert.equal((project.match(/PRODUCT_BUNDLE_IDENTIFIER = com\.traq\.app;/g) || []).length, 2);
assert.equal((project.match(/IPHONEOS_DEPLOYMENT_TARGET = 14\.0;/g) || []).length, 4);
assert.match(scheme, /BlueprintIdentifier="504EC3031FED79650016851F"/);
assert.match(project, /504EC3031FED79650016851F \/\* App \*\/ = \{\s*isa = PBXNativeTarget;/);

if (process.argv.includes('--assets')) {
  const walk = async (dir) => (await Promise.all((await readdir(dir, { withFileTypes: true })).map(async (entry) => entry.isDirectory() ? walk(resolve(dir, entry.name)) : [resolve(dir, entry.name)]))).flat();
  const files = await walk(resolve(root, 'out'));
  assert.ok(files.length > 0, 'Native static export is empty');
  for (const source of files) {
    const relative = source.slice(resolve(root, 'out').length + 1);
    const copied = resolve(root, 'ios/App/App/public', relative);
    const digest = async (path) => createHash('sha256').update(await readFile(path)).digest('hex');
    assert.equal(await digest(copied), await digest(source), `Stale/missing iOS asset: ${relative}`);
  }
  const generated = JSON.parse(await read('ios/App/App/capacitor.config.json'));
  assert.equal(generated.appId, 'com.traq.app');
  assert.equal(generated.server?.url, undefined, 'Native app must load its bundled assets');
  console.log(`PASS: all ${files.length} native web files match the iOS copied bundle.`);
}
console.log('PASS: Capacitor lockfile, portable plugin Pods, app ID, shared scheme, permission strings, auth callback and privacy resource checks.');
await import('../native/2026-10-27_field-tools/2026-10-27_check-native.mjs');
console.log('Source checks only. Xcode compilation, signed install, WKWebView storage/privacy and physical iPhone acceptance are not verified.');
