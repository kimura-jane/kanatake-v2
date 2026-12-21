import Capacitor
import UIKit
import CoreNFC
import Foundation

final class KanatakeBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(KanatakeNfcPlugin())
        bridge?.registerPluginInstance(KanatakeAppIconPlugin())
    }
}

@objc(KanatakeNfcPlugin)
final class KanatakeNfcPlugin: CAPPlugin, CAPBridgedPlugin, NFCTagReaderSessionDelegate {
    let identifier = "KanatakeNfcPlugin"
    let jsName = "KanatakeNfc"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelScan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeBackgroundRead", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "ackBackgroundRead", returnType: CAPPluginReturnPromise)
    ]

    private enum Failure: String {
        case unavailable = "NFC01", cancelled = "NFC02", timedOut = "NFC03"
        case multiple = "NFC04", unsupportedTag = "NFC05", connection = "NFC06"
        case ndefRead = "NFC07", record = "NFC08", destination = "NFC09"
        case fragment = "NFC10", serialMismatch = "NFC11", interrupted = "NFC12"
        case alreadyActive = "NFC14"

        var sheetMessage: String {
            switch self {
            case .multiple: return "タグを1枚だけ近づけてください"
            case .connection, .ndefRead: return "タグを近づけたまま、もう一度お試しください"
            default: return "お店のタグをもう一度読み取ってください"
            }
        }
    }

    private enum Outcome {
        case tag(url: String, uid: String)
        case failed(Failure)
    }

    // The session, pending call and outcome are owned by the main queue.
    private var reader: NFCTagReaderSession?
    private var pending: CAPPluginCall?
    private var outcome: Outcome?
    private var readingTag = false

    override func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(backgroundReadAvailable(_:)),
            name: KanatakeNfcLinkInbox.didReceive, object: nil)
    }

    deinit { NotificationCenter.default.removeObserver(self) }

    @objc private func backgroundReadAvailable(_ notification: Notification) {
        notifyListeners("backgroundReadReady", data: [:])
    }

    @objc func takeBackgroundRead(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(["events": KanatakeNfcLinkInbox.shared.peek()])
        }
    }

    @objc func ackBackgroundRead(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let id = call.getString("id") { KanatakeNfcLinkInbox.shared.acknowledge(id) }
            call.resolve()
        }
    }

    @objc func capabilities(_ call: CAPPluginCall) {
        call.resolve(["available": NFCTagReaderSession.readingAvailable, "background": true])
    }

    @objc func scan(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { call.reject("NFC scan did not complete", Failure.unavailable.rawValue); return }
            guard self.reader == nil else { call.reject("NFC scan did not complete", Failure.alreadyActive.rawValue); return }
            guard NFCTagReaderSession.readingAvailable,
                  let session = NFCTagReaderSession(pollingOption: .iso14443, delegate: self, queue: .main) else {
                call.reject("NFC scan did not complete", Failure.unavailable.rawValue)
                return
            }
            self.reader = session
            self.pending = call
            self.outcome = nil
            self.readingTag = false
            session.alertMessage = "お店のNFCタグにiPhoneの上部を近づけてください"
            session.begin()
        }
    }

    @objc func cancelScan(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            if let self, let session = self.reader, self.outcome == nil {
                self.outcome = .failed(.cancelled)
                session.invalidate()
            }
            call.resolve()
        }
    }

    func tagReaderSessionDidBecomeActive(_ session: NFCTagReaderSession) {}

    func tagReaderSession(_ session: NFCTagReaderSession, didInvalidateWithError error: Error) {
        guard reader === session else { return }
        let call = pending
        let result = outcome ?? .failed(systemFailure(error))
        reader = nil
        pending = nil
        outcome = nil
        readingTag = false
        switch result {
        case .tag(let url, let uid):
            call?.resolve(["url": url, "uid": uid, "source": "ios_reader"])
        case .failed(let reason):
            // Errors never pass raw CoreNFC text, NDEF, UID, link, or key to the view.
            call?.reject("NFC scan did not complete", reason.rawValue)
        }
    }

    private func systemFailure(_ error: Error) -> Failure {
        switch (error as? NFCReaderError)?.code {
        case .some(.readerSessionInvalidationErrorUserCanceled): return .cancelled
        case .some(.readerSessionInvalidationErrorSessionTimeout): return .timedOut
        default: return .interrupted
        }
    }

    private func finish(_ session: NFCTagReaderSession, _ result: Outcome) {
        guard reader === session, outcome == nil else { return }
        outcome = result
        switch result {
        case .tag:
            session.alertMessage = "タグを読み取りました"
            session.invalidate()
        case .failed(let reason):
            session.invalidate(errorMessage: reason.sheetMessage)
        }
    }

    func tagReaderSession(_ session: NFCTagReaderSession, didDetect tags: [NFCTag]) {
        guard reader === session, !readingTag, outcome == nil else { return }
        guard tags.count == 1, let tag = tags.first else {
            finish(session, .failed(.multiple))
            return
        }
        guard case let .miFare(mifare) = tag, mifare.identifier.count == 7 else {
            finish(session, .failed(.unsupportedTag))
            return
        }
        readingTag = true
        let uid = mifare.identifier.map { String(format: "%02x", $0) }.joined()
        session.connect(to: tag) { [weak self] error in
            DispatchQueue.main.async {
                guard let self, self.reader === session, self.outcome == nil else { return }
                guard error == nil else {
                    self.finish(session, .failed(.connection))
                    return
                }
                mifare.readNDEF { [weak self] message, error in
                    DispatchQueue.main.async {
                        guard let self, self.reader === session, self.outcome == nil else { return }
                        guard error == nil, let message else {
                            self.finish(session, .failed(.ndefRead))
                            return
                        }
                        guard message.records.count == 1, let url = message.records.first?.wellKnownTypeURIPayload() else {
                            self.finish(session, .failed(.record))
                            return
                        }
                        self.finish(session, self.validate(url, uid: uid))
                    }
                }
            }
        }
    }

    private func validate(_ url: URL, uid: String) -> Outcome {
        guard var urlParts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              urlParts.scheme?.lowercased() == "https", urlParts.host?.lowercased() == "kimura-jane.github.io",
              urlParts.port == nil, urlParts.user == nil, urlParts.password == nil, urlParts.percentEncodedQuery == nil,
              ["/kanatae-app/nfc/", "/kanatae-app/nfc"].contains(urlParts.percentEncodedPath) else {
            return .failed(.destination)
        }
        guard let fragment = urlParts.percentEncodedFragment,
              fragment.range(of: #"\Ak=[0-9a-f]{64}&m=[0-9a-fA-F]{14}x[0-9a-fA-F]{6}\z"#, options: .regularExpression) != nil else {
            return .failed(.fragment)
        }
        guard fragment.suffix(21).prefix(14).lowercased() == uid else { return .failed(.serialMismatch) }
        // Older native code already allowed the exact slashless path, but its JS disagreed.
        // Normalize solely this known path. Never relax the UID or fragment checks.
        urlParts.percentEncodedPath = "/kanatae-app/nfc/"
        guard let canonical = urlParts.url else { return .failed(.destination) }
        return .tag(url: canonical.absoluteString, uid: uid)
    }
}

