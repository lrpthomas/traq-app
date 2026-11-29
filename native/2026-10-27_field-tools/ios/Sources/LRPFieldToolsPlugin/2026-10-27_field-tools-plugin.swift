import Foundation
import Capacitor
import UIKit

@objc(LRPFieldToolsPlugin)
public class LRPFieldToolsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LRPFieldToolsPlugin"
    public let jsName = "LRPFieldTools"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelCapture", returnType: CAPPluginReturnPromise)
    ]
    private var controller: FieldToolCaptureController?
    @objc public func capture(_ call: CAPPluginCall) {
        let kind = call.getString("kind") ?? ""
        guard ["measure", "level", "compass", "elevation"].contains(kind) else { call.reject("Unsupported native field tool."); return }
        DispatchQueue.main.async { [weak self] in
            guard let self, let host = self.bridge?.viewController else { call.reject("App view unavailable."); return }
            guard self.controller == nil, host.presentedViewController == nil else { call.reject("Close the current native dialog first."); return }
            let screen = FieldToolCaptureController(kind: kind, purpose: call.getString("purpose")) { [weak self] reading in
                self?.controller = nil
                call.resolve(["reading": reading as Any? ?? NSNull()])
            }
            self.controller = screen
            screen.modalPresentationStyle = .fullScreen
            screen.isModalInPresentation = true
            host.present(screen, animated: true)
        }
    }
    @objc public func cancelCapture(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in self?.controller?.finish(nil); call.resolve() }
    }
}
