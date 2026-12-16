// Zotlet.app — a thin native shell around zotlet's own HTTP server (Java) and its two pages (the library and the
// ocrp reader) in WKWebView. No third-party code. Build: scripts/package-mac-arm64.sh
//   swiftc -target arm64-apple-macos13.0 -O -framework Cocoa -framework WebKit
import Cocoa
import WebKit

let app = NSApplication.shared
let defaultPort = 23121
let home = FileManager.default.homeDirectoryForCurrentUser
let zotletDir = home.appendingPathComponent(".zotlet", isDirectory: true)
let logFile = zotletDir.appendingPathComponent("zotlet.log")
let resources = Bundle.main.resourceURL ?? URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let appHome = resources.appendingPathComponent("app", isDirectory: true)

func log(_ text: String) {
    let line = "[\(Date())] \(text)\n"
    if let h = try? FileHandle(forWritingTo: logFile) { h.seekToEndOfFile(); h.write(line.data(using: .utf8)!); h.closeFile() }
    else { try? line.data(using: .utf8)!.write(to: logFile) }
}

/// One HTTP GET with a timeout, used on a background thread while the server starts. Returns the body on a 2xx answer.
func get(_ url: URL, _ timeout: Double) -> String? {
    var request = URLRequest(url: url)
    request.timeoutInterval = timeout
    let sem = DispatchSemaphore(value: 0)
    var out: String?
    URLSession.shared.dataTask(with: request) { data, response, _ in
        if let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) { out = String(data: data ?? Data(), encoding: .utf8) }
        sem.signal()
    }.resume()
    _ = sem.wait(timeout: .now() + timeout + 0.5)
    return out
}

// ---------- the server: one child JVM, or one that is already running ----------
final class Server {
    var child: Process?
    var port = defaultPort
    /// false when zotlet was already running (another copy, or start-java.sh): this app leaves it alive on quit.
    var ownsServer = false
    var url: URL { URL(string: "http://127.0.0.1:\(port)/")! }

    private func ping(_ p: Int) -> Bool { get(URL(string: "http://127.0.0.1:\(p)/api/ping")!, 1.0)?.contains("\"app\":\"zotlet\"") == true }
    /// Something answers on this port (a zotlet, or another program).
    private func busy(_ p: Int) -> Bool { get(URL(string: "http://127.0.0.1:\(p)/api/ping")!, 0.6) != nil }

    /// Starts the server if needed; safe to call once at launch. Blocks until /api/ping answers (up to ~30 s).
    func start() {
        try? FileManager.default.createDirectory(at: zotletDir, withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: logFile.path) { FileManager.default.createFile(atPath: logFile.path, contents: nil) }
        if ping(defaultPort) { port = defaultPort; ownsServer = false; log("server: zotlet is already running on port \(defaultPort), using it"); return }
        if busy(defaultPort) { port = 0 }  // another program holds 23121: Java picks a free port and prints it
        let bundled = resources.appendingPathComponent("jre/bin/java")  // Resources/jre, next to Resources/app
        let jar = appHome.appendingPathComponent("lib/zotlet.jar")
        let useEnv = !FileManager.default.isExecutableFile(atPath: bundled.path)  // a dev build without a runtime
        let p = Process()
        p.executableURL = URL(fileURLWithPath: useEnv ? "/usr/bin/env" : bundled.path)
        p.arguments = (useEnv ? ["java"] : []) + ["-Dzotlet.home=\(appHome.path)", "-jar", jar.path, "web", "--port", "\(port)"]
        var env = ProcessInfo.processInfo.environment
        env["ZOTLET_NO_BROWSER"] = "1"  // never --open: the window is here
        p.environment = env
        p.currentDirectoryURL = appHome
        let out = Pipe()
        p.standardOutput = out
        p.standardError = out
        var pending = ""
        let lock = NSLock()
        out.fileHandleForReading.readabilityHandler = { handle in
            let data = handle.availableData
            guard let text = String(data: data, encoding: .utf8), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            lock.lock(); pending += text; lock.unlock()
            log(text.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "\n", with: "\n    "))
        }
        do { try p.run(); child = p; ownsServer = true } catch { log("server: could not start Java: \(error)"); return }
        let deadline = Date().addingTimeInterval(30)
        while Date() < deadline {
            Thread.sleep(forTimeInterval: 0.2)
            if port == 0, let m = pending.range(of: "zotlet · http://127.0.0.1:") {
                let rest = pending[m.upperBound...]
                if let end = rest.firstIndex(where: { !$0.isNumber }) {
                    let n = Int(rest[..<end]) ?? 0
                    if n > 0 { port = n }
                }
            }
            if ping(port) { log("server: started on port \(port)"); return }
            if p.isRunning == false { log("server: Java exited (\(p.terminationStatus))"); return }
        }
        log("server: no answer within 30 s")
    }

    func stop() {
        guard ownsServer, let c = child, c.isRunning else { return }
        c.terminate()
        c.waitUntilExit()
    }
}

