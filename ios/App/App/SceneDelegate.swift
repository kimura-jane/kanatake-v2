import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        // Save the NFC activity before the bridge loads. Do not forward its fragment to generic URL listeners.
        let remaining = connectionOptions.userActivities.filter { !KanatakeNfcLinkInbox.shared.accept($0) }
        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = KanatakeBridgeViewController()
        window?.makeKeyAndVisible()
        if remaining.count == connectionOptions.userActivities.count {
            SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        } else {
            if !connectionOptions.urlContexts.isEmpty {
                SceneDelegateProxy.shared.scene(scene, openURLContexts: connectionOptions.urlContexts)
            }
            for activity in remaining {
                SceneDelegateProxy.shared.scene(scene, continue: activity)
            }
        }
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        // Preserve the app's existing foreground badge-clearing behavior.
        UIApplication.shared.applicationIconBadgeNumber = 0
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        if KanatakeNfcLinkInbox.shared.accept(userActivity) { return }
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
