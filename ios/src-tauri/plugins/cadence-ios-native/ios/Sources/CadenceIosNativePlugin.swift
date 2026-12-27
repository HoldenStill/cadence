import Foundation
import Tauri
import UIKit
import UserNotifications
import WebKit

private struct NativeTabItemArgs: Decodable {
    let id: String
    let title: String
    let sfSymbol: String
    let selectedSfSymbol: String
}

private struct ConfigureTabBarArgs: Decodable {
    let tabs: [NativeTabItemArgs]
    let selectedId: String
    let accentHex: String
    let theme: String
    let visible: Bool
}

private struct SetTabSelectedArgs: Decodable {
    let id: String
}

private struct SetTabVisibleArgs: Decodable {
    let visible: Bool
}

private struct SetTabBadgeArgs: Decodable {
    let id: String
    let badge: String?
}

private struct SetAppearanceArgs: Decodable {
    let theme: String
    let accentHex: String
    let backgroundHex: String
}

private struct HapticArgs: Decodable {
    let kind: String
}

private struct ScheduledNotificationArgs: Decodable {
    let id: String
    let title: String
    let body: String
    let fireAtUnixMs: Int64
    let sound: Bool
}

private struct SyncNotificationsArgs: Decodable {
    let items: [ScheduledNotificationArgs]
}

private struct SetAppBadgeArgs: Decodable {
    let count: Int
}

private final class TabBarDelegateProxy: NSObject, UITabBarDelegate {
    var onSelect: ((Int) -> Void)?

    func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
        onSelect?(item.tag)
    }
}

private final class ForegroundNotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound, .badge])
    }
}

private func colorFromHex(_ hex: String) -> UIColor? {
    let cleaned = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
    guard cleaned.count == 6, let value = UInt64(cleaned, radix: 16) else {
        return nil
    }
    let r = CGFloat((value >> 16) & 0xff) / 255.0
    let g = CGFloat((value >> 8) & 0xff) / 255.0
    let b = CGFloat(value & 0xff) / 255.0
    return UIColor(red: r, green: g, blue: b, alpha: 1.0)
}

private func jsStringLiteral(_ value: String) -> String {
    guard let data = try? JSONEncoder().encode(value),
          let str = String(data: data, encoding: .utf8)
    else {
        return "\"\""
    }
    return str
}

final class CadenceIosNativePlugin: Plugin {
    private weak var webviewRef: WKWebView?
    private var tabBar: UITabBar?
    private var tabIds: [String] = []
    private let tabDelegate = TabBarDelegateProxy()
    private let notificationDelegate = ForegroundNotificationDelegate()
    private var currentTheme: String = "dark"
    private var currentAccentHex: String = "#5b8def"
    private var heightObserver: NSObjectProtocol?

