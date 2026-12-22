// swift-tools-version: 5.9
import PackageDescription
let package = Package(
    name: "LrpFieldTools",
    platforms: [.iOS(.v15)],
    products: [.library(name: "LrpFieldTools", targets: ["LRPFieldToolsPlugin"])],
    dependencies: [.package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0")],
    targets: [.target(name: "LRPFieldToolsPlugin", dependencies: [.product(name: "Capacitor", package: "capacitor-swift-pm")], path: "ios/Sources/LRPFieldToolsPlugin", resources: [.process("PrivacyInfo.xcprivacy")])]
)
