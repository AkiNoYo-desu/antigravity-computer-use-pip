import Cocoa

final class FullScreenAccessibleWindow: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

final class RichPasteProbeView: NSTextView {
    var onPasteSummary: ((String) -> Void)?

    override func paste(_ sender: Any?) {
        let pb = NSPasteboard.general
        let hasHTML = pb.data(forType: .html) != nil
        let hasRTF = pb.data(forType: .rtf) != nil
        let hasPlain = pb.string(forType: .string) != nil
        let htmlTags: String = {
            guard let d = pb.data(forType: .html), let s = String(data: d, encoding: .utf8) else { return "" }
            var found: [String] = []
            for (needle, name) in [
                ("<h1>", "h1"),
                ("<strong>", "strong"),
                ("<em>", "em"),
                ("<code>", "code"),
                ("<pre>", "pre"),
                ("<a ", "a"),
                ("<blockquote>", "blockquote"),
                ("<ul>", "ul"),
                ("<ol>", "ol")
            ] {
                if s.contains(needle) {
                    found.append(name)
                }
            }
            return found.joined(separator: ",")
        }()
        super.paste(sender)
        onPasteSummary?("RichPaste: html=\(hasHTML) rtf=\(hasRTF) plain=\(hasPlain) tags=[\(htmlTags)]")
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    var winAlpha: FullScreenAccessibleWindow!
    var winBeta: FullScreenAccessibleWindow!
    var counter = 0
    var counterLabel: NSTextField!
    var alphaInput: NSTextField!
    var turboCheckbox: NSButton!

    var betaStatusLabel: NSTextField!
    var betaInput: NSTextField!
    var richPasteStatusLabel: NSTextField!
    var richEditor: RichPasteProbeView!

    func setupMenuBar() {
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem(title: "Edit", action: nil, keyEquivalent: "")
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "Edit")
        editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    @objc func onIncrement(_ sender: Any?) {
        counter += 1
        counterLabel.stringValue = "Counter: \(counter)"
    }

    @objc func onTriggerBeta(_ sender: Any?) {
        betaStatusLabel.stringValue = "Beta: Fired"
    }

    // Enable background Edit -> Paste when NSApp is inactive (activate: false) by routing to the active window text responder
    @objc func paste(_ sender: Any?) {
        if let textResponder = winBeta?.firstResponder as? NSText {
            textResponder.paste(sender)
            return
        }
        if let textResponder = winAlpha?.firstResponder as? NSText {
            textResponder.paste(sender)
        }
    }

    private func makeAuxWindow(contentRect: NSRect, title: String) -> FullScreenAccessibleWindow {
        let win = FullScreenAccessibleWindow(
            contentRect: contentRect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        win.title = title
        win.level = .normal
        win.isFloatingPanel = false
        win.hidesOnDeactivate = false
        win.becomesKeyOnlyIfNeeded = false
        win.isReleasedWhenClosed = false
        win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        return win
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMenuBar()
        let rawPrefix = ProcessInfo.processInfo.environment["AG_WINDOW_PREFIX"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let windowPrefix = rawPrefix.isEmpty ? "AGTestWindow" : rawPrefix

        winAlpha = makeAuxWindow(
            contentRect: NSRect(x: 80, y: 120, width: 380, height: 240),
            title: "\(windowPrefix) Alpha"
        )

        let alphaContent = NSView(frame: NSRect(x: 0, y: 0, width: 380, height: 240))
        counterLabel = NSTextField(labelWithString: "Counter: 0")
        counterLabel.frame = NSRect(x: 20, y: 185, width: 200, height: 24)
        alphaContent.addSubview(counterLabel)

        let incBtn = NSButton(title: "Increment Counter", target: self, action: #selector(onIncrement(_:)))
        incBtn.frame = NSRect(x: 20, y: 140, width: 170, height: 32)
        alphaContent.addSubview(incBtn)

        alphaInput = NSTextField(string: "Initial Alpha Text")
        alphaInput.placeholderString = "AlphaInput"
        alphaInput.setAccessibilityTitle("AlphaInput")
        alphaInput.frame = NSRect(x: 20, y: 90, width: 300, height: 28)
        alphaContent.addSubview(alphaInput)

        turboCheckbox = NSButton(checkboxWithTitle: "Enable Turbo", target: nil, action: nil)
        turboCheckbox.frame = NSRect(x: 20, y: 45, width: 160, height: 24)
        alphaContent.addSubview(turboCheckbox)

        winAlpha.contentView = alphaContent
        winAlpha.orderFrontRegardless()

        winBeta = makeAuxWindow(
            contentRect: NSRect(x: 490, y: 120, width: 380, height: 300),
            title: "\(windowPrefix) Beta"
        )

        let betaContent = NSView(frame: NSRect(x: 0, y: 0, width: 380, height: 300))
        betaStatusLabel = NSTextField(labelWithString: "Beta: Ready")
        betaStatusLabel.frame = NSRect(x: 20, y: 255, width: 200, height: 24)
        betaContent.addSubview(betaStatusLabel)

        let betaBtn = NSButton(title: "Trigger Beta", target: self, action: #selector(onTriggerBeta(_:)))
        betaBtn.frame = NSRect(x: 20, y: 210, width: 160, height: 32)
        betaContent.addSubview(betaBtn)

        betaInput = NSTextField(string: "Hello World Beta")
        betaInput.placeholderString = "BetaInput"
        betaInput.setAccessibilityTitle("BetaInput")
        betaInput.frame = NSRect(x: 20, y: 168, width: 300, height: 28)
        betaContent.addSubview(betaInput)

        richPasteStatusLabel = NSTextField(labelWithString: "RichPaste: Idle")
        richPasteStatusLabel.frame = NSRect(x: 20, y: 132, width: 340, height: 22)
        betaContent.addSubview(richPasteStatusLabel)

        let scrollView = NSScrollView(frame: NSRect(x: 20, y: 20, width: 340, height: 104))
        scrollView.hasVerticalScroller = true
        scrollView.borderType = .bezelBorder
        richEditor = RichPasteProbeView(frame: NSRect(x: 0, y: 0, width: 320, height: 100))
        richEditor.isRichText = true
        richEditor.importsGraphics = false
        richEditor.isEditable = true
        richEditor.isSelectable = true
        richEditor.string = "RichMarkdownSeed"
        richEditor.setAccessibilityTitle("RichMarkdownEditor")
        richEditor.setAccessibilityLabel("RichMarkdownEditor")
        richEditor.onPasteSummary = { [weak self] summary in
            self?.richPasteStatusLabel.stringValue = summary
        }
        scrollView.documentView = richEditor
        betaContent.addSubview(scrollView)

        winBeta.contentView = betaContent
        winBeta.orderFrontRegardless()

        // Failsafe self-exit after 30s so fixture can never linger even on test crash
        DispatchQueue.main.asyncAfter(deadline: .now() + 30.0) {
            NSApp.terminate(nil)
        }
    }
}

@main
struct TestCocoaMain {
    static let sharedDelegate = AppDelegate()
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        app.delegate = sharedDelegate
        app.run()
    }
}
