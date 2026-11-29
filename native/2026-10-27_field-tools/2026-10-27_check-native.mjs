import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
const root = process.cwd();
const read = name => readFile(path.join(root, name), 'utf8');
const pkg = JSON.parse(await read('package.json'));
assert.equal(pkg.dependencies['@lrp/field-tools'], 'file:native/2026-10-27_field-tools', 'portable checked-in plugin dependency');
const config = JSON.parse(await read('ios/App/App/capacitor.config.json'));
assert.ok(config.packageClassList?.includes('LRPFieldToolsPlugin'), 'native plugin must be registered in copied Capacitor config');
const plist = await read('ios/App/App/Info.plist');
for (const permission of ['NSCameraUsageDescription', 'NSMotionUsageDescription', 'NSLocationWhenInUseUsageDescription']) assert.ok(plist.includes('<key>' + permission + '</key>'), permission);
const base = 'native/2026-10-27_field-tools/';
const privacy = await read(base + 'ios/Sources/LRPFieldToolsPlugin/PrivacyInfo.xcprivacy');
assert.ok(privacy.includes('NSPrivacyAccessedAPICategorySystemBootTime') && privacy.includes('35F9.1'));
const version = JSON.parse(await read('node_modules/@capacitor/ios/package.json')).version;
if (version.startsWith('7.')) {
  const pods = await read('ios/App/Podfile');
  assert.match(pods, /pod 'LrpFieldTools', :path => '\.\.\/\.\.\/native\/2026-10-27_field-tools'/);
  assert.ok((await read(base + 'LrpFieldTools.podspec')).includes("s.name = 'LrpFieldTools'"));
} else {
  const swift = await read('ios/App/CapApp-SPM/Package.swift');
  assert.ok(swift.includes('path: "../../../node_modules/@lrp/field-tools"'));
  assert.ok(swift.includes('.product(name: "LrpFieldTools", package: "LrpFieldTools")'));
  assert.ok((await read(base + 'Package.swift')).includes('.library(name: "LrpFieldTools"'));
}
console.log('PASS: vendored field-tools dependency, native registration, sensor usage descriptions and privacy resource. Xcode/device execution still required.');
