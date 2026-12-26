import { NakamaApiError } from "@nakama/core/api-error";
import {
  DEMO_LOGIN_EMAIL,
  DEMO_LOGIN_HOST,
  DEMO_LOGIN_PASSWORD,
} from "@nakama/core/demo-login";
import { Button } from "@nakama/ui/button";
import { Input } from "@nakama/ui/input";
import { ArrowLeft02Icon } from "hugeicons-react";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { MfaCodeInput } from "@/components/MfaCodeInput";
import { useAppContext } from "@/context/use-app-context";
import { useAuth } from "@/context/use-auth";
import { useTheme } from "@/context/use-theme";
import { client } from "@/lib/client";
import { SETUP_PATH } from "@/lib/navigation";
import { cancelPasskey, getPasskey } from "@/lib/passkey";
import { markLogoSrc } from "@/lib/theme";

function isDemoLoginHost(
  hostname: string = typeof window === "undefined"
    ? ""
    : window.location.hostname
): boolean {
  return hostname.trim().toLowerCase() === DEMO_LOGIN_HOST;
}

/**
 * A missing provider is not a reason to withhold the app. Chat already carries a
 * "Set up AI" banner and answers from offline mode, and SetupGuard sends a
 * genuinely empty install to the wizard on its own. Forcing every provider-less
 * login here meant an operator without an API key could never get past step 3.
 */
function resolvePostAuthPath(from?: string): string {
  return from ?? "/chat";
}

type MfaMethod = "totp" | "backup";

type LoginStep =
  | { step: "credentials" }
  | { step: "mfa"; method: MfaMethod; totpEnabled: boolean }
  // `fallback` is set when the password was right and the server asked for a
  // passkey: the user may then use a code instead.
  | { step: "passkey"; fallback: { totpEnabled: boolean } | null };

const CREDENTIALS: LoginStep = { step: "credentials" };

function LoginMfaFields({
  code,
  email,
  method,
  onBack,
  onCodeChange,
  onToggleMethod,
  totpEnabled,
}: {
  code: string;
  email: string;
  method: MfaMethod;
  onBack: () => void;
  onCodeChange: (value: string) => void;
  onToggleMethod: () => void;
  totpEnabled: boolean;
}) {
  const useBackupCode = method === "backup";

  return (
    <div className="space-y-3 p-0">
      <div className="relative flex items-center">
        <Button
          aria-label="Back to sign in"
          className="absolute -left-8"
          onClick={onBack}
          size="icon"
          type="button"
          variant="ghost"
        >
          <ArrowLeft02Icon aria-hidden className="size-4" />
        </Button>
        <span className="font-medium text-sm">
          {email ? "Email" : "Sign in"}
        </span>
      </div>
      {email ? <p className="text-muted-foreground text-sm">{email}</p> : null}
      {useBackupCode ? (
        <div>
          <label
            className="mb-1 block font-medium text-sm"
            htmlFor="login-backup-code"
          >
            Backup code
          </label>
          <Input
            id="login-backup-code"
            onChange={(event) => onCodeChange(event.target.value)}
            placeholder="Enter a backup code"
            value={code}
          />
        </div>
      ) : (
        <div>
          <label
            className="mb-1 block font-medium text-sm"
            htmlFor="login-mfa-code"
          >
            Authentication code
          </label>
          <MfaCodeInput
            id="login-mfa-code"
            onChange={onCodeChange}
            value={code}
          />
        </div>
      )}
      {totpEnabled ? (
        <Button onClick={onToggleMethod} type="button" variant="link">
          {useBackupCode
            ? "Use authenticator instead"
            : "Use a backup code instead"}
        </Button>
      ) : null}
    </div>
  );
}

