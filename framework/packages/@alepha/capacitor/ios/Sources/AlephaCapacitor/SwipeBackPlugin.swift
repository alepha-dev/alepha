import Capacitor

/// A swipe from the screen's edge goes back, or forward, through the page's history: iOS has
/// no back button, and Capacitor leaves the gesture off. The router hears it as a `popstate`
/// the browser animated itself, so the page is not animated twice.
///
/// On when the web view loads. The page pauses it while a dialog covers it (`NativeSwipeBack`).
/// An app that needs its edges for itself turns it off for good with
/// `capacitor({ config: { plugins: { SwipeBack: { enabled: false } } } })`.
@objc(SwipeBackPlugin)
public class SwipeBackPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SwipeBackPlugin"
    public let jsName = "SwipeBack"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise)
    ]

    override public func load() {
        apply(true)
    }

    @objc func set(_ call: CAPPluginCall) {
        apply(call.getBool("enabled", true))
        call.resolve()
    }

    private func apply(_ enabled: Bool) {
        let allowed = enabled && getConfig().getBoolean("enabled", true)
        DispatchQueue.main.async { [weak self] in
            self?.bridge?.webView?.allowsBackForwardNavigationGestures = allowed
        }
    }
}
