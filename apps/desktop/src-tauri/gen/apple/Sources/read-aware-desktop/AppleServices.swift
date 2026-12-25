// The Apple services only iPhone and iPad have: Sign in with Apple, the web
// sign-in sheet, and the App Store's subscriptions (StoreKit 2).
//
// Rust (`apple_services.rs`) starts a request by id with its arguments as
// JSON; every request answers exactly once, on any thread, through
// `ra_apple_answered`: `{"ok":…}`, `{"cancelled":true}` when the reader closed
// a sheet, or `{"error":{"code":…,"message":…}}`. AppleServicesBridge.m hands
// the entry points to Rust at load time, like the other bridges.

import AuthenticationServices
import Foundation
import StoreKit
import UIKit

private enum Answer {
  case ok(Any)
  case cancelled
  case failed(code: String, message: String)
}

/// Codes of `packages/core/src/errors.ts`.
private let storeUnavailable = "app-store/unavailable"
private let purchaseFailed = "app-store/purchase-failed"
private let signInFailed = "sign-in/sheet-failed"

private typealias Answered = @convention(c) (UInt64, UnsafePointer<CChar>) -> Void

private struct Request: Decodable, Sendable {
  var nonceHash: String?
  var url: String?
  var callbackScheme: String?
  var productIds: [String]?
  var productId: String?
  var accountId: String?
  var transactionIds: [String]?
}

@_cdecl("ra_apple_request")
func appleRequest(
  _ id: UInt64,
  _ method: UnsafePointer<CChar>,
  _ arguments: UnsafePointer<CChar>,
  _ answered: @convention(c) (UInt64, UnsafePointer<CChar>) -> Void
) {
  let method = String(cString: method)
  let arguments = Data(String(cString: arguments).utf8)
  Task { @MainActor in
    let answer: Answer
    do {
      let request = try JSONDecoder().decode(Request.self, from: arguments)
      answer = await perform(method, request)
    } catch {
      answer = .failed(code: "internal", message: "unreadable request for \(method): \(error)")
    }
    reply(id, answer, answered)
  }
}

private func reply(_ id: UInt64, _ answer: Answer, _ answered: Answered) {
  let body: [String: Any]
  switch answer {
  case .ok(let value): body = ["ok": value]
  case .cancelled: body = ["cancelled": true]
  case .failed(let code, let message): body = ["error": ["code": code, "message": message]]
  }
  // Only strings, booleans, arrays and dictionaries of them go in above.
  let json = (try? JSONSerialization.data(withJSONObject: body)).flatMap { String(data: $0, encoding: .utf8) }
  (json ?? "{\"error\":{\"code\":\"internal\",\"message\":\"unwritable answer\"}}").withCString { answered(id, $0) }
}

@MainActor
private func perform(_ method: String, _ request: Request) async -> Answer {
  switch method {
  case "appleSignIn":
    return await AppleSignIn().run(nonceHash: request.nonceHash ?? "")
  case "webSignIn":
    guard let url = request.url.flatMap(URL.init(string:)), let scheme = request.callbackScheme else {
      return .failed(code: signInFailed, message: "unusable sign-in address")
    }
    return await WebSignIn().run(url: url, scheme: scheme)
  case "products":
    return await storeProducts(request.productIds ?? [])
  case "purchase":
    return await purchase(request.productId ?? "", accountId: request.accountId ?? "")
  case "transactions":
    return .ok(await signedTransactions())
  case "finish":
    await finish(Set(request.transactionIds ?? []))
    return .ok(true)
  case "restore":
    do {
      try await AppStore.sync()
      return .ok(true)
    } catch StoreKitError.userCancelled {
      return .cancelled
    } catch {
      return .failed(code: storeUnavailable, message: "restore: \(error)")
    }
  case "manage":
    guard let scene = presentingScene() else {
      return .failed(code: storeUnavailable, message: "no scene to present in")
    }
    do {
      try await AppStore.showManageSubscriptions(in: scene)
      return .ok(true)
    } catch {
      return .failed(code: storeUnavailable, message: "manage subscriptions: \(error)")
    }
  default:
    return .failed(code: "internal", message: "unknown request \(method)")
  }
}

/// The scene a sheet comes up in: the foreground one, active or not (the app
/// can be on screen beside another on an iPad).
@MainActor
private func presentingScene() -> UIWindowScene? {
  let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
  return scenes.first { $0.activationState == .foregroundActive }
    ?? scenes.first { $0.activationState == .foregroundInactive }
}

@MainActor
private func presentingWindow() -> UIWindow {
  let scene = presentingScene()
  return scene?.keyWindow ?? scene?.windows.first ?? UIWindow()
}

// MARK: - Sign in