    @objc public override func load(webview: WKWebView) {
        super.load(webview: webview)
        webviewRef = webview

        UNUserNotificationCenter.current().delegate = notificationDelegate

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            // Disable automatic safe-area insets so web content renders truly edge-to-edge
            webview.scrollView.contentInsetAdjustmentBehavior = .never
            webview.scrollView.bounces = false
            webview.isOpaque = false
            let defaultBg = colorFromHex("#0a0c10") ?? .systemBackground
            webview.backgroundColor = defaultBg
            webview.scrollView.backgroundColor = defaultBg
            if let window = self.resolveKeyWindow(from: webview) {
                window.backgroundColor = defaultBg
            }
            self.heightObserver = NotificationCenter.default.addObserver(
                forName: UIDevice.orientationDidChangeNotification,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                self?.publishTabBarHeight()
            }
        }
    }

    deinit {
        if let observer = heightObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    private func resolveKeyWindow(from webview: WKWebView?) -> UIWindow? {
        if let win = webview?.window {
            return win
        }
        return UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first(where: \.isKeyWindow)
    }

    private func hostContainerView(for webview: WKWebView) -> UIView? {
        return webview.superview ?? resolveKeyWindow(from: webview)?.rootViewController?.view
    }

    private func ensureTabBar(in webview: WKWebView) -> UITabBar? {
        if let existing = tabBar {
            return existing
        }
        guard let host = hostContainerView(for: webview) else {
            return nil
        }

        let bar = UITabBar(frame: .zero)
        bar.translatesAutoresizingMaskIntoConstraints = false
        bar.delegate = tabDelegate
        bar.isHidden = true
        host.addSubview(bar)

        NSLayoutConstraint.activate([
            bar.leadingAnchor.constraint(equalTo: host.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: host.trailingAnchor),
            bar.bottomAnchor.constraint(equalTo: host.bottomAnchor),
        ])

        tabDelegate.onSelect = { [weak self] index in
            guard let self = self, index >= 0, index < self.tabIds.count else { return }
            let selectedId = self.tabIds[index]
            let generator = UISelectionFeedbackGenerator()
            generator.selectionChanged()
            self.dispatchWebEvent(name: "cadence-ios-tab", detailJson: "{\"id\":\(jsStringLiteral(selectedId))}")
        }

        tabBar = bar
        applyTabBarAppearance(theme: currentTheme, accentHex: currentAccentHex)
        return bar
    }

    private func applyTabBarAppearance(theme: String, accentHex: String) {
        currentTheme = theme
        currentAccentHex = accentHex
        let isLight = theme == "light"
        let style: UIUserInterfaceStyle = isLight ? .light : .dark
        let accent = colorFromHex(accentHex) ?? .systemBlue

        if let window = resolveKeyWindow(from: webviewRef) {
            window.overrideUserInterfaceStyle = style
        }

        guard let bar = tabBar else { return }
        bar.overrideUserInterfaceStyle = style
        bar.tintColor = accent

        // On iOS 26+, preserve native Liquid Glass UITabBar styling automatically.
        // On iOS 15–18, apply crisp native frosted blur material.
        if #unavailable(iOS 26.0) {
            let appearance = UITabBarAppearance()
            appearance.configureWithDefaultBackground()
            appearance.stackedLayoutAppearance.selected.iconColor = accent
            appearance.stackedLayoutAppearance.selected.titleTextAttributes = [.foregroundColor: accent]
            bar.standardAppearance = appearance
            bar.scrollEdgeAppearance = appearance
        }
    }

    private func publishTabBarHeight() {
        guard let bar = tabBar, let webview = webviewRef else { return }
        bar.superview?.layoutIfNeeded()
        let visibleHeight: CGFloat = bar.isHidden ? 0 : bar.bounds.height
        let px = Int(ceil(visibleHeight))
        let js = "document.documentElement.style.setProperty('--ios-native-tabbar-height','\(px)px');window.dispatchEvent(new CustomEvent('cadence-ios-tabbar-metrics',{detail:{height:\(px)}}));"
        webview.evaluateJavaScript(js, completionHandler: nil)
    }

    private func dispatchWebEvent(name: String, detailJson: String) {
        guard let webview = webviewRef else { return }
        let js = "window.dispatchEvent(new CustomEvent(\(jsStringLiteral(name)),{detail:\(detailJson)}));"
        webview.evaluateJavaScript(js, completionHandler: nil)
    }

    @objc public func configureTabBar(_ invoke: Invoke) {
        do {
            let args = try invoke.parseArgs(ConfigureTabBarArgs.self)
            DispatchQueue.main.async { [weak self] in
                guard let self = self, let webview = self.webviewRef, let bar = self.ensureTabBar(in: webview) else {
                    invoke.resolve(["height": 0])
                    return
                }

                self.tabIds = args.tabs.map(\.id)
                let items: [UITabBarItem] = args.tabs.enumerated().map { idx, tab in
                    let img = UIImage(systemName: tab.sfSymbol)
                    let selImg = UIImage(systemName: tab.selectedSfSymbol) ?? img
                    let item = UITabBarItem(title: tab.title, image: img, selectedImage: selImg)
                    item.tag = idx
                    return item
                }
                bar.setItems(items, animated: false)
                if let selectedIndex = self.tabIds.firstIndex(of: args.selectedId), selectedIndex < items.count {
                    bar.selectedItem = items[selectedIndex]
                }
                self.applyTabBarAppearance(theme: args.theme, accentHex: args.accentHex)
                bar.isHidden = !args.visible
                bar.superview?.layoutIfNeeded()
                let height = bar.isHidden ? 0 : Double(bar.bounds.height)
                self.publishTabBarHeight()
                invoke.resolve(["height": height])
            }
        } catch {
            invoke.reject("Invalid configureTabBar args: \(error.localizedDescription)")
        }
    }

    @objc public func setTabBarSelected(_ invoke: Invoke) {
        do {
            let args = try invoke.parseArgs(SetTabSelectedArgs.self)
            DispatchQueue.main.async { [weak self] in
                guard let self = self, let bar = self.tabBar, let items = bar.items else {
                    invoke.resolve()
                    return
                }
                if let idx = self.tabIds.firstIndex(of: args.id), idx < items.count {
                    bar.selectedItem = items[idx]
                }
                invoke.resolve()
            }
        } catch {
            invoke.reject("Invalid setTabBarSelected args: \(error.localizedDescription)")
        }
    }

    @objc public func setTabBarVisible(_ invoke: Invoke) {
        do {
            let args = try invoke.parseArgs(SetTabVisibleArgs.self)
            DispatchQueue.main.async { [weak self] in
                guard let self = self else {
                    invoke.resolve()
                    return
                }
                if let bar = self.tabBar {
                    bar.isHidden = !args.visible
                    self.publishTabBarHeight()
                }
                invoke.resolve()
            }
        } catch {
            invoke.reject("Invalid setTabBarVisible args: \(error.localizedDescription)")
        }
    }

    @objc public func setTabBarBadge(_ invoke: Invoke) {
        do {
            let args = try invoke.parseArgs(SetTabBadgeArgs.self)
            DispatchQueue.main.async { [weak self] in
                guard let self = self, let bar = self.tabBar, let items = bar.items else {
                    invoke.resolve()
                    return
                }
                if let idx = self.tabIds.firstIndex(of: args.id), idx < items.count {
                    let clean = args.badge?.trimmingCharacters(in: .whitespacesAndNewlines)
                    items[idx].badgeValue = (clean?.isEmpty == false) ? clean : nil
                }
                invoke.resolve()
            }
        } catch {
            invoke.reject("Invalid setTabBarBadge args: \(error.localizedDescription)")
        }
    }

    @objc public func setAppearance(_ invoke: Invoke) {
        do {
            let args = try invoke.parseArgs(SetAppearanceArgs.self)
            DispatchQueue.main.async { [weak self] in
                guard let self = self else {
                    invoke.resolve()
                    return
                }
                self.applyTabBarAppearance(theme: args.theme, accentHex: args.accentHex)
                if let bg = colorFromHex(args.backgroundHex) {
                    self.webviewRef?.backgroundColor = bg
                    self.webviewRef?.scrollView.backgroundColor = bg
                    self.resolveKeyWindow(from: self.webviewRef)?.backgroundColor = bg
                }
                invoke.resolve()
            }
        } catch {
            invoke.reject("Invalid setAppearance args: \(error.localizedDescription)")
        }
    }

    @objc public func haptic(_ invoke: Invoke) {
        do {
            let args = try invoke.parseArgs(HapticArgs.self)
            DispatchQueue.main.async {
                switch args.kind {
                case "light":
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                case "medium":
                    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                case "heavy":
                    UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
                case "soft":
                    UIImpactFeedbackGenerator(style: .soft).impactOccurred()
                case "rigid":
                    UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
                case "success":
                    UINotificationFeedbackGenerator().notificationOccurred(.success)
                case "warning":
                    UINotificationFeedbackGenerator().notificationOccurred(.warning)
                case "error":
                    UINotificationFeedbackGenerator().notificationOccurred(.error)
                default:
                    UISelectionFeedbackGenerator().selectionChanged()
                }
                invoke.resolve()
            }
        } catch {
            invoke.reject("Invalid haptic args: \(error.localizedDescription)")
        }
    }

    @objc public func requestNotificationPermission(_ invoke: Invoke) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            invoke.resolve(["granted": granted])
        }
    }

    @objc public func syncNotifications(_ invoke: Invoke) {
        do {
            let args = try invoke.parseArgs(SyncNotificationsArgs.self)
            let center = UNUserNotificationCenter.current()
            let prefix = "cadence-"

            center.getPendingNotificationRequests { requests in
                let oldIds = requests.map(\.identifier).filter { $0.hasPrefix(prefix) }
                if !oldIds.isEmpty {
                    center.removePendingNotificationRequests(withIdentifiers: oldIds)
                }

                // Respect iOS's 64-pending-local-notification cap (reserve 4 spare slots).
                let nowSec = Date().timeIntervalSince1970
                let capped = Array(args.items.prefix(60))
                for item in capped {
                    let delta = (Double(item.fireAtUnixMs) / 1000.0) - nowSec
                    if delta < 1.0 {
                        continue
                    }
                    let content = UNMutableNotificationContent()
                    content.title = item.title
                    content.body = item.body
                    content.sound = item.sound ? .default : nil

                    let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delta, repeats: false)
                    let request = UNNotificationRequest(
                        identifier: "\(prefix)\(item.id)",
                        content: content,
                        trigger: trigger
                    )
                    center.add(request, withCompletionHandler: nil)
                }
                invoke.resolve()
            }
        } catch {
            invoke.reject("Invalid syncNotifications args: \(error.localizedDescription)")
        }
    }

    @objc public func setAppBadge(_ invoke: Invoke) {
        do {
            let args = try invoke.parseArgs(SetAppBadgeArgs.self)
            let count = max(0, args.count)
            if #available(iOS 16.0, *) {
                UNUserNotificationCenter.current().setBadgeCount(count) { _ in
                    invoke.resolve()
                }
            } else {
                DispatchQueue.main.async {
                    UIApplication.shared.applicationIconBadgeNumber = count
                    invoke.resolve()
                }
            }
        } catch {
            invoke.reject("Invalid setAppBadge args: \(error.localizedDescription)")
        }
    }
}

@_cdecl("init_plugin_cadence_ios_native")
public func initPlugin() -> Plugin {
    return CadenceIosNativePlugin()
}
