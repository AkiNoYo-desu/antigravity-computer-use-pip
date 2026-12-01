import AppKit
import ApplicationServices
import AVFoundation
import CoreMedia
import QuartzCore
import ScreenCaptureKit

// MARK: - Codex-parity Picture-in-Picture preview
//
// Reverse-engineered from Codex Computer Use's `PIPStackWindow` / `PIPStackItem`:
//   styleMask = .nonactivatingPanel (0x80), opaque = false, hasShadow = false,
//   collectionBehavior = .transient | .fullScreenAuxiliary (0x108),
//   content corner radius = 8pt, proportional fit capped at 400pt,
//   hover control = 22pt circular, spring mass 1 / damping 18.
//
// When attached to a host window (default: Antigravity's main window), the panel
// acts as a child window of the host: same .normal window level, Z-ordered above
// the host when active (and naturally covered when other apps come to front),
// anchored in lockstep to the host's bounds, and hidden when the host minimizes
// or switches Spaces. Pass host_window_id=0 for standalone floating mode.

final class PiPPanelController: NSObject, NSWindowDelegate, SCStreamOutput, SCStreamDelegate {
    static let shared = PiPPanelController()

    private var panel: PiPPanel?
    private var contentView: PiPContentView?
    private var stream: SCStream?
    private var streamQueue = DispatchQueue(label: "com.antigravity.pip.capture", qos: .userInteractive)

    private(set) var targetWindowID: Int = 0
    private(set) var hostWindowID: Int = 0
    private(set) var hostPID: Int32 = 0
    private(set) var isActive = false
    private(set) var userClosed = false

    private var sourceSize: CGSize = .zero
    private var displaySize: CGSize = .zero
    private var maxDisplaySize: CGFloat = 400
    private var fps: Int = 30
    private var streamGeneration = 0
    private var streamUsesDisplayFilter = false
    private var isRestartingStream = false
    private var streamDisplayFrame: CGRect = .zero
    private var displayLink: CADisplayLink?
    private var idleTimer: Timer?
    private var lastWindowBounds: CGRect = .zero
    private var lastHostBounds: CGRect = .zero
    private var hostRelativeOffset: CGPoint = CGPoint(x: -16, y: 16)
    private var isHostMinimized = false
    private var hostOffScreenTicks = 0
    private var hostAXWindow: AXUIElement?
    private var axObserver: AXObserver?
    private var workspaceObservers: [NSObjectProtocol] = []
    private var isProgrammaticFrameUpdate = false

    private override init() { super.init() }

    // MARK: - Public API (main thread)

    func start(windowID: Int, hostWindowID requestedHostID: Int? = nil, fps requestedFPS: Int? = nil, maxDisplaySize requestedMax: CGFloat? = nil) throws -> [String: Any] {
        guard windowID > 0 else {
            throw NSError(domain: "PiP", code: 400, userInfo: [NSLocalizedDescriptionKey: "preview_start requires a positive window_id"])
        }
        if let f = requestedFPS, f >= 1, f <= 60 { fps = f }
        if let m = requestedMax, m >= 120, m <= 1200 { maxDisplaySize = m }

        let info = Self.windowInfo(windowID: windowID)
        let bounds = (info?["bounds"] as? CGRect) ?? .zero
        if bounds.width < 2 || bounds.height < 2 {
            throw NSError(domain: "PiP", code: 404, userInfo: [NSLocalizedDescriptionKey: "Window \(windowID) not found or has no drawable bounds"])
        }

        // Resolve host window: explicit >0, explicit 0 (floating), or auto-detect Antigravity.
        let resolvedHostID: Int
        if let reqHost = requestedHostID {
            if reqHost > 0 {
                guard Self.windowInfo(windowID: reqHost) != nil else {
                    throw NSError(domain: "PiP", code: 404, userInfo: [NSLocalizedDescriptionKey: "Host window \(reqHost) not found"])
                }
                resolvedHostID = reqHost
            } else {
                resolvedHostID = 0
            }
        } else {
            resolvedHostID = Self.findDefaultHostWindowID(excluding: windowID)
        }

        if resolvedHostID != hostWindowID {
            hostRelativeOffset = CGPoint(x: -16, y: 16)
            lastHostBounds = .zero
        }
        hostWindowID = resolvedHostID
        hostPID = Int32((resolvedHostID > 0 ? (Self.windowInfo(windowID: resolvedHostID)?["pid"] as? Int) : nil) ?? 0)

        targetWindowID = windowID
        sourceSize = bounds.size
        lastWindowBounds = bounds
        userClosed = false

        displaySize = Self.displaySize(for: sourceSize, maxDisplaySize: maxDisplaySize)
        ensurePanel()
        configurePanelMode()
        applyDisplaySize(animated: false)
        positionIfNeeded()
        isActive = true
        if hostWindowID > 0 {
            syncWithHostWindow(forceOrder: true)
        } else {
            panel?.orderFront(nil)
        }
        startMonitor()
        startHostObservers()

        restartStream()
        return status()
    }

    func stop() -> [String: Any] {
        isActive = false
        stopStream()
        stopMonitor()
        stopHostObservers()
        panel?.orderOut(nil)
        return status()
    }

    /// Called when the user clicks the hover close button.
    func closeFromUser() {
        userClosed = true
        _ = stop()
    }

    func status() -> [String: Any] {
        var out: [String: Any] = [
            "active": isActive,
            "userClosed": userClosed,
            "mode": hostWindowID > 0 ? "child" : "floating",
            "hostWindowId": hostWindowID,
            "windowId": targetWindowID,
            "fps": fps,
            "maxDisplaySize": Double(maxDisplaySize),
            "sourceSize": ["width": Double(sourceSize.width), "height": Double(sourceSize.height)],
            "displaySize": ["width": Double(displaySize.width), "height": Double(displaySize.height)],
            "visible": panel?.isVisible ?? false,
            "cornerRadius": 8.0,
        ]
        if let f = panel?.frame {
            out["frame"] = ["x": Double(f.origin.x), "y": Double(f.origin.y), "width": Double(f.width), "height": Double(f.height)]
        }
        if let stats = contentView?.captureStats() {
            out["capture"] = stats
        }
        return out
    }

