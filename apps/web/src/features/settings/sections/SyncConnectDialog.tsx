/**
 * The connect-account dialog, as a short series of steps:
 *
 *  1. what sync does for a reader (skipped when re-signing in an account
 *     that is already connected);
 *  2. a sign-in door (OAuth or magic link) and the one-time token, which an
 *     iPhone's or iPad's sign-in sheet hands over by itself;
 *  3. WHICH ACCOUNT it opened, then the encryption passphrase — or, on an
 *     account that already has one, the recovery key in its place;
 *  4. on the device that just set the passphrase, the recovery kit.
 *
 * Step 3's confirmation is the login-CSRF defense and may not be skipped: a
 * sign-in token can be delivered by any web page
 * (readaware://sync/login/<token>) or pasted from anywhere, and the moment a
 * secret lands, this device's whole library adopts that account — so the
 * email is shown before the secret field ever appears. Pulling the whole flow
 * out of the settings page keeps it a list of quiet rows, and a stacked
 * single-column dialog can't overflow on narrow screens. Form state lives
 * here and survives the user leaving to fetch their token; it resets only on
 * a successful connect. The dialog stays mounted across the connect itself
 * (see `SyncAccountGroupView`), which is what lets step 4 follow it.
 */
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useAtom } from "jotai";
import { AppleLogo, ArrowsClockwise, Books, GithubLogo, GoogleLogo, LockKey } from "@phosphor-icons/react";
import { Button, Caption, Dialog, Spinner, TextField, useToast } from "@read-aware/ui";
import { describeError, i18n, useTranslation } from "@/i18n";
import { openExternalUrl } from "@/platform/external-link";
import { createLogger } from "@/platform/logger";
import { InvalidSignInResponseError, type SignInVerification } from "@/platform/sync/connect";
import { RelayError } from "@/platform/sync/relay-client";
import { hasSignInSheet, signInPageUrl, signInWithSheet, type SignInProvider } from "@/platform/sync/system-sign-in";
import { syncLoginTokenAtom } from "@/state/ui";
import { useConnectSecret } from "../hooks/useConnectSecret";
import { useRecoveryKit } from "../hooks/useRecoveryKit";
import { SyncConnectionBusyError, type useSyncConnection } from "../hooks/useSyncConnection";
import { connectFailureKey, signInLinkFailureKey, tokenRetryKey } from "../lib/sync-failure-copy";
import { ConnectSecretField } from "./ConnectSecretField";
import { RecoveryKitStep } from "./RecoveryKitStep";
import { StepForm } from "./StepForm";

const log = createLogger("sync");

type SyncConnectDialogProps = {
  open: boolean;
  onClose: () => void;
  sync: ReturnType<typeof useSyncConnection>;
};

type Step = "intro" | "signIn" | "token" | "verifying" | "confirm" | "secret" | "kit";

