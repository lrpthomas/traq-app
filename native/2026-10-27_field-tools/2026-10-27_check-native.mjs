import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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
const androidManifest = await read(base + 'android/src/main/AndroidManifest.xml');
for (const permission of ['android.permission.CAMERA', 'android.permission.ACCESS_FINE_LOCATION', 'android.permission.ACCESS_COARSE_LOCATION']) {
  assert.ok(androidManifest.includes(permission), 'Android plugin manifest missing ' + permission);
}
assert.match(androidManifest, /android\.hardware\.camera\.ar[\s\S]*android:required="false"/, 'ARCore feature must remain optional in plugin manifest');
assert.match(androidManifest, /com\.google\.ar\.core[\s\S]*android:value="optional"/, 'ARCore metadata must be optional in plugin manifest');
if (existsSync(path.join(root, 'android/app/src/main/assets/capacitor.config.json'))) {
  const androidPlugins = JSON.parse(await read('android/app/src/main/assets/capacitor.plugins.json'));
  assert.ok(
    Array.isArray(androidPlugins) && androidPlugins.some(entry => entry.pkg === '@lrp/field-tools' && entry.classpath === 'com.lrpdm.fieldtools.LRPFieldToolsPlugin'),
    'Android capacitor.plugins.json must register com.lrpdm.fieldtools.LRPFieldToolsPlugin'
  );
  const settingsGradle = await read('android/capacitor.settings.gradle');
  assert.ok(settingsGradle.includes("':lrp-field-tools'"), 'android/capacitor.settings.gradle must include :lrp-field-tools');
  const appBuildGradle = await read('android/app/capacitor.build.gradle');
  assert.ok(appBuildGradle.includes("project(':lrp-field-tools')"), 'android/app/capacitor.build.gradle must depend on :lrp-field-tools');
}
console.log('PASS: vendored field-tools dependency, iOS/Android native registration, sensor usage descriptions, ARCore optional manifest, and privacy resource. Xcode/Android device execution still required.');