    // MARK: - Geometry (matches Codex `displaySizeForSourceSize:` + 400pt cap)

    static func displaySize(for source: CGSize, maxDisplaySize: CGFloat) -> CGSize {
        guard source.width > 0, source.height > 0 else { return .zero }
        let cap = min(max(1, maxDisplaySize), 400)
        let scale = min(cap / source.width, cap / source.height)
        return CGSize(width: max(1, source.width * scale), height: max(1, source.height * scale))
    }

    static func windowInfo(windowID: Int) -> [String: Any]? {
        let direct = (CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(windowID)) as? [[String: Any]]) ?? []
        let list = direct.isEmpty ? ((CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]]) ?? []) : direct
        for w in list {
            guard let num = w[kCGWindowNumber as String] as? Int, num == windowID else { continue }
            guard let b = w[kCGWindowBounds as String] as? [String: Any] else { continue }
            let rect = CGRect(
                x: (b["X"] as? NSNumber)?.doubleValue ?? 0,
                y: (b["Y"] as? NSNumber)?.doubleValue ?? 0,
                width: (b["Width"] as? NSNumber)?.doubleValue ?? 0,
                height: (b["Height"] as? NSNumber)?.doubleValue ?? 0
            )
            return [
                "bounds": rect,
                "pid": w[kCGWindowOwnerPID as String] as? Int ?? 0,
                "name": w[kCGWindowName as String] as? String ?? "",
                "onScreen": (w[kCGWindowIsOnscreen as String] as? Bool) ?? false,
            ]
        }
        return nil
    }

    private static func isOnScreen(windowID: Int) -> Bool {
        if let info = windowInfo(windowID: windowID), let onScreen = info["onScreen"] as? Bool {
            return onScreen
        }
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else { return false }
        return list.contains { ($0[kCGWindowNumber as String] as? Int) == windowID }
    }

    static func cgRectToCocoa(_ cgRect: CGRect) -> NSRect {
        let primaryHeight = NSScreen.screens.first?.frame.height ?? 1080.0
        let y = primaryHeight - (cgRect.origin.y + cgRect.size.height)
        return NSRect(x: cgRect.origin.x, y: y, width: cgRect.size.width, height: cgRect.size.height)
    }

    static func findDefaultHostWindowID(excluding excludedWindowID: Int) -> Int {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return 0 }
        for w in list {
            guard let layer = w[kCGWindowLayer as String] as? Int, layer == 0 else { continue }
            guard let num = w[kCGWindowNumber as String] as? Int, num != excludedWindowID else { continue }
            let owner = w[kCGWindowOwnerName as String] as? String ?? ""
            if owner.localizedCaseInsensitiveContains("Antigravity") {
                if let b = w[kCGWindowBounds as String] as? [String: Any],
                   ((b["Width"] as? NSNumber)?.doubleValue ?? 0) >= 100,
                   ((b["Height"] as? NSNumber)?.doubleValue ?? 0) >= 100 {
                    return num
                }
            }
        }
        return 0
    }

    // MARK: - Panel construction

    private func ensurePanel() {
        if panel == nil {
            let p = PiPPanel(
                contentRect: NSRect(x: 0, y: 0, width: displaySize.width, height: displaySize.height),
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            p.isOpaque = false
            p.backgroundColor = .clear
            p.hasShadow = true // system-composited rounded shadow; Codex uses a layer shadow inside a padded envelope window
            p.level = .floating
            p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            p.hidesOnDeactivate = false
            p.isMovableByWindowBackground = false
            p.isReleasedWhenClosed = false
            p.acceptsMouseMovedEvents = true
            p.ignoresMouseEvents = false
            p.isFloatingPanel = true
            p.becomesKeyOnlyIfNeeded = true
            p.delegate = self

            let view = PiPContentView(frame: NSRect(origin: .zero, size: displaySize))
            view.controller = self
            view.autoresizingMask = [.width, .height]
            p.contentView = view
            contentView = view
            panel = p
        }
    }

    private func configurePanelMode() {
        guard let panel else { return }
        if sourceSize.width > 0 && sourceSize.height > 0 {
            panel.contentAspectRatio = sourceSize
        }
        panel.level = .floating
        panel.isFloatingPanel = true
    }

    private func withProgrammaticFrameUpdate(_ body: () -> Void) {
        let prev = isProgrammaticFrameUpdate
        isProgrammaticFrameUpdate = true
        defer { isProgrammaticFrameUpdate = prev }
        body()
    }

    private func applyDisplaySize(animated: Bool) {
        guard let panel, let view = contentView else { return }
        var frame = panel.frame
        let old = frame.size
        frame.size = displaySize
        // Keep the top-left corner anchored while resizing.
        frame.origin.y += old.height - displaySize.height
        withProgrammaticFrameUpdate {
            if animated {
                NSAnimationContext.runAnimationGroup { ctx in
                    ctx.duration = 0.18
                    panel.animator().setFrame(frame, display: true)
                }
            } else {
                panel.setFrame(frame, display: true)
            }
        }
        view.frame = NSRect(origin: .zero, size: displaySize)
        view.layoutLayers(size: displaySize)
    }

    private func positionIfNeeded() {
        guard let panel else { return }
        if hostWindowID > 0, let info = Self.windowInfo(windowID: hostWindowID), let hostCG = info["bounds"] as? CGRect {
            lastHostBounds = hostCG
            let hostCocoa = Self.cgRectToCocoa(hostCG)
            withProgrammaticFrameUpdate {
                panel.setFrameOrigin(anchoredOrigin(for: hostCocoa, size: panel.frame.size))
            }
            return
        }
        guard let screen = NSScreen.main ?? NSScreen.screens.first else { return }
        if panel.frame.origin == .zero {
            let visible = screen.visibleFrame
            let margin: CGFloat = 24
            let origin = CGPoint(x: visible.maxX - displaySize.width - margin, y: visible.minY + margin)
            withProgrammaticFrameUpdate {
                panel.setFrameOrigin(origin)
            }
        }
    }

    private func anchoredOrigin(for hostCocoa: NSRect, size: CGSize) -> CGPoint {
        var x = hostCocoa.maxX + hostRelativeOffset.x - size.width
        var y = hostCocoa.minY + hostRelativeOffset.y
        let pad: CGFloat = 8
        if hostCocoa.width >= size.width + pad * 2 {
            x = min(max(x, hostCocoa.minX + pad), hostCocoa.maxX - size.width - pad)
        } else {
            x = hostCocoa.midX - size.width / 2
        }
        if hostCocoa.height >= size.height + pad * 2 {
            y = min(max(y, hostCocoa.minY + pad), hostCocoa.maxY - size.height - pad)
        } else {
            y = hostCocoa.minY + pad
        }
        let scale = panel?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
        return CGPoint(x: (x * scale).rounded() / scale, y: (y * scale).rounded() / scale)
    }

    func updateHostRelativeOffset() {
        guard hostWindowID > 0, let panel,
              let info = Self.windowInfo(windowID: hostWindowID),
              let hostCG = info["bounds"] as? CGRect else { return }
        let hostCocoa = Self.cgRectToCocoa(hostCG)
        let f = panel.frame
        hostRelativeOffset = CGPoint(x: f.maxX - hostCocoa.maxX, y: f.minY - hostCocoa.minY)
    }

    // MARK: - Capture stream

    private func restartStream() {
        guard isActive, targetWindowID > 0 else { return }
        isRestartingStream = true
        streamGeneration += 1
        let generation = streamGeneration
        let winID = targetWindowID
        let captureFPS = fps
        let size = sourceSize

        Task { [weak self] in
            guard let self else { return }
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                guard let scWindow = content.windows.first(where: { Int($0.windowID) == winID }) else {
                    fputs("[PiP] SCWindow \(winID) not found in SCShareableContent (\(content.windows.count) windows)\n", stderr)
                    await MainActor.run { [weak self] in
                        guard let self, generation == self.streamGeneration else { return }
                        self.isRestartingStream = false
                        self.contentView?.setPlaceholder(true)
                    }
                    return
                }
                guard generation == self.streamGeneration else { return }

                let filter: SCContentFilter
                let cfg = SCStreamConfiguration()
                let useDisplayFilter = Self.isOnScreen(windowID: winID)
                var chosenDisplayFrame: CGRect = .zero
                var initialCropRect: CGRect? = nil
                var initialSurfaceSize: CGSize? = nil
                if useDisplayFilter,
                   let display = content.displays.first(where: { $0.frame.intersects(scWindow.frame) }) ?? content.displays.first {
                    filter = SCContentFilter(display: display, including: [scWindow])
                    chosenDisplayFrame = display.frame
                    initialCropRect = CGRect(
                        x: scWindow.frame.origin.x - display.frame.origin.x,
                        y: scWindow.frame.origin.y - display.frame.origin.y,
                        width: scWindow.frame.width,
                        height: scWindow.frame.height
                    )
                    initialSurfaceSize = display.frame.size
                    let scale = min(2.0, NSScreen.main?.backingScaleFactor ?? 2.0)
                    cfg.width = max(2, Int((display.frame.width * scale).rounded()))
                    cfg.height = max(2, Int((display.frame.height * scale).rounded()))
                    cfg.scalesToFit = false
                } else {
                    filter = SCContentFilter(desktopIndependentWindow: scWindow)
                    cfg.width = max(2, Int(size.width.rounded()))
                    cfg.height = max(2, Int(size.height.rounded()))
                    cfg.scalesToFit = true
                }
                cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(1, captureFPS)))
                cfg.pixelFormat = kCVPixelFormatType_32BGRA
                cfg.showsCursor = false
                cfg.capturesAudio = false
                cfg.queueDepth = 3
                cfg.ignoreShadowsDisplay = true
                cfg.ignoreShadowsSingleWindow = true
                cfg.shouldBeOpaque = true

                let s = SCStream(filter: filter, configuration: cfg, delegate: self)
                try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.streamQueue)
                try await s.startCapture()

                await MainActor.run {
                    guard generation == self.streamGeneration else {
                        s.stopCapture { _ in }
                        return
                    }
                    let oldStream = self.stream
                    self.stream = s
                    self.streamUsesDisplayFilter = (initialCropRect != nil)
                    self.streamDisplayFrame = chosenDisplayFrame
                    self.isRestartingStream = false
                    self.contentView?.setInitialCrop(cropRect: initialCropRect, surfaceSize: initialSurfaceSize)
                    self.contentView?.setPlaceholder(false)
                    oldStream?.stopCapture { _ in }
                }
            } catch {
                fputs("[PiP] stream start failed: \(error)\n", stderr)
                await MainActor.run {
                    guard generation == self.streamGeneration else { return }
                    self.isRestartingStream = false
                    self.contentView?.setPlaceholder(true)
                }
            }
        }
    }

    private func stopStream() {
        streamGeneration += 1
        isRestartingStream = false
        guard let s = stream else { return }
        stream = nil
        s.stopCapture { _ in }
    }

    // MARK: - SCStreamOutput

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, stream === self.stream else { return }
        guard CMSampleBufferIsValid(sampleBuffer), CMSampleBufferDataIsReady(sampleBuffer) else { return }

        let frameInfo = (CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?.first
        if let statusRaw = frameInfo?[.status] as? Int,
           let frameStatus = SCFrameStatus(rawValue: statusRaw),
           frameStatus != .complete {
            return
        }

        if let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: true) as? [CFMutableDictionary] {
            if let first = attachments.first {
                CFDictionarySetValue(
                    first,
                    Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
                    Unmanaged.passUnretained(kCFBooleanTrue).toOpaque()
                )
            }
        }

        let isDisplayMode = streamUsesDisplayFilter
        var cropRect: CGRect? = nil
        var surfaceSize: CGSize? = nil
        if isDisplayMode {
            if let boundingDict = frameInfo?[.boundingRect] as? NSDictionary,
               var rect = CGRect(dictionaryRepresentation: boundingDict),
               rect.width > 1, rect.height > 1 {
                if sourceSize.width > 2, rect.width < sourceSize.width - 2 {
                    if rect.minX <= 1 { rect.origin.x = rect.maxX - sourceSize.width }
                    rect.size.width = sourceSize.width
                }
                if sourceSize.height > 2, rect.height < sourceSize.height - 2 {
                    if rect.minY <= 1 { rect.origin.y = rect.maxY - sourceSize.height }
                    rect.size.height = sourceSize.height
                }
                cropRect = rect
            }
            let scaleFactor = CGFloat((frameInfo?[.scaleFactor] as? NSNumber)?.doubleValue ?? Double(NSScreen.main?.backingScaleFactor ?? 2.0))
            if let imageBuf = CMSampleBufferGetImageBuffer(sampleBuffer), scaleFactor > 0 {
                surfaceSize = CGSize(
                    width: CGFloat(CVPixelBufferGetWidth(imageBuf)) / scaleFactor,
                    height: CGFloat(CVPixelBufferGetHeight(imageBuf)) / scaleFactor
                )
            } else if streamDisplayFrame.width > 1, streamDisplayFrame.height > 1 {
                surfaceSize = streamDisplayFrame.size
            }
        }
        contentView?.enqueue(sampleBuffer, isDisplayMode: isDisplayMode, cropRect: cropRect, surfaceSize: surfaceSize)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        DispatchQueue.main.async { [weak self] in
            self?.contentView?.setPlaceholder(true)
        }
    }

    // MARK: - Window monitoring & host child-window sync

    private var monitorTick = 0

    private func startMonitor() {
        stopMonitor()
        monitorTick = 0
        if hostWindowID > 0 {
            let screen = panel?.screen ?? NSScreen.main ?? NSScreen.screens.first
            if let link = screen?.displayLink(target: self, selector: #selector(displayLinkDidFire(_:))) {
                link.add(to: .main, forMode: .common)
                displayLink = link
                return
            }
        }
        let t = Timer(timeInterval: 1.0, repeats: true) { [weak self] _ in
            guard let self, self.isActive else { return }
            self.checkTargetWindow()
        }
        RunLoop.main.add(t, forMode: .common)
        idleTimer = t
    }

    @objc private func displayLinkDidFire(_ sender: CADisplayLink) {
        guard isActive else { return }
        monitorTick += 1
        if hostWindowID > 0 {
            syncWithHostWindow(forceOrder: false)
        }
        if monitorTick % 60 == 0 {
            checkTargetWindow()
        }
    }

    private func stopMonitor() {
        displayLink?.invalidate()
        displayLink = nil
        idleTimer?.invalidate()
        idleTimer = nil
    }

    private func checkTargetWindow() {
        let targetOnScreen = Self.isOnScreen(windowID: targetWindowID)
        if !isRestartingStream && targetOnScreen != streamUsesDisplayFilter {
            restartStream()
        }
        if hostWindowID == 0 && !targetOnScreen {
            if !userClosed, let p = panel, !p.isVisible {
                p.orderFront(nil)
            }
        }
        if let info = Self.windowInfo(windowID: targetWindowID), let b = info["bounds"] as? CGRect {
            if abs(b.width - lastWindowBounds.width) > 40 || abs(b.height - lastWindowBounds.height) > 40 {
                lastWindowBounds = b
                sourceSize = b.size
                if b.size.width > 0 && b.size.height > 0 {
                    panel?.contentAspectRatio = b.size
                }
                let newSize = Self.displaySize(for: b.size, maxDisplaySize: maxDisplaySize)
                if abs(newSize.width - displaySize.width) > 1 || abs(newSize.height - displaySize.height) > 1 {
                    displaySize = newSize
                    applyDisplaySize(animated: true)
                    if hostWindowID > 0 {
                        syncWithHostWindow(forceOrder: false)
                    }
                }
                if !streamUsesDisplayFilter {
                    restartStream()
                }
            } else {
                lastWindowBounds = b
            }
        }
    }

    private func readHostAXBounds() -> CGRect? {
        guard let win = hostAXWindow else { return nil }
        var posRef: AnyObject?
        var sizeRef: AnyObject?
        guard AXUIElementCopyAttributeValue(win, kAXPositionAttribute as CFString, &posRef) == .success,
              AXUIElementCopyAttributeValue(win, kAXSizeAttribute as CFString, &sizeRef) == .success,
              let posVal = posRef, let sizeVal = sizeRef else {
            return nil
        }
        var pt = CGPoint.zero
        var sz = CGSize.zero
        guard AXValueGetValue(posVal as! AXValue, .cgPoint, &pt),
              AXValueGetValue(sizeVal as! AXValue, .cgSize, &sz),
              sz.width >= 2, sz.height >= 2 else {
            return nil
        }
        return CGRect(origin: pt, size: sz)
    }

    private func updateHostWindowLevel() {
        guard hostWindowID > 0, let panel else { return }
        if !panel.isFloatingPanel { panel.isFloatingPanel = true }
        if panel.level != .floating { panel.level = .floating }
    }

    private func updateOcclusionMask() {
        guard hostWindowID > 0, let panel else { return }
        let frontPID = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
        if frontPID == hostPID {
            contentView?.setOcclusionMask(visibleRects: nil)
            if panel.ignoresMouseEvents { panel.ignoresMouseEvents = false }
            if !panel.hasShadow { panel.hasShadow = true }
            return
        }
        // Throttle occlusion checks to ~30Hz when another app is active.
        if monitorTick % 4 != 0 { return }

        let primaryHeight = NSScreen.screens.first?.frame.height ?? 1080.0
        let f = panel.frame
        let pipCG = CGRect(x: f.origin.x, y: primaryHeight - f.maxY, width: f.width, height: f.height)
        let cgList = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
        var occluders: [CGRect] = []
        for w in cgList {
            guard let num = w[kCGWindowNumber as String] as? Int else { continue }
            if num == hostWindowID { break }
            if num == panel.windowNumber { continue }
            guard let layer = w[kCGWindowLayer as String] as? Int, layer == 0 else { continue }
            guard let b = w[kCGWindowBounds as String] as? [String: Any] else { continue }
            let winCG = CGRect(
                x: (b["X"] as? NSNumber)?.doubleValue ?? 0,
                y: (b["Y"] as? NSNumber)?.doubleValue ?? 0,
                width: (b["Width"] as? NSNumber)?.doubleValue ?? 0,
                height: (b["Height"] as? NSNumber)?.doubleValue ?? 0
            )
            let inter = winCG.intersection(pipCG)
            if !inter.isNull && inter.width > 0.5 && inter.height > 0.5 {
                occluders.append(CGRect(
                    x: inter.minX - pipCG.minX,
                    y: inter.minY - pipCG.minY,
                    width: inter.width,
                    height: inter.height
                ))
            }
        }
        if occluders.isEmpty {
            contentView?.setOcclusionMask(visibleRects: nil)
            if panel.ignoresMouseEvents { panel.ignoresMouseEvents = false }
            if !panel.hasShadow { panel.hasShadow = true }
            return
        }
        var visibleRects = [CGRect(origin: .zero, size: f.size)]
        for occ in occluders {
            var next: [CGRect] = []
            for r in visibleRects {
                let cut = r.intersection(occ)
                if cut.isNull || cut.width <= 0.5 || cut.height <= 0.5 {
                    next.append(r)
                    continue
                }
                if cut.minY > r.minY {
                    next.append(CGRect(x: r.minX, y: r.minY, width: r.width, height: cut.minY - r.minY))
                }
                if cut.maxY < r.maxY {
                    next.append(CGRect(x: r.minX, y: cut.maxY, width: r.width, height: r.maxY - cut.maxY))
                }
                if cut.minX > r.minX {
                    next.append(CGRect(x: r.minX, y: cut.minY, width: cut.minX - r.minX, height: cut.height))
                }
                if cut.maxX < r.maxX {
                    next.append(CGRect(x: cut.maxX, y: cut.minY, width: r.maxX - cut.maxX, height: cut.height))
                }
            }
            visibleRects = next
        }
        contentView?.setOcclusionMask(visibleRects: visibleRects)
        if !panel.ignoresMouseEvents { panel.ignoresMouseEvents = true }
        if panel.hasShadow { panel.hasShadow = false }
    }

    func handleHostAXNotification(_ name: String) {
        guard isActive, hostWindowID > 0, let panel else { return }
        if name == kAXWindowMiniaturizedNotification {
            isHostMinimized = true
            if panel.isVisible {
                panel.orderOut(nil)
            }
            return
        }
        if name == kAXWindowDeminiaturizedNotification {
            isHostMinimized = false
            syncWithHostWindow(forceOrder: true)
            return
        }
        syncWithHostWindow(forceOrder: false)
    }

    func syncWithHostWindow(forceOrder: Bool) {
        guard isActive, hostWindowID > 0, let panel else { return }
        let isHidden = NSRunningApplication(processIdentifier: hostPID)?.isHidden ?? false
        if isHostMinimized || isHidden {
            if panel.isVisible { panel.orderOut(nil) }
            return
        }
        guard let hostInfo = Self.windowInfo(windowID: hostWindowID),
              let hostCG = hostInfo["bounds"] as? CGRect else {
            // Host window closed -> close child window cleanly.
            _ = stop()
            return
        }

        let onScreen = (hostInfo["onScreen"] as? Bool) ?? false
        if !onScreen {
            hostOffScreenTicks += 1
            if hostOffScreenTicks > 30, panel.isVisible {
                panel.orderOut(nil)
            }
            return
        }
        hostOffScreenTicks = 0

        if hostCG != lastHostBounds {
            lastHostBounds = hostCG
            let hostCocoa = Self.cgRectToCocoa(hostCG)
            let origin = anchoredOrigin(for: hostCocoa, size: panel.frame.size)
            if panel.frame.origin != origin {
                withProgrammaticFrameUpdate {
                    panel.setFrameOrigin(origin)
                }
            }
        }

        guard !userClosed else { return }
        updateHostWindowLevel()
        if !panel.isVisible || !panel.isOnActiveSpace || forceOrder {
            panel.orderFrontRegardless()
        }
        updateOcclusionMask()
    }

    private func resolveHostAXWindow(for pid: Int32) {
        hostAXWindow = nil
        guard pid > 0, AXIsProcessTrusted() else { return }
        let axApp = AXUIElementCreateApplication(pid)
        var windowsRef: AnyObject?
        guard AXUIElementCopyAttributeValue(axApp, kAXWindowsAttribute as CFString, &windowsRef) == .success,
              let windows = windowsRef as? [AXUIElement] else { return }
        let targetBounds = (Self.windowInfo(windowID: hostWindowID)?["bounds"] as? CGRect) ?? lastHostBounds
        var best: AXUIElement?
        var bestDist = CGFloat.greatestFiniteMagnitude
        for w in windows {
            var posRef: AnyObject?
            var sizeRef: AnyObject?
            guard AXUIElementCopyAttributeValue(w, kAXPositionAttribute as CFString, &posRef) == .success,
                  AXUIElementCopyAttributeValue(w, kAXSizeAttribute as CFString, &sizeRef) == .success,
                  let posVal = posRef, let sizeVal = sizeRef else { continue }
            var pt = CGPoint.zero
            var sz = CGSize.zero
            guard AXValueGetValue(posVal as! AXValue, .cgPoint, &pt),
                  AXValueGetValue(sizeVal as! AXValue, .cgSize, &sz) else { continue }
            let d = abs(pt.x - targetBounds.origin.x) + abs(pt.y - targetBounds.origin.y)
                + abs(sz.width - targetBounds.width) + abs(sz.height - targetBounds.height)
            if d < bestDist {
                bestDist = d
                best = w
            }
        }
        if bestDist < 8 {
            hostAXWindow = best
        }
    }

    private func startHostObservers() {
        stopHostObservers()
        guard hostWindowID > 0 else { return }
        isHostMinimized = false
        resolveHostAXWindow(for: hostPID)

        let nc = NSWorkspace.shared.notificationCenter
        let names: [NSNotification.Name] = [
            NSWorkspace.didActivateApplicationNotification,
            NSWorkspace.didHideApplicationNotification,
            NSWorkspace.didUnhideApplicationNotification,
            NSWorkspace.activeSpaceDidChangeNotification,
        ]
        for name in names {
            let token = nc.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                guard let self else { return }
                let spaceChanged = (note.name == NSWorkspace.activeSpaceDidChangeNotification)
                self.syncWithHostWindow(forceOrder: spaceChanged)
                if spaceChanged {
                    self.checkTargetWindow()
                }
            }
            workspaceObservers.append(token)
        }

        if hostPID > 0 && AXIsProcessTrusted() {
            var observer: AXObserver?
            let err = AXObserverCreate(hostPID, pipAXObserverCallback, &observer)
            if err == .success, let obs = observer {
                let axApp = AXUIElementCreateApplication(hostPID)
                let refcon = Unmanaged.passUnretained(self).toOpaque()
                let axEvents: [String] = [
                    kAXMovedNotification,
                    kAXResizedNotification,
                    kAXWindowMiniaturizedNotification,
                    kAXWindowDeminiaturizedNotification,
                    kAXFocusedWindowChangedNotification,
                    kAXMainWindowChangedNotification,
                    kAXApplicationHiddenNotification,
                    kAXApplicationShownNotification,
                    kAXUIElementDestroyedNotification,
                ]
                for ev in axEvents {
                    AXObserverAddNotification(obs, axApp, ev as CFString, refcon)
                    if let hostWin = hostAXWindow {
                        AXObserverAddNotification(obs, hostWin, ev as CFString, refcon)
                    }
                }
                CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(obs), .commonModes)
                axObserver = obs
            }
        }
    }

    private func stopHostObservers() {
        let nc = NSWorkspace.shared.notificationCenter
        for token in workspaceObservers {
            nc.removeObserver(token)
        }
        workspaceObservers.removeAll()
        if let obs = axObserver {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(obs), .commonModes)
            axObserver = nil
        }
        hostAXWindow = nil
        isHostMinimized = false
    }

    // MARK: - Content view helpers

    func performClose() { closeFromUser() }

    enum ResizeCorner {
        case topLeft, topRight, bottomLeft, bottomRight
    }

    func resizeDisplay(to size: CGSize, anchor: ResizeCorner = .topLeft, commit: Bool) {
        let aspect = sourceSize.width > 0 && sourceSize.height > 0 ? sourceSize.width / sourceSize.height : size.width / max(1, size.height)
        let minW = max(120, 80 * aspect)
        var maxW: CGFloat = 800
        if hostWindowID > 0, lastHostBounds.width > 120, lastHostBounds.height > 80 {
            maxW = min(900, lastHostBounds.width - 16, (lastHostBounds.height - 16) * aspect)
            maxW = max(minW, maxW)
        }
        let w = max(minW, min(maxW, size.width))
        let h = w / max(0.01, aspect)
        let newSize = CGSize(width: w, height: h)

        guard let panel, let view = contentView else { return }
        var frame = panel.frame
        let old = frame.size
        frame.size = newSize
        switch anchor {
        case .topLeft:
            frame.origin.y += old.height - newSize.height
        case .topRight:
            frame.origin.x += old.width - newSize.width
            frame.origin.y += old.height - newSize.height
        case .bottomLeft:
            break
        case .bottomRight:
            frame.origin.x += old.width - newSize.width
        }
        displaySize = newSize
        withProgrammaticFrameUpdate {
            panel.setFrame(frame, display: true)
        }
        view.frame = NSRect(origin: .zero, size: newSize)
        view.layoutLayers(size: newSize)

        if commit {
            if hostWindowID > 0 {
                commitUserFrameChange()
            } else {
                UserDefaults.standard.set(NSStringFromRect(panel.frame), forKey: "PiPPanelFrame")
            }
        }
    }

    func commitUserFrameChange() {
        guard hostWindowID > 0, let panel,
              let info = Self.windowInfo(windowID: hostWindowID),
              let hostCG = info["bounds"] as? CGRect else { return }
        lastHostBounds = hostCG
        updateHostRelativeOffset()
        let hostCocoa = Self.cgRectToCocoa(hostCG)
        let clamped = anchoredOrigin(for: hostCocoa, size: panel.frame.size)
        if panel.frame.origin != clamped {
            withProgrammaticFrameUpdate {
                panel.setFrameOrigin(clamped)
            }
            updateHostRelativeOffset()
        }
    }

    // MARK: - NSWindowDelegate (sync native resize/move with displaySize & hostRelativeOffset)

    func windowWillResize(_ sender: NSWindow, to frameSize: NSSize) -> NSSize {
        let aspect = sourceSize.width > 0 && sourceSize.height > 0 ? sourceSize.width / sourceSize.height : frameSize.width / max(1, frameSize.height)
        let minW = max(120, 80 * aspect)
        var maxW: CGFloat = 800
        if hostWindowID > 0, lastHostBounds.width > 120, lastHostBounds.height > 80 {
            maxW = min(900, lastHostBounds.width - 16, (lastHostBounds.height - 16) * aspect)
            maxW = max(minW, maxW)
        }
        let w = max(minW, min(maxW, frameSize.width))
        return NSSize(width: w, height: w / max(0.01, aspect))
    }

    func windowDidResize(_ notification: Notification) {
        guard let panel else { return }
        let sz = panel.frame.size
        displaySize = sz
        contentView?.frame = NSRect(origin: .zero, size: sz)
        contentView?.layoutLayers(size: sz)
        if !isProgrammaticFrameUpdate && hostWindowID > 0 {
            updateHostRelativeOffset()
        }
    }

    func windowDidMove(_ notification: Notification) {
        if !isProgrammaticFrameUpdate && hostWindowID > 0 {
            updateHostRelativeOffset()
        }
    }

    func windowDidEndLiveResize(_ notification: Notification) {
        if hostWindowID > 0 {
            commitUserFrameChange()
        }
    }

    func toggleZoom() {
        let targetEdge: CGFloat = displaySize.width > 460 ? 400 : 680
        let aspect = sourceSize.width > 0 && sourceSize.height > 0 ? sourceSize.width / sourceSize.height : 1.5
        let w = aspect >= 1 ? targetEdge : targetEdge * aspect
        resizeDisplay(to: CGSize(width: w, height: w / max(0.01, aspect)), anchor: .bottomRight, commit: true)
    }
}

