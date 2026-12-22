require 'json'
package = JSON.parse(File.read(File.join(__dir__, 'package.json')))
Pod::Spec.new do |s|
  s.name = 'LrpFieldTools'
  s.version = package['version']
  s.summary = package['description']
  s.license = { :type => 'Proprietary' }
  s.homepage = 'https://lrpdm.com'
  s.author = 'LRP'
  s.source = { :git => 'https://github.com/lrpthomas/field-tools.git', :tag => s.version.to_s }
  s.source_files = 'ios/Sources/LRPFieldToolsPlugin/*.swift'
  s.resource_bundles = { 'LRPFieldToolsPrivacy' => ['ios/Sources/LRPFieldToolsPlugin/PrivacyInfo.xcprivacy'] }
  s.ios.deployment_target = '14.0'
  s.dependency 'Capacitor', '>= 7.0', '< 9.0'
  s.swift_version = '5.9'
end
