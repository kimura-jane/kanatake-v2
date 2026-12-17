import Capacitor
import CoreNFC
import Foundation

final class KanatakeBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(KanatakeNfcPlugin())
    }
}

@objc(KanatakeNfcPlugin)
final class KanatakeNfcPlugin: CAPPlugin, CAPBridgedPlugin, NFCTagReaderSessionDelegate {
    let identifier = "KanatakeNfcPlugin"
    let jsName = "KanatakeNfc"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise)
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
            default: return "検証アプリに戻り、読み取り結果を確認してください"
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

    @objc func capabilities(_ call: CAPPluginCall) {
        call.resolve(["available": NFCTagReaderSession.readingAvailable, "background": false])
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