private func pipAXObserverCallback(
    _ observer: AXObserver,
    _ element: AXUIElement,
    _ notification: CFString,
    _ refcon: UnsafeMutableRawPointer?
) {
    guard let refcon else { return }
    let controller = Unmanaged<PiPPanelController>.fromOpaque(refcon).takeUnretainedValue()
    let name = notification as String
    if Thread.isMainThread {
        controller.handleHostAXNotification(name)
    } else {
        DispatchQueue.main.async {
            controller.handleHostAXNotification(name)
        }
    }
}

// MARK: - Panel

final class PiPPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// Run UI work on the main thread without deadlocking when already there.
func runOnMainSync<T>(_ body: () throws -> T) rethrows -> T {
    if Thread.isMainThread { return try body() }
    return try DispatchQueue.main.sync(execute: body)
}

// MARK: - Content view

final class PiPContentView: NSView {
    weak var controller: PiPPanelController?

    private let clipLayer = CALayer()
    private let shadowLayer = CALayer()
    private let videoLayer = AVSampleBufferDisplayLayer()
    private let placeholderLayer = CATextLayer()
    private let closeButton = NSButton()
    private var trackingAreaRef: NSTrackingArea?
    private var dragStartMouse: NSPoint?
    private var dragStartOrigin: NSPoint?
    private var resizeStartMouse: NSPoint?
    private var resizeStartSize: CGSize?
    private var resizeOppositeCornerScreen: NSPoint?
    private var resizeAnchor: PiPPanelController.ResizeCorner = .topLeft
    private var hovering = false
    private(set) var frameCount = 0
    private var lastLayerStatus = ""
    private var lastCropRect: CGRect?
    private var lastSurfaceSize: CGSize?

