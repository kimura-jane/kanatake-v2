import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = KanatakeBridgeViewController()
        window?.makeKeyAndVisible()
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        // Preserve the app's existing foreground badge-clearing behavior.
        UIApplication.shared.applicationIconBadgeNumber = 0
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

final class KanatakeBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(KanatakeAppIconPlugin())
    }
}

final class KanatakeAppIconPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "KanatakeAppIconPlugin"
    let jsName = "KanatakeAppIcon"
    let pluginMethods = [
        CAPPluginMethod(name: "getIcon", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setIcon", returnType: CAPPluginReturnPromise)
    ]

    @objc func getIcon(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let app = UIApplication.shared
            call.resolve([
                "supported": app.supportsAlternateIcons,
                "name": app.alternateIconName ?? "AppIcon"
            ])
        }
    }

    @objc func setIcon(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), !name.isEmpty else {
            call.reject("Invalid icon name")
            return
        }

        DispatchQueue.main.async {
            let app = UIApplication.shared
            guard app.supportsAlternateIcons else {
                call.reject("Alternate icons unavailable")
                return
            }

            let alternateName = name == "AppIcon" ? nil : name
            if app.alternateIconName == alternateName {
                call.resolve(["name": name])
                return
            }

            app.setAlternateIconName(alternateName) { error in
                if let error {
                    call.reject(error.localizedDescription)
                } else {
                    call.resolve(["name": name])
                }
            }
        }
    }
}
