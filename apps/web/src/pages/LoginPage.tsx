import { NakamaApiError } from "@nakama/core/api-error";
import {
  DEMO_LOGIN_EMAIL,
  DEMO_LOGIN_HOST,
  DEMO_LOGIN_PASSWORD,
} from "@nakama/core/demo-login";
import { Button } from "@nakama/ui/button";
import { Input } from "@nakama/ui/input";
import { cn } from "@nakama/ui/utils";
import {
  AlertCircleIcon,
  ArrowLeft02Icon,
  ViewIcon,
  ViewOffSlashIcon,
} from "hugeicons-react";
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

/** Beside the label, and at the top of the page on a phone. */
const BACK_BUTTON_CLASS =
  "absolute -left-8 max-sm:top-[calc(0.375rem+env(safe-area-inset-top))] max-sm:left-4 max-sm:size-12 max-sm:rounded-full max-sm:bg-background";

/** The full-width buttons, which are tall pills on a phone. */
const CODE_LABEL_CLASS =
  "mb-1 block font-medium text-sm max-sm:mb-5 max-sm:px-3 max-sm:font-normal max-sm:text-base";

const PILL_BUTTON_CLASS =
  "w-full max-sm:h-13.5 max-sm:rounded-full max-sm:font-semibold max-sm:text-[17px]";

const PLAIN_PILL_CLASS =
  "max-sm:border-transparent max-sm:bg-background max-sm:text-foreground max-sm:no-underline";

const FIELD_ROW_CLASS = "max-sm:flex max-sm:h-13.5 max-sm:items-center";

const FIELD_LABEL_CLASS =
  "mb-1 block font-medium text-sm max-sm:mb-0 max-sm:w-23 max-sm:shrink-0 max-sm:font-normal max-sm:text-base max-sm:text-muted-foreground";

const FIELD_INPUT_CLASS =
  "max-sm:h-full max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent max-sm:px-0 max-sm:focus-visible:ring-0 dark:max-sm:bg-transparent";

const CREDENTIALS: LoginStep = { step: "credentials" };