    private let closeSize: CGFloat = 22
    private let resizeZone: CGFloat = 22
    private let cornerRadius: CGFloat = 8

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.masksToBounds = false

        shadowLayer.shadowColor = NSColor.black.cgColor
        shadowLayer.shadowOpacity = 0.0
        shadowLayer.shadowRadius = 26
        shadowLayer.shadowOffset = CGSize(width: 0, height: -8)
        shadowLayer.backgroundColor = NSColor.black.withAlphaComponent(0.001).cgColor
        shadowLayer.cornerRadius = cornerRadius
        layer?.addSublayer(shadowLayer)

        clipLayer.cornerRadius = cornerRadius
        clipLayer.cornerCurve = .continuous
        clipLayer.masksToBounds = true
        clipLayer.backgroundColor = NSColor.black.cgColor
        clipLayer.borderWidth = 0.5
        clipLayer.borderColor = NSColor.white.withAlphaComponent(0.14).cgColor
        layer?.addSublayer(clipLayer)

        videoLayer.videoGravity = .resizeAspect
        videoLayer.backgroundColor = NSColor.black.cgColor
        clipLayer.addSublayer(videoLayer)

        placeholderLayer.string = "Waiting for window…"
        placeholderLayer.fontSize = 11
        placeholderLayer.alignmentMode = .center
        placeholderLayer.foregroundColor = NSColor.white.withAlphaComponent(0.55).cgColor
        placeholderLayer.isHidden = true
        clipLayer.addSublayer(placeholderLayer)

