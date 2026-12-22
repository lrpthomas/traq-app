import Foundation
import UIKit
import ARKit
import SceneKit
import AVFoundation
import CoreMotion
import CoreLocation

/// Foreground, explicit capture only. Camera frames and continuous sensor streams are never stored.
final class FieldToolCaptureController: UIViewController, ARSessionDelegate, CLLocationManagerDelegate {
    private let kind: String
    private let purpose: String?
    private var completion: (([String: Any]?) -> Void)?
    private let motion = CMMotionManager()
    private let location = CLLocationManager()
    private let camera = ARSCNView(frame: .zero)
    private let status = UILabel()
    private let valueLabel = UILabel()
    private let axis = UISegmentedControl(items: ["Long edge", "Short edge"])
    private var generation = UUID()
    private var sessionID = UUID()
    private var running = false
    private var awaitingCamera = false
    private var awaitingLocation = false
    private var pendingCameraStart = false
    private var samples: [(position: SIMD3<Float>, time: Date, surface: String)] = []
    private var candidate: [String: Any]?
    private var sampleTime: Date?
    private var rawDegrees: Double?
    private var zeroDegrees = 0.0
    private var lastTracking = ""
    private var timer: Timer?

    init(kind: String, purpose: String?, completion: @escaping ([String: Any]?) -> Void) {
        self.kind = kind; self.purpose = purpose; self.completion = completion
        super.init(nibName: nil, bundle: nil)
        // Cleanup also runs for non-camera tools and before presentation completes.
        camera.scene = SCNScene()
    }
    required init?(coder: NSCoder) { fatalError("Use explicit field capture initialization") }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .portrait }
    override var preferredInterfaceOrientationForPresentation: UIInterfaceOrientation { .portrait }
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let title = UILabel(); title.text = kind == "measure" ? (purpose == "height" ? "Check vertical height" : purpose == "diameter" ? "Estimate trunk diameter" : "Camera tape measure") : kind.capitalized
        title.font = .preferredFont(forTextStyle: .title2); title.numberOfLines = 2
        status.numberOfLines = 4; status.font = .preferredFont(forTextStyle: .subheadline)
        status.text = "Tap Start to request the required sensor. Record explicitly to use a reading."
        valueLabel.text = "—"; valueLabel.font = .monospacedDigitSystemFont(ofSize: 30, weight: .medium)
        let stack = UIStackView(arrangedSubviews: [title]); stack.axis = .vertical; stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        let information = UIStackView(); information.axis = .vertical; information.spacing = 12
        if kind == "measure" {
            camera.translatesAutoresizingMaskIntoConstraints = false
            let crosshair = UILabel(); crosshair.text = "+"; crosshair.font = .systemFont(ofSize: 40); crosshair.textColor = .yellow
            crosshair.translatesAutoresizingMaskIntoConstraints = false; camera.addSubview(crosshair)
            NSLayoutConstraint.activate([crosshair.centerXAnchor.constraint(equalTo: camera.centerXAnchor), crosshair.centerYAnchor.constraint(equalTo: camera.centerYAnchor)])
            stack.addArrangedSubview(camera)
            camera.heightAnchor.constraint(equalTo: view.heightAnchor, multiplier: 0.28).isActive = true
            camera.session.delegateQueue = .main; camera.session.delegate = self
            let instructions = UILabel(); instructions.font = .preferredFont(forTextStyle: .footnote); instructions.numberOfLines = 0
            instructions.text = purpose == "height" ? "Aim at the uphill ground reference, then at the measurement point on the trunk. This checks vertical height; leaning stems need an appropriate manual reference." : purpose == "diameter" ? "Aim at two visible trunk edges at the confirmed height. This is an edge-to-edge estimate, not a tape wrap or a scan of the hidden trunk." : "Scan a textured surface. Aim the center crosshair at each endpoint. Keep the camera in the same tracking session."
            information.addArrangedSubview(instructions)
        }
        information.addArrangedSubview(valueLabel); information.addArrangedSubview(status)
        if kind == "level" {
            axis.selectedSegmentIndex = 0; axis.addTarget(self, action: #selector(axisChanged), for: .valueChanged); information.addArrangedSubview(axis)
        }
        // Only explanations/values scroll: camera and capture controls stay visible on small screens.
        let scroll = UIScrollView(); scroll.alwaysBounceVertical = true
        information.translatesAutoresizingMaskIntoConstraints = false; scroll.addSubview(information)
        NSLayoutConstraint.activate([information.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor), information.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor), information.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor), information.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor), information.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor), scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 60)])
        stack.addArrangedSubview(scroll)
        let actions = UIStackView(); actions.axis = .horizontal; actions.distribution = .fillEqually; actions.spacing = 8
        actions.addArrangedSubview(button("Start", #selector(start)))
        if kind == "measure" { actions.addArrangedSubview(button("Mark point", #selector(markPoint))) }
        if kind == "level" { actions.addArrangedSubview(button("Zero", #selector(setZero))) }
        actions.addArrangedSubview(button("Reset", #selector(reset)))
        stack.addArrangedSubview(actions)
        let buttons = UIStackView(arrangedSubviews: [button("Record reading", #selector(record)), button("Cancel", #selector(cancel))]); buttons.axis = .horizontal; buttons.distribution = .fillEqually
        stack.addArrangedSubview(buttons); view.addSubview(stack)
        NSLayoutConstraint.activate([stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12), stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 16), stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16), stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -12)])
        location.delegate = self; location.desiredAccuracy = kCLLocationAccuracyBest; location.headingFilter = 1
        NotificationCenter.default.addObserver(self, selector: #selector(background), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(activeAgain), name: UIApplication.didBecomeActiveNotification, object: nil)
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.expireStaleReading() }
    }
    private func button(_ title: String, _ selector: Selector) -> UIButton {
        let b = UIButton(type: .system); b.setTitle(title, for: .normal); b.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        b.addTarget(self, action: selector, for: .touchUpInside); b.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true; return b
    }
    private func envelope(value: Double, method: String, details: [String: Any], at: Date = Date()) -> [String: Any] {
        ["schemaVersion": 1, "id": UUID().uuidString, "kind": kind, "value": value, "unit": ["level", "compass"].contains(kind) ? "deg" : "m", "capturedAt": ISO8601DateFormatter().string(from: at), "method": method, "estimated": true, "details": details]
    }
    private func show(_ value: Double, details: String = "") {
        valueLabel.text = String(format: "%.3f %@", value, ["level", "compass"].contains(kind) ? "°" : "m")
        status.text = details
    }
    @objc private func start() {
        guard !running, !awaitingCamera, !awaitingLocation else { return }
        generation = UUID(); clearReading(); zeroDegrees = 0
        if kind == "measure" { startCamera(); return }
        if kind == "level" {
            guard motion.isDeviceMotionAvailable else { status.text = "Device motion unavailable. Manual entry remains available in the app."; return }
            running = true; let attempt = generation; motion.deviceMotionUpdateInterval = 0.1
            motion.startDeviceMotionUpdates(using: .xArbitraryZVertical, to: .main) { [weak self] sample, error in
                guard let self, self.running, self.generation == attempt else { return }
                guard error == nil, let sample else { self.stop(); self.status.text = "Motion unavailable or permission denied."; return }
                let a = sample.userAcceleration
                guard hypot(hypot(a.x, a.y), a.z) < 0.05, (0...1).contains(ProcessInfo.processInfo.systemUptime - sample.timestamp) else { self.clearReading(); self.status.text = "Hold the phone still. No current reading."; return }
                let component = self.axis.selectedSegmentIndex == 0 ? -sample.gravity.y : sample.gravity.x
                let raw = asin(max(-1, min(1, component))) * 180 / .pi
                self.rawDegrees = raw; self.sampleTime = Date()
                self.candidate = self.envelope(value: raw - self.zeroDegrees, method: "core-motion", details: ["axis": self.axis.selectedSegmentIndex == 0 ? "long-edge" : "short-edge", "reference": self.zeroDegrees == 0 ? "gravity" : "relative-zero", "rawDegrees": raw, "referenceZeroDeg": self.zeroDegrees])
                self.show(raw - self.zeroDegrees, details: "Live inclination estimate. Relative zero clears on reset, axis change or background.")
            }
            return
        }
        guard CLLocationManager.locationServicesEnabled() else { status.text = "Location services are disabled."; return }
        if kind == "compass" && !CLLocationManager.headingAvailable() { status.text = "Compass is unavailable on this device."; return }
        switch location.authorizationStatus {
        case .notDetermined: awaitingLocation = true; location.requestWhenInUseAuthorization()
        case .authorizedAlways, .authorizedWhenInUse: startLocation()
        default: status.text = "Location permission denied or restricted. Manual entry remains available."
        }
    }
    private func startLocation() {
        guard UIApplication.shared.applicationState == .active else { return }
        awaitingLocation = false; running = true
        location.startUpdatingLocation()
        if kind == "compass" { location.headingOrientation = headingOrientation(); location.startUpdatingHeading() }
        status.text = kind == "compass" ? "Keep clear of magnetic interference. Waiting for a calibrated heading…" : "Waiting for GPS elevation and vertical accuracy…"
    }
    private func headingOrientation() -> CLDeviceOrientation {
        switch view.window?.windowScene?.interfaceOrientation {
        case .landscapeLeft: return .landscapeLeft
        case .landscapeRight: return .landscapeRight
        case .portraitUpsideDown: return .portraitUpsideDown
        default: return .portrait
        }
    }
    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        coordinator.animate(alongsideTransition: nil) { [weak self] _ in guard let self else { return }; self.location.headingOrientation = self.headingOrientation(); if self.kind == "compass" { self.clearReading() } }
    }
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard awaitingLocation else { return }
        if [.authorizedAlways, .authorizedWhenInUse].contains(manager.authorizationStatus) { startLocation() }
        else if manager.authorizationStatus != .notDetermined { awaitingLocation = false; status.text = "Location permission denied or restricted." }
    }
    func locationManager(_ manager: CLLocationManager, didUpdateHeading heading: CLHeading) {
        guard running, kind == "compass", heading.headingAccuracy >= 0, (0...5).contains(Date().timeIntervalSince(heading.timestamp)) else { return }
        let isTrue = heading.trueHeading >= 0; let degrees = isTrue ? heading.trueHeading : heading.magneticHeading
        guard degrees.isFinite, (0..<360).contains(degrees) else { return }
        sampleTime = heading.timestamp
        candidate = envelope(value: degrees, method: "core-location-heading", details: ["reference": isTrue ? "true" : "magnetic", "headingAccuracyDeg": heading.headingAccuracy, "deviceAxis": "screen-top"], at: heading.timestamp)
        show(degrees, details: "\(isTrue ? "True" : "Magnetic") north · accuracy ±\(String(format: "%.1f", heading.headingAccuracy))°. Record only when the reading is stable.")
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard running, kind == "elevation", let sample = locations.last, sample.verticalAccuracy >= 0, sample.altitude.isFinite, (0...10).contains(Date().timeIntervalSince(sample.timestamp)) else { return }
        sampleTime = sample.timestamp
        candidate = envelope(value: sample.altitude, method: "core-location-altitude", details: ["verticalAccuracyM": sample.verticalAccuracy, "horizontalAccuracyM": sample.horizontalAccuracy, "reference": "mean-sea-level"], at: sample.timestamp)
        show(sample.altitude, details: "GPS elevation ±\(String(format: "%.1f", sample.verticalAccuracy)) m vertical accuracy. Not tree height or ground-relative height.")
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) { guard running || awaitingLocation else { return }; clearReading(); status.text = "Location/heading unavailable. Retry Start if the problem persists."; stop() }
    private func startCamera() {
        guard ARWorldTrackingConfiguration.isSupported else { status.text = "AR world tracking is unsupported on this device."; return }
        let attempt = generation
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: runCamera()
        case .notDetermined:
            awaitingCamera = true
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in DispatchQueue.main.async {
                guard let self, self.generation == attempt, self.completion != nil else { return }
                self.awaitingCamera = false
                guard granted else { self.status.text = "Camera permission denied. Manual measurement entry remains available."; return }
                self.pendingCameraStart = true; self.activeAgain()
            } }
        default: status.text = "Camera permission denied or restricted. Enable access in Settings or use manual entry."
        }
    }
    private func runCamera() {
        guard UIApplication.shared.applicationState == .active else { pendingCameraStart = true; return }
        pendingCameraStart = false; running = true; sessionID = UUID(); lastTracking = ""; resetPoints()
        let config = ARWorldTrackingConfiguration(); config.planeDetection = [.horizontal, .vertical]
        camera.session.run(config, options: [.resetTracking, .removeExistingAnchors]); status.text = "Scan the surface until tracking is normal, then mark two endpoints."
    }
    private var cameraReady: Bool {
        guard running, let frame = camera.session.currentFrame, (0...1).contains(ProcessInfo.processInfo.systemUptime - frame.timestamp) else { return false }
        if case .normal = frame.camera.trackingState { return true }; return false
    }
    @objc private func markPoint() {
        guard cameraReady else { resetPoints(); status.text = "Tracking is limited or stale. Scan the surface and start the pair again."; return }
        if samples.count == 2 { resetPoints() }
        let center = CGPoint(x: camera.bounds.midX, y: camera.bounds.midY)
        var result: ARRaycastResult?, surface = "detected-plane"
        if let query = camera.raycastQuery(from: center, allowing: .existingPlaneGeometry, alignment: .any) { result = camera.session.raycast(query).first }
        if result == nil, let query = camera.raycastQuery(from: center, allowing: .estimatedPlane, alignment: .any) { result = camera.session.raycast(query).first; surface = "estimated-plane" }
        guard let result else { status.text = "No usable surface under the crosshair. Move and scan the surface."; return }
        let c = result.worldTransform.columns.3, point = SIMD3<Float>(c.x, c.y, c.z)
        guard point.x.isFinite, point.y.isFinite, point.z.isFinite else { return }
        samples.append((point, Date(), surface))
        let marker = SCNNode(geometry: SCNSphere(radius: 0.006)); marker.geometry?.firstMaterial?.diffuse.contents = UIColor.systemYellow; marker.simdPosition = point; marker.name = "field-endpoint"; camera.scene.rootNode.addChildNode(marker)
        guard samples.count == 2 else { status.text = "First point marked. Aim at the second endpoint and mark it."; return }
        let delta = samples[1].position - samples[0].position
        let metres = purpose == "height" ? Double(delta.y) : Double(simd_length(delta))
        guard metres.isFinite, (0.01...50).contains(metres) else { resetPoints(); status.text = purpose == "height" ? "Mark ground first, then a higher point (0.01–50 m)." : "Distance must be 0.01–50 m. Mark the pair again."; return }
        let endpoints: [[String: Any]] = samples.map { ["x": Double($0.position.x), "y": Double($0.position.y), "z": Double($0.position.z), "capturedAt": ISO8601DateFormatter().string(from: $0.time), "surface": $0.surface] }
        candidate = envelope(value: metres, method: "arkit-raycast", details: ["sessionId": sessionID.uuidString, "endpoints": endpoints, "dimension": purpose == "height" ? "vertical" : "straight-line", "purpose": purpose ?? "distance", "tracking": "normal", "circumferenceMeasured": false])
        show(metres, details: "AR estimate. Record to use this pair, or Reset to retake. Plane tracking does not certify its accuracy.")
    }
    func session(_ session: ARSession, cameraDidChangeTrackingState camera: ARCamera) {
        guard running else { return }
        let state: String; switch camera.trackingState { case .normal: state = "normal"; case .limited: state = "limited"; case .notAvailable: state = "unavailable" }
        guard state != lastTracking else { return }; lastTracking = state
        if state != "normal" { resetPoints(); status.text = "Tracking \(state). Any unrecorded pair was cleared." }
        else if samples.isEmpty { status.text = "Tracking normal. Aim at the first endpoint." }
    }
    func sessionWasInterrupted(_ session: ARSession) { stop(); status.text = "AR interrupted. Start a new pair when ready." }
    func session(_ session: ARSession, didFailWithError error: Error) { stop(); status.text = "AR tracking failed. Start again; no reading was recorded." }
    @objc private func record() {
        guard let candidate else { status.text = "No usable reading. Start and capture first."; return }
        if kind == "measure" { guard cameraReady, samples.count == 2 else { resetPoints(); status.text = "Tracking changed. Retake both endpoints."; return } }
        else { guard let sampleTime, (0...(kind == "elevation" ? 10 : 2)).contains(Date().timeIntervalSince(sampleTime)) else { clearReading(); status.text = "Reading is stale. Capture again."; return } }
        finish(candidate)
    }
    @objc private func axisChanged() { clearReading(); zeroDegrees = 0 }
    @objc private func setZero() { guard running, let rawDegrees, let sampleTime, (0...1).contains(Date().timeIntervalSince(sampleTime)) else { status.text = "A fresh still reading is required for zero."; return }; zeroDegrees = rawDegrees; candidate = nil; status.text = "Relative zero set. Wait for the next reading." }
    @objc private func reset() { stop(); status.text = "Reset. Start a new capture when ready." }
    private func clearReading() { candidate = nil; rawDegrees = nil; sampleTime = nil; valueLabel.text = "—" }
    private func resetPoints() { samples.removeAll(); clearReading(); camera.scene.rootNode.childNodes.filter { $0.name == "field-endpoint" }.forEach { $0.removeFromParentNode() } }
    private func stop() { generation = UUID(); running = false; awaitingCamera = false; awaitingLocation = false; pendingCameraStart = false; motion.stopDeviceMotionUpdates(); location.stopUpdatingLocation(); location.stopUpdatingHeading(); camera.session.pause(); zeroDegrees = 0; resetPoints() }
    private func expireStaleReading() { guard kind != "measure", candidate != nil, let sampleTime else { return }; if Date().timeIntervalSince(sampleTime) > (kind == "elevation" ? 10 : 2) { clearReading(); status.text = "Reading expired. Waiting for a fresh sample." } }
    @objc private func background() { stop(); status.text = "Capture stopped in the background. Start again; unrecorded readings were cleared." }
    @objc private func activeAgain() { guard completion != nil, UIApplication.shared.applicationState == .active else { return }; if pendingCameraStart { runCamera() }; if awaitingLocation && [.authorizedAlways, .authorizedWhenInUse].contains(location.authorizationStatus) { startLocation() } }
    @objc private func cancel() { finish(nil) }
    func finish(_ reading: [String: Any]?) { guard let done = completion else { return }; completion = nil; stop(); timer?.invalidate(); timer = nil; NotificationCenter.default.removeObserver(self); dismiss(animated: true) { done(reading) } }
    override func viewDidDisappear(_ animated: Bool) { super.viewDidDisappear(animated); if isBeingDismissed || presentingViewController == nil { finish(nil) } }
    deinit { motion.stopDeviceMotionUpdates(); location.stopUpdatingLocation(); location.stopUpdatingHeading(); timer?.invalidate(); NotificationCenter.default.removeObserver(self) }
}