final class KanatakeNfcLinkInbox {
    static let shared = KanatakeNfcLinkInbox()
    static let didReceive = Notification.Name("KanatakeNfcReadAvailable")
    private let path = "/kanatae-app/nfc/"
    private let ttl: TimeInterval = 120
    private struct Entry {
        let id: String
        let url: String
        let at: TimeInterval
        let receivedAt: String
    }
    // UIApplication and UIScene delivery, bridge access and expiry all execute on main.
    private var entries: [Entry] = []
    private var recent: [String: TimeInterval] = [:]
    private init() {}

    private func routeParts(_ value: URL) -> URLComponents? {
        guard let parts = URLComponents(url: value, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "https", parts.host?.lowercased() == "kimura-jane.github.io",
              parts.port == nil, parts.user == nil, parts.password == nil, parts.percentEncodedQuery == nil,
              parts.percentEncodedPath == path else { return nil }
        return parts
    }

    @discardableResult
    func accept(_ activity: NSUserActivity) -> Bool {
        guard activity.activityType == NSUserActivityTypeBrowsingWeb,
              let web = activity.webpageURL, let route = routeParts(web) else { return false }

        // The navigation URL alone is not evidence. iOS supplies an empty record for a
        // normal universal link. Never derive a candidate from webpageURL or userInfo.
        let records = activity.ndefMessagePayload.records
        guard records.count == 1, let record = records.first, record.typeNameFormat == .nfcWellKnown,
              record.type == Data([0x55]), let url = record.wellKnownTypeURIPayload(),
              let payload = routeParts(url), let fragment = payload.percentEncodedFragment,
              route.percentEncodedFragment == nil || route.percentEncodedFragment == fragment,
              fragment.range(of: #"\Ak=[0-9a-f]{64}&m=[0-9a-fA-F]{14}x[0-9a-fA-F]{6}\z"#, options: .regularExpression) != nil
        else { return true }

        let now = ProcessInfo.processInfo.systemUptime
        purge(now)
        let mirror = fragment.suffix(21).lowercased()
        guard recent[mirror] == nil, entries.count < 4, recent.count < 32 else { return true }
        recent[mirror] = now
        entries.append(Entry(id: UUID().uuidString, url: url.absoluteString, at: now,
                             receivedAt: ISO8601DateFormatter().string(from: Date())))
        // Only signal availability; do not send a URL or tag data in the notification.
        NotificationCenter.default.post(name: Self.didReceive, object: nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + ttl) { [weak self] in
            self?.purge(ProcessInfo.processInfo.systemUptime)
        }
        return true
    }

    private func purge(_ now: TimeInterval) {
        entries.removeAll { now - $0.at >= ttl }
        recent = recent.filter { now - $0.value < ttl }
    }

    func peek() -> [[String: String]] {
        purge(ProcessInfo.processInfo.systemUptime)
        guard let entry = entries.first else { return [] }
        // CoreNFC supplies NDEF here, not an independently read hardware UID.
        return [["id": entry.id, "url": entry.url, "source": "ios_background", "receivedAt": entry.receivedAt]]
    }

    func acknowledge(_ id: String) {
        if entries.first?.id == id { entries.removeFirst() }
    }
}

@objc(KanatakeAppIconPlugin)
final class KanatakeAppIconPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "KanatakeAppIconPlugin"
    let jsName = "KanatakeAppIcon"
    let pluginMethods: [CAPPluginMethod] = [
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