indirect enum MenuItemSpec {
    case separator
    case entry(String, Selector, String, AnyObject?, NSEvent.ModifierFlags = [.command])
}

// ---------- windows ----------
class Window: NSWindow {
    let web: WKWebView
    init(size: NSSize, autosave: String, store: WKWebsiteDataStore) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store  // the default store: both windows share it (and, since macOS 12, one WebContent process)
        web = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: config)
        super.init(contentRect: NSRect(x: 0, y: 0, width: size.width, height: size.height), styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        contentView = web
        isReleasedWhenClosed = false
        setFrameAutosaveName(autosave)
        if !setFrameUsingName(autosave) { center() }
        tabbingMode = .disallowed
    }
    override var canBecomeKey: Bool { true }
}

// ---------- the app: windows, menu, status item, downloads, and the quit handshake ----------
final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    let server = Server()
    let store = WKWebsiteDataStore.default()  // one store for both windows, so BroadcastChannel('zotlet-ocrp') reaches the reader
    var library: Window?
    var reader: Window?
    var statusItem: NSStatusItem?
    var readerObservation: NSKeyValueObservation?
    /// Set while the quit handshake waits for the pages; the timer answers if a page does not.
    var terminating = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        server.start()
        buildMenu()
        buildStatusItem()
        showLibrary()
    }

    // ---------- menu ----------
    func buildMenu() {
        let main = NSMenu()
        main.addItem(submenu("zotlet", items: [
            .entry("About zotlet", #selector(showAbout), "", self),
            .separator,
            .entry("Hide zotlet", #selector(NSApplication.hide(_:)), "h", NSApp),
            .entry("Quit zotlet", #selector(NSApplication.terminate(_:)), "q", NSApp),
        ]))
        main.addItem(submenu("File", items: [
            .entry("Library", #selector(showLibraryMenu), "1", self),
            .entry("Reader", #selector(showReaderMenu), "2", self),
            .separator,
            .entry("Close Window", #selector(closeFront), "w", self),
        ]))
        main.addItem(submenu("Edit", items: [
            .entry("Undo", NSSelectorFromString("undo:"), "z", nil), .entry("Redo", NSSelectorFromString("redo:"), "Z", nil),
            .entry("Cut", NSSelectorFromString("cut:"), "x", nil), .entry("Copy", NSSelectorFromString("copy:"), "c", nil),
            .entry("Paste", NSSelectorFromString("paste:"), "v", nil), .entry("Select All", NSSelectorFromString("selectAll:"), "a", nil),
        ]))
        main.addItem(submenu("View", items: [
            .entry("Reload", #selector(reloadFront), "r", self),
            .separator,
            .entry("Enter Full Screen", #selector(toggleFullScreen(_:)), "f", self, [.command, .control]),
        ]))
        app.mainMenu = main
    }
    private func submenu(_ title: String, items: [MenuItemSpec]) -> NSMenuItem {
        let item = NSMenuItem()
        item.submenu = NSMenu(title: title)
        for spec in items {
            switch spec {
            case .separator: item.submenu?.addItem(.separator())
            case let .entry(title, action, key, target, mods): item.submenu?.addItem(entry(title, action, key, target, mods))
            }
        }
        return item
    }
    private func entry(_ title: String, _ action: Selector, _ key: String, _ target: AnyObject?, _ mods: NSEvent.ModifierFlags = [.command]) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = target
        item.keyEquivalentModifierMask = key.isEmpty ? [] : mods
        return item
    }

    var frontWindow: NSWindow? { NSApp.keyWindow ?? library ?? reader }
    var frontWeb: WKWebView? { frontWindow?.contentView as? WKWebView }

    @objc func showAbout() { (library?.web).map { $0.evaluateJavaScript("document.getElementById('btn-about')?.click()", completionHandler: nil) } }
    @objc func closeFront() { frontWindow?.close() }
    @objc func reloadFront() { frontWeb?.reload() }
    @objc func toggleFullScreen(_ sender: Any?) { frontWindow?.toggleFullScreen(sender) }
    @objc func showLibraryMenu() { showLibrary() }
    @objc func showReaderMenu() { showReader(nil) }

    func buildStatusItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = item.button {
            let image = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { rect in
                let text = "[z]" as NSString
                let attrs: [NSAttributedString.Key: Any] = [.font: NSFont.systemFont(ofSize: 11, weight: .semibold)]
                let size = text.size(withAttributes: attrs)
                text.draw(at: NSPoint(x: (rect.width - size.width) / 2, y: (rect.height - size.height) / 2), withAttributes: attrs)
                return true
            }
            image.isTemplate = true
            button.image = image
            button.toolTip = "zotlet"
        }
        let menu = NSMenu()
        for (title, action, target) in [("Open Library", #selector(showLibraryMenu), self), ("Open Reader", #selector(showReaderMenu), self), ("Show ~/.zotlet", #selector(showFolder), self), ("View Log", #selector(showLog), self), ("Quit zotlet", #selector(NSApplication.terminate(_:)), NSApp)] {
            let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
            item.target = target
        }
        item.menu = menu
        statusItem = item
    }
    @objc func showFolder() { NSWorkspace.shared.open(zotletDir) }
    @objc func showLog() { NSWorkspace.shared.open(logFile) }

    // ---------- windows ----------
    func makeWindow(title: String, size: NSSize, autosave: String) -> Window {
        let window = Window(size: size, autosave: autosave, store: store)
        window.title = title
        window.web.uiDelegate = self
        window.web.navigationDelegate = self
        window.web.customUserAgent = "Zotlet.app (KHTML, like Gecko)"
        return window
    }

    func showLibrary() {
        let window = library ?? makeWindow(title: "zotlet", size: NSSize(width: 1120, height: 740), autosave: "ZotletLibrary")
        library = window
        if window.web.url == nil || window.web.isLoading == false && window.web.url?.host != server.url.host { window.web.load(URLRequest(url: server.url)) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func showReader(_ url: URL?) {
        let window = reader ?? makeWindow(title: "Reader", size: NSSize(width: 1280, height: 860), autosave: "ZotletReader")
        if reader == nil {
            reader = window
            readerObservation = window.web.observe(\.title, options: [.new]) { [weak self] web, _ in
                self?.reader?.title = (web.title ?? "").isEmpty ? "Reader" : web.title!
            }
        }
        if let url { window.web.load(URLRequest(url: url)) }
        else if window.web.url == nil { window.web.load(URLRequest(url: server.url.appendingPathComponent("ocrp/"))) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }  // Word / WPS citations keep working
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { if !flag { showLibrary() }; return false }

    // ---------- quit: the reader saves what it can before the server stops ----------
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if terminating { return .terminateNow }
        terminating = true
        let views = [library?.web, reader?.web].compactMap { $0 }.filter { $0.url != nil }
        let group = DispatchGroup()
        for web in views {
            group.enter()
            // __zotletFlush is defined only on the reader page; on the library page the expression is undefined and returns at once.
            web.evaluateJavaScript("(async () => { if (window.__zotletFlush) await window.__zotletFlush(); return 1 })()", completionHandler: { _, _ in group.leave() })
        }
        let reply = { [self] in server.stop(); sender.reply(toApplicationShouldTerminate: true) }
        group.notify(queue: .main, execute: reply)
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [self] in server.stop(); sender.reply(toApplicationShouldTerminate: true) }  // a frozen page must not block ⌘Q
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) { server.stop() }

    // ---------- WKUIDelegate ----------
    // window.open from the library: /ocrp goes to the one Reader window (its own tabs reuse it), anything else to the browser.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url else { return nil }
        if url.host == server.url.host && (url.path == "/ocrp" || url.path == "/ocrp/") { showReader(url); return nil }
        if url.scheme == "http" || url.scheme == "https" { NSWorkspace.shared.open(url) }
        return nil
    }
    func webView(_ webView: WKWebView, runOpenPanelWith frame: WKFrameInfo, allowMultipleSelection: Bool, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = allowMultipleSelection
        panel.begin { completionHandler($0 == .OK ? panel.urls : nil) }
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert(); alert.messageText = message; alert.addButton(withTitle: "OK")
        alert.beginSheetModal(for: webView.window ?? library ?? NSWindow()) { _ in completionHandler() }
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert(); alert.messageText = message; alert.addButton(withTitle: "OK"); alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: webView.window ?? library ?? NSWindow()) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    // ---------- downloads: the export zip, Markdown notes ----------
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.begin { completionHandler($0 == .OK ? panel.url : nil) }
    }
}

let delegate = AppDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