function LoginHeader({
  demoLogin,
  resolvedTheme,
  verifying,
}: {
  demoLogin: boolean;
  resolvedTheme: Parameters<typeof markLogoSrc>[0];
  verifying: boolean;
}) {
  return (
    <div className="flex flex-col items-center text-center">
      <img
        alt="Nakama"
        className="mb-4 size-14 rounded-xl"
        src={markLogoSrc(resolvedTheme)}
      />
      <h1 className="font-semibold text-xl tracking-tight">
        {verifying ? "Verify your identity" : "Sign in to Nakama"}
      </h1>
      {verifying || demoLogin ? null : (
        <p className="text-muted-foreground text-sm">
          Enter your credentials to access your account.
        </p>
      )}
      {demoLogin && !verifying ? (
        <div className="space-y-2 rounded-md border bg-muted/40 px-3 py-3 text-sm">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">Email</span>
            <span className="text-right font-mono">{DEMO_LOGIN_EMAIL}</span>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-muted-foreground">Password</span>
            <span className="text-right font-mono">{DEMO_LOGIN_PASSWORD}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function LoginFormFields({
  code,
  email,
  loginStep,
  onBack,
  onCodeChange,
  onEmailChange,
  onPasswordChange,
  onToggleMfaMethod,
  onUseMfaFallback,
  password,
  passwordEnabled,
}: {
  code: string;
  email: string;
  loginStep: LoginStep;
  onBack: () => void;
  onCodeChange: (value: string) => void;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onToggleMfaMethod: () => void;
  onUseMfaFallback: () => void;
  password: string;
  passwordEnabled: boolean;
}) {
  return (
    <>
      {passwordEnabled && loginStep.step === "credentials" ? (
        <>
          <div>
            <label className="mb-1 block font-medium text-sm" htmlFor="email">
              Email
            </label>
            <Input
              id="email"
              onChange={(event) => onEmailChange(event.target.value)}
              placeholder="admin@example.com"
              required
              type="email"
              value={email}
            />
          </div>
          <div>
            <label
              className="mb-1 block font-medium text-sm"
              htmlFor="password"
            >
              Password
            </label>
            <Input
              id="password"
              onChange={(event) => onPasswordChange(event.target.value)}
              placeholder="••••••••"
              required
              type="password"
              value={password}
            />
          </div>
        </>
      ) : null}
      {loginStep.step === "mfa" ? (
        <LoginMfaFields
          code={code}
          email={email}
          method={loginStep.method}
          onBack={onBack}
          onCodeChange={onCodeChange}
          onToggleMethod={onToggleMfaMethod}
          totpEnabled={loginStep.totpEnabled}
        />
      ) : null}
      {loginStep.step === "passkey" ? (
        <div className="space-y-3 p-0">
          <div className="relative flex items-center">
            <Button
              aria-label="Back to sign in"
              className="absolute -left-8"
              onClick={onBack}
              size="icon"
              type="button"
              variant="ghost"
            >
              <ArrowLeft02Icon aria-hidden className="size-4" />
            </Button>
            <span className="font-medium text-sm">Passkey</span>
          </div>
          <div className="space-y-3">
            <p className="text-muted-foreground text-sm">
              Approve the passkey prompt to continue.
            </p>
            {loginStep.fallback ? (
              <Button onClick={onUseMfaFallback} type="button" variant="link">
                {loginStep.fallback.totpEnabled
                  ? "Use authenticator instead"
                  : "Use a recovery code"}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

function LoginAlternateSignIns({
  isSubmitting,
  onPasskeyLogin,
  passwordEnabled,
  ssoProviderName,
}: {
  isSubmitting: boolean;
  onPasskeyLogin: () => void;
  passwordEnabled: boolean;
  ssoProviderName: string | null;
}) {
  const [cloudSignIn, setCloudSignIn] = useState(false);

  useEffect(() => {
    const read = () =>
      setCloudSignIn(
        document.documentElement.dataset.desktopCloud !== undefined
      );

    read();
    window.addEventListener("DOMContentLoaded", read);

    return () => window.removeEventListener("DOMContentLoaded", read);
  }, []);

  return (
    <>
      {passwordEnabled ? (
        <>
          <div className="flex items-center gap-3 text-muted-foreground text-xs uppercase">
            <span className="h-px flex-1 bg-border" />
            <span>or</span>
            <span className="h-px flex-1 bg-border" />
          </div>
          <Button
            className="w-full"
            disabled={isSubmitting}
            onClick={onPasskeyLogin}
            type="button"
            variant="outline"
          >
            Sign in with a passkey
          </Button>
        </>
      ) : null}
      {cloudSignIn ? (
        <Button
          className="w-full"
          disabled={isSubmitting}
          onClick={() =>
            window.dispatchEvent(new window.Event("nakama:cloud-sign-in"))
          }
          type="button"
          variant="outline"
        >
          Sign in to Nakama Cloud
        </Button>
      ) : null}
      {ssoProviderName ? (
        <Button
          className="w-full"
          disabled={isSubmitting}
          onClick={() => {
            window.location.assign("/v1/auth/oidc/start");
          }}
          type="button"
          variant="outline"
        >
          Continue with {ssoProviderName}
        </Button>
      ) : null}
    </>
  );
}

function LoginFormActions({
  demoLogin,
  error,
  isSubmitting,
  onAdminSignIn,
  onPasskeyLogin,
  passwordEnabled,
  ssoProviderName,
  step,
}: {
  demoLogin: boolean;
  error: string | null;
  isSubmitting: boolean;
  onAdminSignIn: (() => void) | null;
  onPasskeyLogin: () => void;
  passwordEnabled: boolean;
  ssoProviderName: string | null;
  step: LoginStep["step"];
}) {
  const showSignInOptions = step === "credentials" && !demoLogin;

  return (
    <>
      {error ? (
        <div className="rounded-md bg-red-50 px-3 py-2 text-red-800 text-sm dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      ) : null}
      {passwordEnabled && step !== "passkey" ? (
        <Button className="w-full" disabled={isSubmitting} type="submit">
          {isSubmitting
            ? "Verifying..."
            : step === "mfa"
              ? "Verify"
              : "Sign in"}
        </Button>
      ) : null}
      {showSignInOptions ? (
        <LoginAlternateSignIns
          isSubmitting={isSubmitting}
          onPasskeyLogin={onPasskeyLogin}
          passwordEnabled={passwordEnabled}
          ssoProviderName={ssoProviderName}
        />
      ) : null}
      {showSignInOptions && passwordEnabled ? (
        <Link
          className="block text-center font-medium text-primary text-sm hover:underline"
          to="/reset-password"
        >
          Forgot password?
        </Link>
      ) : null}
      {showSignInOptions && onAdminSignIn ? (
        <button
          className="block w-full text-center text-muted-foreground text-sm hover:underline"
          onClick={onAdminSignIn}
          type="button"
        >
          Admin sign in
        </button>
      ) : null}
    </>
  );
}

export function LoginPage() {
  const demoLogin = isDemoLoginHost();
  const [email, setEmail] = useState(demoLogin ? DEMO_LOGIN_EMAIL : "");

  const [password, setPassword] = useState(
    demoLogin ? DEMO_LOGIN_PASSWORD : ""
  );

  // One code field: only one of authenticator or backup code shows at a time.
  const [code, setCode] = useState("");
  const [loginStep, setLoginStep] = useState<LoginStep>(CREDENTIALS);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // SSO-only installs keep the first account on passwords as the break-glass
  // for a provider outage; the server allows it, so the form must too.
  const [adminSignIn, setAdminSignIn] = useState(false);
  // Back starts a new attempt, so a passkey flow still in flight stops.
  const passkeyAttempt = useRef(0);
  const { login, isAuthenticated } = useAuth();
  const { health } = useAppContext();
  const { resolvedTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();

  const from =
    location.state instanceof Object && "from" in location.state
      ? String(location.state.from)
      : undefined;

  async function beginPasskeyLogin() {
    const attempt = ++passkeyAttempt.current;
    setError(null);

    try {
      const result = await client.getPasskeyLoginOptions();

      if (attempt !== passkeyAttempt.current) {
        return;
      }

      const credential = await getPasskey(result.options);

      if (attempt !== passkeyAttempt.current) {
        return;
      }

      const response = await login("", "", {
        passkey: credential,
        passkeyChallenge: result.challenge,
      });

      if (response.mfaRequired && !response.mfaEnrolled) {
        navigate("/settings/preferences?mfa=required", { replace: true });
      } else {
        navigate(resolvePostAuthPath(from), { replace: true });
      }
    } catch (err) {
      if (attempt !== passkeyAttempt.current) {
        return;
      }

      setError(
        err instanceof Error ? err.message : "Passkey verification failed."
      );
    }
  }

  async function handlePasskeyLogin() {
    setLoginStep({ fallback: null, step: "passkey" });
    setIsSubmitting(true);

    try {
      await beginPasskeyLogin();
    } finally {
      setIsSubmitting(false);
    }
  }

  function stopPasskey() {
    passkeyAttempt.current += 1;
    cancelPasskey();
  }

  function backToCredentials() {
    stopPasskey();
    setLoginStep(CREDENTIALS);
    setCode("");
    setError(null);
  }

  if (isAuthenticated && !isSubmitting) {
    return <Navigate replace to={resolvePostAuthPath(from)} />;
  }

  if (health?.userConfigured === false) {
    return <Navigate replace to={SETUP_PATH} />;
  }

  // Missing fields on an older server keep the password form; the server
  // refuses to start with SSO enabled but password login impossible.
  const passwordEnabled = adminSignIn || health?.passwordLoginEnabled !== false;

  const ssoProviderName =
    health?.oidcConfigured === true ? (health.oidcProviderName ?? "SSO") : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const method = loginStep.step === "mfa" ? loginStep.method : null;
    const trimmedCode = code.trim() || undefined;

    // With no code, a passkey account gets the passkey prompt again.
    if (method && !trimmedCode) {
      setError(
        method === "backup"
          ? "Enter a backup code."
          : "Authentication code required."
      );

      return;
    }

    setError(null);
    setIsSubmitting(true);

    try {
      const response = await login(email, password, {
        backupCode: method === "backup" ? trimmedCode : undefined,
        mfaCode: method === "totp" ? trimmedCode : undefined,
      });

      if (response.mfaRequired && !response.mfaEnrolled) {
        navigate("/settings/preferences?mfa=required", { replace: true });
      } else {
        navigate(resolvePostAuthPath(from), { replace: true });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Login failed";

      if (
        err instanceof NakamaApiError &&
        err.message === "Passkey verification required."
      ) {
        // The password was right, so a code can replace the passkey even if
        // the passkey options do not load.
        setLoginStep({
          fallback: { totpEnabled: err.totpEnabled === true },
          step: "passkey",
        });
        await beginPasskeyLogin();

        return;
      }

      if (
        err instanceof NakamaApiError &&
        err.message === "MFA verification required."
      ) {
        setLoginStep((current) =>
          current.step === "mfa"
            ? current
            : { method: "totp", step: "mfa", totpEnabled: true }
        );
      }

      let shown = message;

      if (message === "MFA verification required.") {
        shown = trimmedCode
          ? "Authentication code is invalid."
          : "Authentication code required.";
      }

      setError(shown);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex h-svh items-center justify-center bg-background px-4 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="w-full max-w-sm space-y-6">
        <LoginHeader
          demoLogin={demoLogin}
          resolvedTheme={resolvedTheme}
          verifying={loginStep.step !== "credentials"}
        />
        <form className="space-y-4" onSubmit={handleSubmit}>
          <LoginFormFields
            code={code}
            email={email}
            loginStep={loginStep}
            onBack={backToCredentials}
            onCodeChange={setCode}
            onEmailChange={setEmail}
            onPasswordChange={setPassword}
            onToggleMfaMethod={() => {
              setLoginStep((current) =>
                current.step === "mfa"
                  ? {
                      ...current,
                      method: current.method === "totp" ? "backup" : "totp",
                    }
                  : current
              );
              setCode("");
            }}
            onUseMfaFallback={() => {
              if (loginStep.step !== "passkey" || !loginStep.fallback) {
                return;
              }

              const { totpEnabled } = loginStep.fallback;
              stopPasskey();
              setLoginStep({
                method: totpEnabled ? "totp" : "backup",
                step: "mfa",
                totpEnabled,
              });
              setCode("");
              setError(null);
            }}
            password={password}
            passwordEnabled={passwordEnabled}
          />
          <LoginFormActions
            demoLogin={demoLogin}
            error={error}
            isSubmitting={isSubmitting}
            onAdminSignIn={passwordEnabled ? null : () => setAdminSignIn(true)}
            onPasskeyLogin={() => void handlePasskeyLogin()}
            passwordEnabled={passwordEnabled}
            ssoProviderName={ssoProviderName}
            step={loginStep.step}
          />
        </form>
      </div>
    </div>
  );
}