        closeButton.isBordered = false
        closeButton.bezelStyle = .regularSquare
        closeButton.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: "Close preview")
        closeButton.imagePosition = .imageOnly
        closeButton.contentTintColor = .white
        closeButton.wantsLayer = true
        closeButton.layer?.backgroundColor = NSColor.black.withAlphaComponent(0.45).cgColor
        closeButton.layer?.cornerRadius = closeSize / 2
        closeButton.layer?.masksToBounds = true
        closeButton.alphaValue = 0
        closeButton.target = self
        closeButton.action = #selector(closeTapped)
        addSubview(closeButton)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    private func applyVideoFrame(viewSize: CGSize) {
        if let crop = lastCropRect, let surf = lastSurfaceSize, crop.width > 1, crop.height > 1 {
            videoLayer.videoGravity = .resize
            let sx = viewSize.width / crop.width
            let sy = viewSize.height / crop.height
            videoLayer.frame = CGRect(
                x: -crop.origin.x * sx,
                y: -crop.origin.y * sy,
                width: surf.width * sx,
                height: surf.height * sy
            )
        } else {
            videoLayer.videoGravity = .resizeAspect
            videoLayer.frame = CGRect(origin: .zero, size: viewSize)
        }
    }

    func layoutLayers(size: CGSize) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        shadowLayer.frame = CGRect(origin: .zero, size: size)
        shadowLayer.shadowPath = CGPath(roundedRect: CGRect(origin: .zero, size: size), cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)
        clipLayer.frame = CGRect(origin: .zero, size: size)
        applyVideoFrame(viewSize: size)
        placeholderLayer.frame = CGRect(x: 0, y: size.height / 2 - 8, width: size.width, height: 16)
        closeButton.frame = NSRect(x: size.width - closeSize - 8, y: 8, width: closeSize, height: closeSize)
        CATransaction.commit()
    }

    override func layout() {
        super.layout()
        layoutLayers(size: bounds.size)
    }

    func setInitialCrop(cropRect: CGRect?, surfaceSize: CGSize?) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        lastCropRect = cropRect
        lastSurfaceSize = surfaceSize
        applyVideoFrame(viewSize: bounds.size)
        CATransaction.commit()
    }

    func setOcclusionMask(visibleRects: [CGRect]?) {
        guard let rootLayer = layer else { return }
        guard let visibleRects else {
            if rootLayer.mask != nil { rootLayer.mask = nil }
            return
        }
        let path = CGMutablePath()
        for r in visibleRects {
            path.addRect(r)
        }
        let maskLayer = (rootLayer.mask as? CAShapeLayer) ?? CAShapeLayer()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        maskLayer.frame = bounds
        maskLayer.path = path
        rootLayer.mask = maskLayer
        CATransaction.commit()
    }

    func enqueue(_ sampleBuffer: CMSampleBuffer, isDisplayMode: Bool, cropRect: CGRect?, surfaceSize: CGSize?) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            if isDisplayMode {
                if let cropRect { self.lastCropRect = cropRect }
                if let surfaceSize { self.lastSurfaceSize = surfaceSize }
            } else {
                self.lastCropRect = nil
                self.lastSurfaceSize = nil
            }
            self.applyVideoFrame(viewSize: self.bounds.size)
            let layer = self.videoLayer
            if layer.status == .failed { layer.flush() }
            layer.enqueue(sampleBuffer)
            CATransaction.commit()
            self.frameCount += 1
            self.lastLayerStatus = "status=\(layer.status.rawValue) ready=\(layer.isReadyForMoreMediaData) err=\(layer.error?.localizedDescription ?? "-")"
        }
    }

    func captureStats() -> [String: Any] {
        ["frames": frameCount, "layer": lastLayerStatus]
    }

    func setPlaceholder(_ visible: Bool) {
        DispatchQueue.main.async { [weak self] in
            self?.placeholderLayer.isHidden = !visible
        }
    }

    // MARK: Hover

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let trackingAreaRef { removeTrackingArea(trackingAreaRef) }
        let area = NSTrackingArea(rect: bounds, options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(area)
        trackingAreaRef = area
    }

    override func mouseEntered(with event: NSEvent) { hovering = true; updateCloseVisibility() }
    override func mouseExited(with event: NSEvent) { hovering = false; updateCloseVisibility() }

    private func updateCloseVisibility() {
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0.15
            closeButton.animator().alphaValue = hovering ? 1 : 0
        }
    }

    @objc private func closeTapped() { controller?.performClose() }

    // MARK: Drag / resize / double click

    private func resizeAnchorForPoint(_ point: NSPoint) -> PiPPanelController.ResizeCorner? {
        // view isFlipped == true: y=0 is top, y=bounds.height is bottom
        let left = point.x <= resizeZone
        let right = point.x >= bounds.width - resizeZone
        let top = point.y <= resizeZone
        let bottom = point.y >= bounds.height - resizeZone
        if top && left { return .bottomRight }
        if bottom && right { return .topLeft }
        if bottom && left { return .topRight }
        if top && right && !closeButton.frame.contains(point) { return .bottomLeft }
        return nil
    }

    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 {
            controller?.toggleZoom()
            return
        }
        let p = convert(event.locationInWindow, from: nil)
        if let anchor = resizeAnchorForPoint(p), let winFrame = window?.frame {
            resizeAnchor = anchor
            resizeStartMouse = NSEvent.mouseLocation
            resizeStartSize = bounds.size
            switch anchor {
            case .topLeft:     resizeOppositeCornerScreen = NSPoint(x: winFrame.minX, y: winFrame.maxY)
            case .topRight:    resizeOppositeCornerScreen = NSPoint(x: winFrame.maxX, y: winFrame.maxY)
            case .bottomLeft:  resizeOppositeCornerScreen = NSPoint(x: winFrame.minX, y: winFrame.minY)
            case .bottomRight: resizeOppositeCornerScreen = NSPoint(x: winFrame.maxX, y: winFrame.minY)
            }
        } else {
            dragStartMouse = NSEvent.mouseLocation
            dragStartOrigin = window?.frame.origin
        }
    }

    override func mouseDragged(with event: NSEvent) {
        if let startSize = resizeStartSize, let opposite = resizeOppositeCornerScreen {
            let now = NSEvent.mouseLocation
            let aspect = startSize.width / max(1, startSize.height)
            let rawW: CGFloat
            let rawH: CGFloat
            switch resizeAnchor {
            case .topLeft:
                rawW = max(1, now.x - opposite.x)
                rawH = max(1, opposite.y - now.y)
            case .bottomRight:
                rawW = max(1, opposite.x - now.x)
                rawH = max(1, now.y - opposite.y)
            case .topRight:
                rawW = max(1, opposite.x - now.x)
                rawH = max(1, opposite.y - now.y)
            case .bottomLeft:
                rawW = max(1, now.x - opposite.x)
                rawH = max(1, now.y - opposite.y)
            }
            let targetW = max(rawW, rawH * aspect)
            let target = CGSize(width: targetW, height: targetW / aspect)
            controller?.resizeDisplay(to: target, anchor: resizeAnchor, commit: false)
            return
        }
        if let start = dragStartMouse, let origin = dragStartOrigin {
            let now = NSEvent.mouseLocation
            window?.setFrameOrigin(NSPoint(x: origin.x + (now.x - start.x), y: origin.y + (now.y - start.y)))
        }
    }

    override func mouseUp(with event: NSEvent) {
        if resizeStartMouse != nil {
            controller?.resizeDisplay(to: bounds.size, anchor: resizeAnchor, commit: true)
        } else if dragStartMouse != nil {
            controller?.commitUserFrameChange()
        }
        dragStartMouse = nil
        dragStartOrigin = nil
        resizeStartMouse = nil
        resizeStartSize = nil
        resizeOppositeCornerScreen = nil
    }

    override func mouseMoved(with event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        if resizeAnchorForPoint(p) != nil {
            NSCursor.crosshair.set()
        } else {
            NSCursor.arrow.set()
        }
    }
}