function LoginMfaFields({
  code,
  email,
  invalid,
  method,
  onBack,
  onCodeChange,
  onToggleMethod,
  totpEnabled,
}: {
  code: string;
  email: string;
  invalid: boolean;
  method: MfaMethod;
  onBack: () => void;
  onCodeChange: (value: string) => void;
  onToggleMethod: () => void;
  totpEnabled: boolean;
}) {
  const useBackupCode = method === "backup";

  return (
    <div className="space-y-3 p-0 max-sm:contents">
      <div className="relative flex items-center max-sm:static">
        <Button
          aria-label="Back to sign in"
          className={BACK_BUTTON_CLASS}
          onClick={onBack}
          size="icon"
          type="button"
          variant="ghost"
        >
          <ArrowLeft02Icon aria-hidden className="size-4 max-sm:size-5.5" />
        </Button>
        <span className="font-medium text-sm max-sm:hidden">
          {email ? "Email" : "Sign in"}
        </span>
      </div>
      {email ? (
        <p className="text-muted-foreground text-sm max-sm:hidden">{email}</p>
      ) : null}
      {useBackupCode ? (
        <div>
          <label className={CODE_LABEL_CLASS} htmlFor="login-backup-code">
            Backup code
          </label>
          <Input
            className="max-sm:h-13.5 max-sm:rounded-2xl max-sm:border-transparent max-sm:bg-background max-sm:px-4.5"
            id="login-backup-code"
            onChange={(event) => onCodeChange(event.target.value)}
            placeholder="Enter a backup code"
            value={code}
          />
        </div>
      ) : (
        <div>
          <label className={CODE_LABEL_CLASS} htmlFor="login-mfa-code">
            Authentication code
          </label>
          <MfaCodeInput
            id="login-mfa-code"
            invalid={invalid}
            onChange={onCodeChange}
            phoneCells
            value={code}
          />
        </div>
      )}
      {totpEnabled ? (
        <Button
          className={cn(
            PLAIN_PILL_CLASS,
            "max-sm:order-last max-sm:h-13.5 max-sm:rounded-full max-sm:font-semibold max-sm:text-[17px]"
          )}
          onClick={onToggleMethod}
          type="button"
          variant="link"
        >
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
    <div className="flex flex-col items-center text-center max-sm:items-start max-sm:text-left">
      <img
        alt="Nakama"
        className="mb-4 size-14 rounded-xl max-sm:hidden"
        src={markLogoSrc(resolvedTheme)}
      />
      <h1 className="font-semibold text-xl tracking-tight max-sm:px-3 max-sm:text-3xl">
        {verifying ? "Verify your identity" : "Sign in to Nakama"}
      </h1>
      {verifying || demoLogin ? null : (
        <p className="text-muted-foreground text-sm max-sm:hidden">
          Enter your credentials to access your account.
        </p>
      )}
      {demoLogin && !verifying ? (
        <div className="space-y-2 rounded-md border bg-muted/40 px-3 py-3 text-sm max-sm:mx-3 max-sm:mt-2 max-sm:self-stretch">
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
  invalid,
  loginStep,
  onBack,
  onCodeChange,
  onEmailChange,
  onPasswordChange,
  onToggleMfaMethod,
  onUseMfaFallback,
  password,
}: {
  code: string;
  email: string;
  invalid: boolean;
  loginStep: LoginStep;
  onBack: () => void;
  onCodeChange: (value: string) => void;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onToggleMfaMethod: () => void;
  onUseMfaFallback: () => void;
  password: string;
}) {
  const [showPassword, setShowPassword] = useState(false);

  return (
    <>
      {loginStep.step === "credentials" ? (
        <div className="space-y-4 max-sm:space-y-0 max-sm:divide-y max-sm:rounded-3xl max-sm:bg-background max-sm:px-4.5">
          <div className={FIELD_ROW_CLASS}>
            <label className={FIELD_LABEL_CLASS} htmlFor="email">
              Email
            </label>
            <Input
              className={FIELD_INPUT_CLASS}
              id="email"
              onChange={(event) => onEmailChange(event.target.value)}
              placeholder="admin@example.com"
              required
              type="email"
              value={email}
            />
          </div>
          <div className={FIELD_ROW_CLASS}>
            <label className={FIELD_LABEL_CLASS} htmlFor="password">
              Password
            </label>
            <Input
              className={FIELD_INPUT_CLASS}
              id="password"
              onChange={(event) => onPasswordChange(event.target.value)}
              placeholder="••••••••"
              required
              type={showPassword ? "text" : "password"}
              value={password}
            />
            <Button
              aria-label="Show password"
              aria-pressed={showPassword}
              className="-mr-2.5 size-11 shrink-0 rounded-full text-muted-foreground sm:hidden"
              onClick={() => setShowPassword(!showPassword)}
              type="button"
              variant="ghost"
            >
              {showPassword ? (
                <ViewOffSlashIcon aria-hidden className="size-5" />
              ) : (
                <ViewIcon aria-hidden className="size-5" />
              )}
            </Button>
          </div>
        </div>
      ) : null}
      {loginStep.step === "mfa" ? (
        <LoginMfaFields
          code={code}
          email={email}
          invalid={invalid}
          method={loginStep.method}
          onBack={onBack}
          onCodeChange={onCodeChange}
          onToggleMethod={onToggleMfaMethod}
          totpEnabled={loginStep.totpEnabled}
        />
      ) : null}
      {loginStep.step === "passkey" ? (
        <div className="space-y-3 p-0 max-sm:px-3">
          <div className="relative flex items-center max-sm:static">
            <Button
              aria-label="Back to sign in"
              className={BACK_BUTTON_CLASS}
              onClick={onBack}
              size="icon"
              type="button"
              variant="ghost"
            >
              <ArrowLeft02Icon aria-hidden className="size-4 max-sm:size-5.5" />
            </Button>
            <span className="font-medium text-sm max-sm:hidden">Passkey</span>
          </div>
          <div className="space-y-3">
            <p className="text-muted-foreground text-sm max-sm:text-base max-sm:text-foreground">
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

function LoginFormActions({
  demoLogin,
  error,
  isSubmitting,
  onPasskeyLogin,
  step,
}: {
  demoLogin: boolean;
  error: string | null;
  isSubmitting: boolean;
  onPasskeyLogin: () => void;
  step: LoginStep["step"];
}) {
  const showSignInOptions = step === "credentials" && !demoLogin;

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
      {error ? (
        <div className="flex items-center gap-2 rounded-md bg-red-50 px-3 py-2 text-red-800 text-sm max-sm:min-h-11 max-sm:bg-transparent max-sm:font-medium max-sm:text-base max-sm:text-destructive dark:bg-red-950/30 dark:text-red-200 dark:max-sm:bg-transparent">
          <AlertCircleIcon aria-hidden className="size-5 shrink-0 sm:hidden" />
          {error}
        </div>
      ) : null}
      {step === "passkey" ? null : (
        <Button
          className={cn(PILL_BUTTON_CLASS, "max-sm:mt-1")}
          disabled={isSubmitting}
          type="submit"
        >
          {isSubmitting
            ? "Verifying..."
            : step === "mfa"
              ? "Verify"
              : "Sign in"}
        </Button>
      )}
      {showSignInOptions ? (
        <>
          <div className="flex items-center gap-3 text-muted-foreground text-xs uppercase max-sm:hidden">
            <span className="h-px flex-1 bg-border" />
            <span>or</span>
            <span className="h-px flex-1 bg-border" />
          </div>
          <Button
            className={cn(PILL_BUTTON_CLASS, PLAIN_PILL_CLASS)}
            disabled={isSubmitting}
            onClick={onPasskeyLogin}
            type="button"
            variant="outline"
          >
            Sign in with a passkey
          </Button>
          {cloudSignIn ? (
            <Button
              className={cn(PILL_BUTTON_CLASS, PLAIN_PILL_CLASS)}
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
        </>
      ) : null}
      {showSignInOptions ? (
        <Link
          className="block text-center font-medium text-primary text-sm hover:underline max-sm:py-2.5 max-sm:text-base"
          to="/reset-password"
        >
          Forgot password?
        </Link>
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

  const credentials = loginStep.step === "credentials";

  return (
    <div
      className={cn(
        "relative flex h-svh items-center justify-center bg-background px-4 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]",
        "max-sm:flex-col max-sm:justify-start max-sm:overflow-y-auto max-sm:bg-nav-ground max-sm:px-0",
        // The first step has the picture up to the top edge; the next ones
        // have room for the back button there.
        credentials
          ? "max-sm:pt-0"
          : "max-sm:pt-[calc(5.125rem+env(safe-area-inset-top))]"
      )}
    >
      {credentials ? (
        // The picture is on white, so the card is white in the dark theme too.
        <div
          aria-hidden
          className="min-h-40 w-full flex-1 rounded-b-[2.5rem] bg-[url(/sign-in-mascot.webp)] bg-white bg-bottom bg-contain bg-no-repeat shadow-[0_6px_30px_rgb(0_0_0/14%)] sm:hidden"
        />
      ) : null}
      <div className="w-full max-w-sm space-y-6 max-sm:max-w-none max-sm:shrink-0 max-sm:space-y-4 max-sm:px-3 max-sm:pt-5.5 max-sm:pb-3">
        <LoginHeader
          demoLogin={demoLogin}
          resolvedTheme={resolvedTheme}
          verifying={!credentials}
        />
        <form
          className="space-y-4 max-sm:flex max-sm:flex-col max-sm:gap-2 max-sm:space-y-0"
          onSubmit={handleSubmit}
        >
          <LoginFormFields
            code={code}
            email={email}
            invalid={error !== null && code !== ""}
            loginStep={loginStep}
            onBack={backToCredentials}
            onCodeChange={(next) => {
              setCode(next);
              setError(null);
            }}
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
          />
          <LoginFormActions
            demoLogin={demoLogin}
            error={error}
            isSubmitting={isSubmitting}
            onPasskeyLogin={() => void handlePasskeyLogin()}
            step={loginStep.step}
          />
        </form>
      </div>
    </div>
  );
}