/// The system's Sign in with Apple sheet. It keeps itself alive until the
/// sheet answers: the controller holds its delegate weakly.
@MainActor
private final class AppleSignIn: NSObject, ASAuthorizationControllerDelegate,
  ASAuthorizationControllerPresentationContextProviding
{
  private var continuation: CheckedContinuation<Answer, Never>?
  private var alive: AppleSignIn?

  func run(nonceHash: String) async -> Answer {
    let request = ASAuthorizationAppleIDProvider().createRequest()
    request.requestedScopes = [.email]
    request.nonce = nonceHash
    let controller = ASAuthorizationController(authorizationRequests: [request])
    controller.delegate = self
    controller.presentationContextProvider = self
    alive = self
    return await withCheckedContinuation { continuation in
      self.continuation = continuation
      controller.performRequests()
    }
  }

  private func finish(_ answer: Answer) {
    continuation?.resume(returning: answer)
    continuation = nil
    alive = nil
  }

  func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor { presentingWindow() }

  func authorizationController(
    controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization
  ) {
    guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
      let token = credential.identityToken.flatMap({ String(data: $0, encoding: .utf8) }),
      let code = credential.authorizationCode.flatMap({ String(data: $0, encoding: .utf8) })
    else {
      finish(.failed(code: signInFailed, message: "the credential has no token"))
      return
    }
    finish(.ok(["identityToken": token, "authorizationCode": code]))
  }

  func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
    if (error as? ASAuthorizationError)?.code == .canceled {
      finish(.cancelled)
    } else {
      finish(.failed(code: signInFailed, message: "Sign in with Apple: \(error)"))
    }
  }
}

/// A website's sign-in in the system's own sheet, which hands back the link
/// the site opens at the end. It shares Safari's sessions, so a reader signed
/// in to Google there does not type the password again.
@MainActor
private final class WebSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
  private var session: ASWebAuthenticationSession?

  func run(url: URL, scheme: String) async -> Answer {
    let answer: Answer = await withCheckedContinuation { continuation in
      let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { callback, error in
        if let callback {
          continuation.resume(returning: .ok(callback.absoluteString))
        } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
          continuation.resume(returning: .cancelled)
        } else {
          let reason = error.map { "\($0)" } ?? "no answer"
          continuation.resume(returning: .failed(code: signInFailed, message: "sign-in sheet: \(reason)"))
        }
      }
      session.presentationContextProvider = self
      self.session = session
      // When it cannot start it calls the handler above with the reason.
      session.start()
    }
    session = nil
    return answer
  }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { presentingWindow() }
}

// MARK: - App Store

@MainActor
private func storeProducts(_ ids: [String]) async -> Answer {
  do {
    let products = try await Product.products(for: ids)
    return .ok(products.map { ["id": $0.id, "displayPrice": $0.displayPrice] })
  } catch {
    return .failed(code: storeUnavailable, message: "products: \(error)")
  }
}

@MainActor
private func purchase(_ productId: String, accountId: String) async -> Answer {
  guard let account = UUID(uuidString: accountId) else {
    return .failed(code: purchaseFailed, message: "the account id is not a UUID")
  }
  do {
    guard let product = try await Product.products(for: [productId]).first else {
      return .failed(code: storeUnavailable, message: "no product \(productId)")
    }
    let options: Set<Product.PurchaseOption> = [.appAccountToken(account)]
    let result: Product.PurchaseResult
    if #available(iOS 17.0, *), let scene = presentingScene() {
      result = try await product.purchase(confirmIn: scene, options: options)
    } else {
      result = try await product.purchase(options: options)
    }
    switch result {
    case .success(let verification):
      switch verification {
      case .verified(let transaction):
        return .ok(["state": "purchased", "transaction": signed(transaction.id, verification.jwsRepresentation)])
      case .unverified(_, let error):
        return .failed(code: purchaseFailed, message: "unverified transaction: \(error)")
      }
    case .pending:
      return .ok(["state": "pending"])
    case .userCancelled:
      return .cancelled
    @unknown default:
      return .failed(code: purchaseFailed, message: "unknown purchase result")
    }
  } catch StoreKitError.userCancelled {
    return .cancelled
  } catch {
    return .failed(code: purchaseFailed, message: "purchase: \(error)")
  }
}

private func signed(_ id: UInt64, _ jws: String) -> [String: String] { ["id": String(id), "signed": jws] }

/// Every transaction the relay should know: the subscriptions in force and
/// whatever has not been finished yet (a renewal, an approved request).
private func signedTransactions() async -> [[String: String]] {
  var found: [UInt64: String] = [:]
  for await verification in Transaction.currentEntitlements {
    if case .verified(let transaction) = verification { found[transaction.id] = verification.jwsRepresentation }
  }
  for await verification in Transaction.unfinished {
    if case .verified(let transaction) = verification { found[transaction.id] = verification.jwsRepresentation }
  }
  return found.map { signed($0.key, $0.value) }
}

private func finish(_ ids: Set<String>) async {
  for await verification in Transaction.unfinished {
    if case .verified(let transaction) = verification, ids.contains(String(transaction.id)) {
      await transaction.finish()
    }
  }
}

/// Tell Rust whenever the App Store brings something new while the app runs:
/// a renewal, a refund, a purchase a parent approved. It carries nothing; the
/// app then reads `transactions`.
@_cdecl("ra_apple_watch_transactions")
func watchTransactions(_ changed: @escaping @convention(c) () -> Void) {
  Task.detached {
    for await _ in Transaction.updates { changed() }
  }
}
