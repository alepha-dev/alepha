import AuthenticationServices
import Capacitor
import CryptoKit

/// The phone's own sheets to sign in with Apple or Google (`NativeSignIn` on the page).
///
/// Google's is its flow for installed apps (RFC 8252 with PKCE) in the system's authentication
/// session, which is what Google's own SDK runs: an app needs no other library for it, and no
/// URL scheme of its own.
@objc(IdentitySheetPlugin)
public class IdentitySheetPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "IdentitySheetPlugin"
    public let jsName = "IdentitySheet"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "apple", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "google", returnType: CAPPluginReturnPromise)
    ]

    /// One sheet at a time, kept alive while it shows.
    private var appleCall: CAPPluginCall?
    private var appleController: ASAuthorizationController?
    private var googleSession: ASWebAuthenticationSession?

    @objc func available(_ call: CAPPluginCall) {
        call.resolve(["apple": true, "google": true])
    }

    // MARK: - Apple

    @objc func apple(_ call: CAPPluginCall) {
        guard let nonce = call.getString("nonce"), !nonce.isEmpty else {
            call.reject("A nonce is required")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            guard self.appleCall == nil else {
                call.reject("A sign-in is already under way")
                return
            }
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.fullName, .email]
            request.nonce = nonce
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.appleCall = call
            self.appleController = controller
            controller.performRequests()
        }
    }

    private func finishApple(_ finish: (CAPPluginCall) -> Void) {
        let call = appleCall
        appleCall = nil
        appleController = nil
        if let call = call {
            finish(call)
        }
    }

    // MARK: - Google

    @objc func google(_ call: CAPPluginCall) {
        let suffix = ".apps.googleusercontent.com"
        guard let nonce = call.getString("nonce"), !nonce.isEmpty,
              let clientId = call.getString("clientId"), clientId.hasSuffix(suffix)
        else {
            call.reject("A nonce and the iOS client ID are required")
            return
        }
        let scheme = "com.googleusercontent.apps." + clientId.dropLast(suffix.count)
        let redirect = "\(scheme):/oauth2redirect"
        guard let verifier = Self.random(), let state = Self.random() else {
            call.reject("No randomness")
            return
        }

        var url = URLComponents(string: "https://accounts.google.com/o/oauth2/v2/auth")!
        url.queryItems = [
            URLQueryItem(name: "client_id", value: clientId),
            URLQueryItem(name: "redirect_uri", value: redirect),
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "scope", value: "openid email profile"),
            URLQueryItem(name: "code_challenge", value: Self.base64url(Data(SHA256.hash(data: Data(verifier.utf8))))),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "nonce", value: nonce),
            URLQueryItem(name: "prompt", value: "select_account")
        ]

        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            guard self.googleSession == nil else {
                call.reject("A sign-in is already under way")
                return
            }
            let session = ASWebAuthenticationSession(url: url.url!, callbackURLScheme: scheme) { [weak self] callback, error in
                DispatchQueue.main.async { self?.googleSession = nil }
                if let error = error {
                    let cancelled = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
                    call.reject(error.localizedDescription, cancelled ? "CANCELLED" : nil, error)
                    return
                }
                let answer = callback
                    .flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems } ?? []
                let value = { (name: String) in answer.first { $0.name == name }?.value }
                guard value("state") == state else {
                    call.reject("Google answered with another state")
                    return
                }
                guard let code = value("code") else {
                    let refusal = value("error") ?? "no code"
                    call.reject("Google refused: \(refusal)", refusal == "access_denied" ? "CANCELLED" : nil)
                    return
                }
                Self.exchange(code: code, clientId: clientId, redirect: redirect, verifier: verifier, call: call)
            }
            session.presentationContextProvider = self
            self.googleSession = session
            if !session.start() {
                self.googleSession = nil
                call.reject("The sheet did not open", "UNAVAILABLE")
            }
        }
    }

    private static func exchange(
        code: String, clientId: String, redirect: String, verifier: String, call: CAPPluginCall
    ) {
        var form = URLComponents()
        form.queryItems = [
            URLQueryItem(name: "grant_type", value: "authorization_code"),
            URLQueryItem(name: "code", value: code),
            URLQueryItem(name: "client_id", value: clientId),
            URLQueryItem(name: "redirect_uri", value: redirect),
            URLQueryItem(name: "code_verifier", value: verifier)
        ]
        var request = URLRequest(url: URL(string: "https://oauth2.googleapis.com/token")!)
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        // A form reads "+" as a space, which URLComponents leaves as it is.
        request.httpBody = form.percentEncodedQuery?
            .replacingOccurrences(of: "+", with: "%2B")
            .data(using: .utf8)

        URLSession.shared.dataTask(with: request) { data, _, error in
            let body = data.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]
            if let idToken = body?["id_token"] as? String {
                call.resolve(["idToken": idToken])
            } else {
                let reason = body?["error"] as? String ?? error?.localizedDescription ?? "no ID token"
                call.reject("Google gave no ID token: \(reason)", nil, error)
            }
        }.resume()
    }

    private static func random() -> String? {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            return nil
        }
        return base64url(Data(bytes))
    }

    private static func base64url(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

extension IdentitySheetPlugin: ASAuthorizationControllerDelegate {
    public func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        finishApple { call in
            guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
                  let idToken = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) })
            else {
                call.reject("Apple gave no ID token")
                return
            }
            var answer: [String: Any] = ["idToken": idToken]
            if let code = credential.authorizationCode.flatMap({ String(data: $0, encoding: .utf8) }) {
                answer["authorizationCode"] = code
            }
            if let name = credential.fullName?.givenName, !name.isEmpty {
                answer["givenName"] = name
            }
            if let name = credential.fullName?.familyName, !name.isEmpty {
                answer["familyName"] = name
            }
            call.resolve(answer)
        }
    }

    public func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithError error: Error
    ) {
        finishApple { call in
            switch (error as? ASAuthorizationError)?.code {
            case .canceled:
                call.reject(error.localizedDescription, "CANCELLED", error)
            // `unknown` is also what a phone with no Apple account answers, once it has offered
            // to add one, and an app without the entitlement: the browser is left.
            case .unknown, .notHandled, .notInteractive:
                call.reject(error.localizedDescription, "UNAVAILABLE", error)
            default:
                call.reject(error.localizedDescription, nil, error)
            }
        }
    }
}

extension IdentitySheetPlugin: ASAuthorizationControllerPresentationContextProviding,
    ASWebAuthenticationPresentationContextProviding {
    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        anchor()
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        anchor()
    }

    private func anchor() -> ASPresentationAnchor {
        bridge?.webView?.window ?? ASPresentationAnchor()
    }
}