export function SyncConnectDialog({ open, onClose, sync }: SyncConnectDialogProps) {
  const { t } = useTranslation("settings");
  const { toast } = useToast();

  const [step, setStep] = useState<Step>("intro");
  /**
   * Which door the user walked through — decides the token-step hint; "link"
   * (a deep-linked token) skips the paste field by auto-verifying.
   */
  const [signInVia, setSignInVia] = useState<"email" | "oauth" | "link">("email");
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const [token, setToken] = useState("");
  const [tokenError, setTokenError] = useState<string | null>(null);
  const tokenRef = useRef<HTMLInputElement>(null);
  const [verification, setVerification] = useState<SignInVerification | null>(null);
  const secret = useConnectSecret({
    wrongPassphrase: t("syncConnect.secret.wrongPassphrase"),
    wrongRecoveryKey: t("syncConnect.secret.wrongRecoveryKey"),
  });
  const verificationAttempt = useRef(0);
  /** The system's sign-in sheet is up (iPhone and iPad). */
  const [sheetOpen, setSheetOpen] = useState(false);
  const kit = useRecoveryKit(verification?.email ?? null);

  // Re-signing in an account this device already syncs: the reader knows
  // what sync does, so the dialog opens at the sign-in doors.
  const current: Step = step === "intro" && sync.connected ? "signIn" : step;

  const reset = () => {
    setStep("intro");
    setSignInVia("email");
    setEmail("");
    setEmailError(null);
    setToken("");
    setTokenError(null);
    setVerification(null);
    secret.reset();
  };

  /** Phase 1: burn the token, learn the account, land on the confirm step. */
  const verifyToken = async (rawToken: string, via: "email" | "oauth" | "link") => {
    const attempt = ++verificationAttempt.current;
    setToken(rawToken);
    setTokenError(null);
    setVerification(null);
    // A new token means a new identity. No secret typed for the previous
    // identity may survive across this boundary — especially when a deep link
    // arrives while the confirmation screen is already open.
    secret.reset();
    setSignInVia(via);
    setStep("verifying");
    try {
      const verified = await sync.verifyToken(rawToken);
      if (attempt !== verificationAttempt.current) return;
      setVerification(verified);
      setStep("confirm");
    } catch (error) {
      if (attempt !== verificationAttempt.current) return;
      if (error instanceof SyncConnectionBusyError) {
        // A deep link that raced another operation keeps its token visible for
        // an explicit retry; it must never start a second persistence flow.
        setStep("token");
        return;
      }
      log.error("sign-in token verification failed", error);
      setStep("token");
      if (error instanceof InvalidSignInResponseError) {
        // A malformed 2xx may already have redeemed the one-time token. Never
        // label it retryable and, above all, never cross a blank identity gate.
        setToken("");
        setTokenError(t("syncConnect.signIn.tokenInvalid"));
        return;
      }
      // Only the relay's definitive token rejections mean "request another".
      // Network failures and 5xx responses keep the raw token in the field so
      // the user can retry instead of losing a still-valid deep link.
      const tokenRejected = error instanceof RelayError && (error.status === 400 || error.status === 401);
      setTokenError(t(tokenRejected ? "syncConnect.signIn.tokenInvalid" : tokenRetryKey(error)));
    }
  };

  const handleClose = () => {
    if (sync.busy || sheetOpen || kit.saving) return;
    if (current === "kit") {
      // Connected already; "later" is the Account page's recovery kit row.
      reset();
      onClose();
      return;
    }
    // Secret fields should never linger in mounted dialog state after the
    // user dismisses the surface. A verified identity may survive, but it must
    // be confirmed again before the secret field can reappear.
    secret.reset();
    if (verification) setStep("confirm");
    onClose();
  };

  const restartSignIn = () => {
    setStep("signIn");
    setToken("");
    setTokenError(null);
    setVerification(null);
    secret.reset();
  };

  // A sign-in link the OS handed us: verify it right away — the email it
  // opens must be on screen before any secret is asked for. Consumed once,
  // on open.
  const [linkToken, setLinkToken] = useAtom(syncLoginTokenAtom);
  const verifyLinkToken = useEffectEvent((token: string) => {
    void verifyToken(token, "link");
  });
  useEffect(() => {
    if (!open || !linkToken || sync.busy) return;
    // Fires exactly once per delivered link token: it is consumed here.
    setLinkToken(null);
    verifyLinkToken(linkToken);
  }, [open, linkToken, setLinkToken, sync.busy]);

  const handleOauth = async (provider: SignInProvider) => {
    if (sync.busy || sheetOpen) return;
    if (hasSignInSheet()) {
      setSheetOpen(true);
      let signedIn: string | null = null;
      try {
        signedIn = await signInWithSheet(provider, i18n.language);
      } catch (error) {
        log.error("sign-in sheet failed", error);
        toast({ variant: "destructive", title: t("dataSync.failed.signIn"), description: describeError(error).body });
      } finally {
        setSheetOpen(false);
      }
      if (signedIn) await verifyToken(signedIn, "link");
      return;
    }
    // The dance finishes in the system browser: the relay's finish page fires
    // the readaware:// deep link back into the app (with a copyable token as
    // fallback — the same token field the magic link uses). `lang` makes that
    // page render in the app's locale; it travels with the OAuth state.
    void openExternalUrl(signInPageUrl(provider, i18n.language));
    setSignInVia("oauth");
    setToken("");
    setTokenError(null);
    setVerification(null);
    secret.reset();
    setStep("token");
  };

  const handleSend = async () => {
    const address = email.trim();
    if (!address.includes("@")) {
      setEmailError(t("syncConnect.signIn.emailMissing"));
      emailRef.current?.focus();
      return;
    }
    try {
      const devToken = await sync.sendLink(address);
      setSignInVia("email");
      setToken(devToken ?? "");
      setTokenError(null);
      setVerification(null);
      secret.reset();
      setStep("token");
    } catch (error) {
      // Another account operation is running; the button is disabled for it.
      if (error instanceof SyncConnectionBusyError) return;
      log.error("magic link request failed", error);
      toast({
        variant: "destructive",
        title: t("syncConnect.signIn.sendFailedTitle"),
        description: t(signInLinkFailureKey(error)),
      });
    }
  };

  const submitToken = () => {
    if (token.trim().length === 0) {
      setTokenError(t("syncConnect.signIn.tokenMissing"));
      tokenRef.current?.focus();
      return;
    }
    void verifyToken(token, signInVia);
  };

  const handleConnect = async () => {
    if (!verification) return;
    const typed = secret.read();
    if (!typed) return;
    try {
      const { createdKeys } = await sync.finishConnect(verification, typed);
      toast({
        variant: "success",
        title: t("dataSync.noticeDone"),
        description: t("syncConnect.connected"),
      });
      if (createdKeys) {
        // This device chose the passphrase: the recovery kit is the one
        // thing that can stand in for it, so it is offered now. The
        // identity stays for the kit's account line.
        secret.reset();
        setStep("kit");
        return;
      }
      reset();
      onClose();
    } catch (error) {
      if (error instanceof SyncConnectionBusyError) return;
      if (secret.refuse(error)) return;
      log.error("connect failed", error);
      toast({
        variant: "destructive",
        title: t("dataSync.failed.connect"),
        description: t(connectFailureKey(error)),
      });
    }
  };

  const finishKit = () => {
    reset();
    onClose();
  };

  const identity = (
    <div className="rounded-control border border-border bg-fill px-3 py-2.5">
      <Caption className="text-fg-muted">{t("syncConnect.confirm.signedInAs")}</Caption>
      <p className="mt-0.5 font-medium break-all">{verification?.email}</p>
    </div>
  );

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t("dataSync.connectAccount")}
      className="max-h-full overflow-y-auto"
    >
      {current === "intro" ? (
        <div className="space-y-5">
          <h3 className="font-serif text-lg leading-tight text-fg">{t("syncConnect.intro.heading")}</h3>
          <ul className="space-y-3">
            {(
              [
                [Books, "syncConnect.intro.everywhere"],
                [ArrowsClockwise, "syncConnect.intro.resume"],
                [LockKey, "syncConnect.intro.private"],
              ] as const
            ).map(([Icon, key]) => (
              <li key={key} className="flex gap-3 text-sm leading-relaxed text-fg">
                <Icon size={18} className="mt-0.5 shrink-0 text-fg-muted" aria-hidden="true" />
                <span>{t(key)}</span>
              </li>
            ))}
          </ul>
          <Button className="w-full" onClick={() => setStep("signIn")}>
            {t("syncConnect.continue")}
          </Button>
        </div>
      ) : current === "signIn" ? (
        <div className="mt-4 space-y-4">
          <Caption className="block text-fg-muted">{t("syncConnect.signIn.lead")}</Caption>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button
              variant="outline"
              className="sm:col-span-2"
              disabled={sync.busy || sheetOpen}
              onClick={() => void handleOauth("apple")}
            >
              <AppleLogo size={16} weight="fill" aria-hidden="true" />
              {t("syncConnect.signIn.apple")}
            </Button>
            <Button variant="outline" disabled={sync.busy || sheetOpen} onClick={() => void handleOauth("google")}>
              <GoogleLogo size={16} aria-hidden="true" />
              {t("syncConnect.signIn.google")}
            </Button>
            <Button variant="outline" disabled={sync.busy || sheetOpen} onClick={() => void handleOauth("github")}>
              <GithubLogo size={16} aria-hidden="true" />
              {t("syncConnect.signIn.github")}
            </Button>
          </div>
          <div className="flex items-center gap-3">
            <span className="h-px flex-1 bg-border" />
            <Caption className="text-fg-muted">{t("syncConnect.signIn.orEmail")}</Caption>
            <span className="h-px flex-1 bg-border" />
          </div>
          <StepForm className="space-y-4" onSubmit={() => void handleSend()}>
            <TextField
              ref={emailRef}
              label={t("syncConnect.signIn.emailLabel")}
              type="email"
              placeholder={t("syncConnect.signIn.emailPlaceholder")}
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setEmailError(null);
              }}
              error={emailError ?? undefined}
              autoComplete="email"
            />
            <Button type="submit" className="w-full" disabled={sync.busy}>
              {sync.busy ? t("syncConnect.signIn.sending") : t("syncConnect.signIn.send")}
            </Button>
          </StepForm>
        </div>
      ) : current === "token" ? (
        <StepForm className="mt-4 space-y-4" onSubmit={submitToken}>
          <Caption className="text-fg-muted">
            {signInVia === "oauth" ? t("syncConnect.signIn.oauthStarted") : t("syncConnect.signIn.sent")}
          </Caption>
          <TextField
            ref={tokenRef}
            label={t("syncConnect.signIn.tokenLabel")}
            value={token}
            onChange={(event) => {
              setToken(event.target.value);
              setTokenError(null);
            }}
            error={tokenError ?? undefined}
            autoComplete="off"
          />
          <div className="flex items-center justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={restartSignIn}>
              {t("syncConnect.back")}
            </Button>
            <Button type="submit" size="sm" disabled={sync.busy}>
              {sync.busy ? t("syncConnect.signIn.verifying") : t("syncConnect.continue")}
            </Button>
          </div>
        </StepForm>
      ) : current === "verifying" ? (
        <div className="mt-6 flex min-h-24 items-center justify-center gap-2 text-fg-muted">
          <Spinner size="sm" />
          <Caption>{t("syncConnect.signIn.verifying")}</Caption>
        </div>
      ) : current === "confirm" ? (
        <div className="mt-4 space-y-4">
          {/* The identity gate is its own user action. No secret input is
              mounted until the user explicitly continues from this account. */}
          {identity}
          {verification?.keys == null && (
            <p className="text-caption leading-relaxed text-fg-muted">{t("syncConnect.confirm.freshAccount")}</p>
          )}
          <div className="flex items-center justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={restartSignIn}>
              {t("syncConnect.back")}
            </Button>
            <Button size="sm" disabled={sync.busy || !verification} onClick={() => setStep("secret")}>
              {t("syncConnect.continue")}
            </Button>
          </div>
        </div>
      ) : current === "secret" ? (
        <StepForm className="mt-4 space-y-4" onSubmit={() => void handleConnect()}>
          {identity}
          {/* A recovery key can only open an account that already has a
              passphrase: the first device sets one. */}
          <ConnectSecretField secret={secret} creating={verification?.keys == null} />
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                secret.reset();
                setStep("confirm");
              }}
            >
              {t("syncConnect.back")}
            </Button>
            <Button type="submit" size="sm" disabled={sync.busy || !verification}>
              {sync.busy ? t("syncConnect.connecting") : t("syncConnect.connect")}
            </Button>
          </div>
        </StepForm>
      ) : (
        <RecoveryKitStep
          kept={kit.kept !== null}
          saving={kit.saving}
          onSave={() => {
            void kit.save().then((saved) => {
              if (saved) finishKit();
            });
          }}
          onCopy={() => void kit.copy()}
          onDone={finishKit}
        />
      )}
    </Dialog>
  );
}
