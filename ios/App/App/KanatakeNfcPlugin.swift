import Capacitor
import CoreNFC
import UIKit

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
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takePending", returnType: CAPPluginReturnPromise)
    ]

    private var reader: NFCTagReaderSession?
    private var readingTag = false

    @objc func capabilities(_ call: CAPPluginCall) {
        call.resolve(["available": NFCTagReaderSession.readingAvailable, "background": false])
    }

    @objc func takePending(_ call: CAPPluginCall) {
        // This plug-in only emits in-app reads; navigation is not evidence of a scan.
        call.resolve(["events": [[String: String]]()])
    }

    @objc func scan(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { call.reject("NFC unavailable"); return }
            guard self.reader == nil else { call.reject("NFC reader already active"); return }
            guard NFCTagReaderSession.readingAvailable,
                  let session = NFCTagReaderSession(pollingOption: .iso14443, delegate: self, queue: .main) else {
                call.reject("NFC unavailable")
                return
            }
            self.reader = session
            self.readingTag = false
            session.alertMessage = "お店のNFCタグにiPhoneの上部を近づけてください"
            session.begin()
            call.resolve()
        }
    }

    func tagReaderSessionDidBecomeActive(_ session: NFCTagReaderSession) {}

    func tagReaderSession(_ session: NFCTagReaderSession, didInvalidateWithError error: Error) {
        guard reader === session else { return }
        reader = nil
        readingTag = false
    }

    func tagReaderSession(_ session: NFCTagReaderSession, didDetect tags: [NFCTag]) {
        guard reader === session, !readingTag else { return }
        guard tags.count == 1, let tag = tags.first, case let .miFare(mifare) = tag,
              mifare.identifier.count == 7 else {
            session.invalidate(errorMessage: "お店のNFCタグ1枚だけに近づけてください")
            return
        }
        readingTag = true
        let uid = mifare.identifier.map { String(format: "%02x", $0) }.joined()
        session.connect(to: tag) { [weak self] error in
            DispatchQueue.main.async {
                guard let self, self.reader === session else { return }
                guard error == nil else {
                    session.invalidate(errorMessage: "読み取れませんでした。もう一度お試しください")
                    return
                }
                mifare.readNDEF { message, error in
                    DispatchQueue.main.async {
                        guard self.reader === session else { return }
                        guard error == nil, let records = message?.records, records.count == 1,
                              let url = records.first?.wellKnownTypeURIPayload(),
                              url.scheme?.lowercased() == "https",
                              url.host?.lowercased() == "kimura-jane.github.io",
                              url.port == nil, url.user == nil, url.password == nil, url.query == nil,
                              url.path == "/kanatae-app/nfc/" || url.path == "/kanatae-app/nfc",
                              let fragment = url.fragment,
                              fragment.range(of: "^k=[0-9a-f]{64}&m=[0-9a-fA-F]{14}x[0-9a-fA-F]{6}$", options: .regularExpression) != nil,
                              fragment.suffix(21).prefix(14).lowercased() == uid else {
                            session.invalidate(errorMessage: "お店の来店ポイント用タグを読み取ってください")
                            return
                        }
                        session.alertMessage = "タグを読み取りました"
                        session.invalidate()
                        self.notifyListeners("tagRead", data: [
                            "url": url.absoluteString,
                            "uid": uid,
                            "source": "ios_reader"
                        ])
                    }
                }
            }
        }
    }
}
