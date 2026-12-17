// Included only in the isolated Associated Domains build, in the existing NFC compilation unit.
final class KanatakeNfcLinkInbox {
    static let shared = KanatakeNfcLinkInbox()
    static let didReceive = Notification.Name("KanatakeStageNfcReadAvailable")
    private let path = "/kanatae-app/nfc/staging/"
    private let ttl: TimeInterval = 120
    private struct Entry {
        let id: String
        let url: String
        let at: TimeInterval
    }
    // UIApplication and UIScene delivery, bridge access and expiry all execute on main.
    private var entries: [Entry] = []
    private var recent: [String: TimeInterval] = [:]
    private init() {}

    private func stageParts(_ value: URL) -> URLComponents? {
        guard let parts = URLComponents(url: value, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "https", parts.host?.lowercased() == "kanatake-nfc-links-staging.la-kofu.workers.dev",
              parts.port == nil, parts.user == nil, parts.password == nil, parts.percentEncodedQuery == nil,
              parts.percentEncodedPath == path else { return nil }
        return parts
    }

    @discardableResult
    func accept(_ activity: NSUserActivity) -> Bool {
        guard activity.activityType == NSUserActivityTypeBrowsingWeb,
              let web = activity.webpageURL, let route = stageParts(web) else { return false }

        // The navigation URL alone is not evidence. iOS supplies an empty record for a
        // normal universal link. Never derive a candidate from webpageURL or userInfo.
        let records = activity.ndefMessagePayload.records
        guard records.count == 1, let record = records.first, record.typeNameFormat == .nfcWellKnown,
              record.type == Data([0x55]), let url = record.wellKnownTypeURIPayload(),
              let payload = stageParts(url), let fragment = payload.percentEncodedFragment,
              route.percentEncodedFragment == nil || route.percentEncodedFragment == fragment,
              fragment.range(of: #"\Ak=[0-9a-f]{64}&m=[0-9a-fA-F]{14}x[0-9a-fA-F]{6}\z"#, options: .regularExpression) != nil
        else { return true }

        let now = ProcessInfo.processInfo.systemUptime
        purge(now)
        let mirror = fragment.suffix(21).lowercased()
        guard recent[mirror] == nil, entries.count < 4, recent.count < 32 else { return true }
        recent[mirror] = now
        entries.append(Entry(id: UUID().uuidString, url: url.absoluteString, at: now))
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
        return [["id": entry.id, "url": entry.url, "source": "ios_background"]]
    }

    func acknowledge(_ id: String) {
        if entries.first?.id == id { entries.removeFirst() }
    }
}
