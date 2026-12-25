import type { PasskeyCredentialResponse } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import { Card, CardContent } from "@nakama/ui/card";
import {
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Input } from "@nakama/ui/input";
import { toast } from "@nakama/ui/toast";
import { QRCodeSVG } from "qrcode.react";
import { useEffect, useState } from "react";
import { MfaCodeInput } from "@/components/MfaCodeInput";
import { useAuth } from "@/context/use-auth";
import { client, formatError } from "@/lib/client";
import { createPasskey, getPasskey } from "@/lib/passkey";

type BackupCodeMethod = "mfa" | "passkey";

type DisableMethod = "totp" | "backup";

/** The one dialog that is open, with the inputs that belong to it. */
type MfaDialog =
  | { kind: "disable-confirm" }
  | { kind: "disable-verify"; method: DisableMethod; code: string }
  | { kind: "add-passkey"; code: string }
  | { kind: "disable-passkey"; backupCode: string }
  | { kind: "backup-codes"; method: BackupCodeMethod; input: string };

type SetMfaDialog = (
  update: (current: MfaDialog | null) => MfaDialog | null
) => void;

/** Authenticator enrollment: the QR code URI and the code typed to verify it. */
type TotpSetup = { uri: string; code: string };

type MfaUser = ReturnType<typeof useAuth>["user"];

/** Asks the browser for this account's passkey. */
async function provePasskey() {
  const result = await client.getPasskeyLoginOptions();

  return {
    passkey: await getPasskey(result.options),
    passkeyChallenge: result.challenge,
  };
}

function MfaSettingsContent({
  actions,
  state,
}: {
  actions: {
    cancelTotpSetup: () => void;
    openBackupCodeDialog: () => void;
    openDialog: (dialog: MfaDialog) => void;
    setTotpCode: (value: string) => void;
    startPasskey: () => void;
    startTotp: () => void;
    verifyTotp: () => void;
  };
  state: {
    backupCodes: string[];
    busy: boolean;
    error: string | null;
    totpSetup: TotpSetup | null;
    user: MfaUser;
  };
}) {
  const {
    cancelTotpSetup,
    openBackupCodeDialog,
    openDialog,
    setTotpCode,
    startPasskey,
    startTotp,
    verifyTotp,
  } = actions;

  const { backupCodes, busy, error, totpSetup, user } = state;

  return (
    <CardContent className="p-0">
      <div className="border-border dark:border-border/40 border-b px-4 py-3">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="font-medium text-foreground text-sm">
              Multi-factor authentication
            </p>
            <p className="text-muted-foreground text-xs">
              Choose a passkey or authenticator app to protect this account.
            </p>
          </div>
          <span className="shrink-0 text-muted-foreground text-xs">
            {user?.passkeyEnabled || user?.mfaEnabled
              ? "Enabled"
              : "Not enrolled"}
          </span>
        </div>
      </div>
      <div className="border-border dark:border-border/40 border-b px-4 py-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="font-medium text-sm">Passkey</p>
            <p className="text-muted-foreground text-xs">
              Use iCloud Keychain or another security key as your MFA method.
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-2">
            {user?.passkeyEnabled ? (
              <Button
                disabled={busy}
                onClick={() =>
                  openDialog({ backupCode: "", kind: "disable-passkey" })
                }
                type="button"
                variant="outline"
              >
                Disable passkey
              </Button>
            ) : (
              <Button
                disabled={busy}
                onClick={() =>
                  user?.mfaEnabled
                    ? openDialog({ code: "", kind: "add-passkey" })
                    : startPasskey()
                }
                type="button"
              >
                Add passkey
              </Button>
            )}
          </div>
        </div>
      </div>
      <div className="space-y-4 px-4 py-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="font-medium text-sm">Authenticator app</p>
            <p className="text-muted-foreground text-xs">
              Use an authenticator app to generate verification codes.
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-2">
            {!totpSetup &&
              (user?.mfaEnabled ? (
                <Button
                  disabled={busy}
                  onClick={() => openDialog({ kind: "disable-confirm" })}
                  type="button"
                  variant="outline"
                >
                  Disable authenticator
                </Button>
              ) : (
                <Button disabled={busy} onClick={startTotp} type="button">
                  Add authenticator
                </Button>
              ))}
          </div>
        </div>
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        {totpSetup ? (
          <div className="space-y-3">
            <p className="font-medium text-sm">
              Scan with your authenticator app
            </p>
            <div className="flex flex-col items-center gap-2 p-2">
              <span className="rounded-full bg-zinc-800 px-3 py-1 font-semibold text-[10px] text-white uppercase tracking-wider">
                Scan me
              </span>
              <div className="rounded-2xl border-4 border-zinc-800 bg-white p-3 shadow-[0_4px_0_#27272a]">
                <QRCodeSVG
                  aria-label="Authenticator QR code"
                  bgColor="#ffffff"
                  fgColor="#27272a"
                  size={180}
                  value={totpSetup.uri}
                />
              </div>
            </div>
            <label className="block font-medium text-sm" htmlFor="mfa-code">
              Enter the 6-digit code
            </label>
            <MfaCodeInput
              id="mfa-code"
              onChange={setTotpCode}
              value={totpSetup.code}
            />
          </div>
        ) : null}
        {totpSetup ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              disabled={busy || totpSetup.code.trim().length < 6}
              onClick={verifyTotp}
              type="button"
            >
              Verify and enable
            </Button>
            <Button
              disabled={busy}
              onClick={cancelTotpSetup}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
          </div>
        ) : null}
        <div className="flex items-start justify-between gap-4 border-border dark:border-border/40 border-t pt-4">
          <div>
            <p className="font-medium text-sm">Backup codes</p>
            <p className="text-muted-foreground text-xs">
              Codes are shown only when generated. Regenerate them if you no
              longer have them.
            </p>
          </div>
          <Button
            disabled={busy || !(user?.passkeyEnabled || user?.mfaEnabled)}
            onClick={openBackupCodeDialog}
            type="button"
            variant="outline"
          >
            {user?.backupCodesEnabled ? "Regenerate codes" : "Generate codes"}
          </Button>
        </div>
        {backupCodes.length > 0 ? (
          <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-700 dark:bg-amber-950/30">
            <p className="font-medium text-sm">Backup codes</p>
            <p className="text-muted-foreground text-xs">
              Each code works once. Save them before leaving this page.
            </p>
            <code className="grid grid-cols-2 gap-1 font-mono text-sm sm:grid-cols-5">
              {backupCodes.map((backupCode) => (
                <span key={backupCode}>{backupCode}</span>
              ))}
            </code>
          </div>
        ) : null}
      </div>
    </CardContent>
  );
}

function DisableMfaDialogs({
  busy,
  closeDialog,
  dialog,
  disableMfa,
  error,
  setDialog,
  setError,
}: {
  busy: boolean;
  closeDialog: () => void;
  dialog: MfaDialog | null;
  disableMfa: () => Promise<void>;
  error: string | null;
  setDialog: SetMfaDialog;
  setError: (value: string | null) => void;
}) {
  const verify = dialog?.kind === "disable-verify" ? dialog : null;
  const method = verify?.method ?? "totp";
  const code = verify?.code ?? "";

  const setCode = (value: string) =>
    setDialog((current) =>
      current?.kind === "disable-verify" ? { ...current, code: value } : current
    );

  return (
    <>
      {dialog?.kind === "disable-confirm" ? (
        <ConfirmDialog
          confirmLabel="Continue"
          description="Disabling multi-factor authentication removes the extra sign-in protection from this account. You will need to set it up again before using an authenticator. Continue?"
          // ConfirmDialog closes itself after onConfirm: by then the verify
          // dialog is open and must stay open.
          onClose={() =>
            setDialog((current) =>
              current?.kind === "disable-confirm" ? null : current
            )
          }
          onConfirm={async () => {
            setError(null);
            setDialog(() => ({
              code: "",
              kind: "disable-verify",
              method: "totp",
            }));
          }}
          title="Disable multi-factor authentication?"
        />
      ) : null}
      <Dialog
        onOpenChange={(open) => {
          if (!(open || busy)) {
            closeDialog();
          }
        }}
        open={verify !== null}
      >
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>Verify your identity</DialogTitle>
            <DialogDescription>
              {method === "totp"
                ? "Enter the 6-digit code from your authenticator app to confirm disabling multi-factor authentication."
                : "Enter an unused backup code to confirm disabling multi-factor authentication. The code will be consumed if it is valid."}
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          {method === "totp" ? (
            <>
              <label
                className="block font-medium text-sm"
                htmlFor="disable-mfa-code"
              >
                Authenticator code
              </label>
              <MfaCodeInput
                id="disable-mfa-code"
                onChange={setCode}
                value={code}
              />
            </>
          ) : (
            <>
              <label
                className="block font-medium text-sm"
                htmlFor="disable-mfa-backup-code"
              >
                Backup code
              </label>
              <Input
                autoComplete="off"
                id="disable-mfa-backup-code"
                onChange={(event) => setCode(event.target.value)}
                placeholder="Enter a backup code"
                value={code}
              />
            </>
          )}
          <Button
            className="w-fit px-0"
            disabled={busy}
            onClick={() => {
              setDialog((current) =>
                current?.kind === "disable-verify"
                  ? {
                      ...current,
                      code: "",
                      method: current.method === "totp" ? "backup" : "totp",
                    }
                  : current
              );
              setError(null);
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            {method === "totp"
              ? "Use a backup code instead"
              : "Use an authenticator code instead"}
          </Button>
          <DialogFooter>
            <Button
              disabled={busy}
              onClick={closeDialog}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={
                busy ||
                (method === "totp"
                  ? code.trim().length < 6
                  : code.trim().length === 0)
              }
              onClick={() => void disableMfa()}
              type="button"
              variant="destructive"
            >
              Disable MFA
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function BackupCodesDialog({
  busy,
  closeDialog,
  dialog,
  error,
  generateBackupCodes,
  setDialog,
  setError,
  user,
}: {
  busy: boolean;
  closeDialog: () => void;
  dialog: MfaDialog | null;
  error: string | null;
  generateBackupCodes: () => Promise<void>;
  setDialog: SetMfaDialog;
  setError: (value: string | null) => void;
  user: MfaUser;
}) {
  const backupCodes = dialog?.kind === "backup-codes" ? dialog : null;
  const backupCodeMethod = backupCodes?.method ?? "passkey";
  const backupCodeInput = backupCodes?.input ?? "";

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!(open || busy)) {
          closeDialog();
        }
      }}
      open={backupCodes !== null}
    >
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {user?.backupCodesEnabled
              ? "Regenerate backup codes?"
              : "Generate backup codes"}
          </DialogTitle>
          <DialogDescription>
            Regenerating codes invalidates every existing backup code.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        {backupCodeMethod === "passkey" ? (
          <p className="text-muted-foreground text-sm">
            Approve your passkey to continue.
          </p>
        ) : (
          <>
            <label
              className="block font-medium text-sm"
              htmlFor="backup-mfa-code"
            >
              Authenticator code
            </label>
            <MfaCodeInput
              id="backup-mfa-code"
              onChange={(input) =>
                setDialog((current) =>
                  current?.kind === "backup-codes"
                    ? { ...current, input }
                    : current
                )
              }
              value={backupCodeInput}
            />
          </>
        )}
        {user?.passkeyEnabled && user.mfaEnabled ? (
          <Button
            className="w-fit px-0"
            disabled={busy}
            onClick={() => {
              setDialog((current) =>
                current?.kind === "backup-codes"
                  ? {
                      ...current,
                      input: "",
                      method: current.method === "passkey" ? "mfa" : "passkey",
                    }
                  : current
              );
              setError(null);
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            {backupCodeMethod === "passkey"
              ? "Use authenticator code instead"
              : "Use passkey instead"}
          </Button>
        ) : null}
        <DialogFooter>
          <Button
            disabled={busy}
            onClick={closeDialog}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
          <Button
            disabled={
              busy ||
              (backupCodeMethod !== "passkey" &&
                backupCodeInput.trim().length === 0)
            }
            onClick={() => void generateBackupCodes()}
            type="button"
          >
            Generate codes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MfaActionDialogs({
  actions,
  state,
}: {
  actions: {
    closeDialog: () => void;
    disableMfa: () => Promise<void>;
    disablePasskeyWithBackupCode: () => Promise<void>;
    disablePasskeyWithPasskey: () => Promise<void>;
    generateBackupCodes: () => Promise<void>;
    setDialog: SetMfaDialog;
    setError: (value: string | null) => void;
    startPasskey: () => Promise<void>;
  };
  state: {
    busy: boolean;
    dialog: MfaDialog | null;
    error: string | null;
    user: MfaUser;
  };
}) {
  const {
    closeDialog,
    disableMfa,
    disablePasskeyWithBackupCode,
    disablePasskeyWithPasskey,
    generateBackupCodes,
    setDialog,
    setError,
    startPasskey,
  } = actions;

  const { busy, dialog, error, user } = state;
  const disablePasskey = dialog?.kind === "disable-passkey" ? dialog : null;
  const disablePasskeyBackupCode = disablePasskey?.backupCode ?? "";
  const addPasskey = dialog?.kind === "add-passkey" ? dialog : null;
  const addPasskeyCode = addPasskey?.code ?? "";

  const closeUnlessBusy = (open: boolean) => {
    if (!(open || busy)) {
      closeDialog();
    }
  };

  return (
    <>
      <DisableMfaDialogs
        busy={busy}
        closeDialog={closeDialog}
        dialog={dialog}
        disableMfa={disableMfa}
        error={error}
        setDialog={setDialog}
        setError={setError}
      />
      <Dialog onOpenChange={closeUnlessBusy} open={addPasskey !== null}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>Add passkey</DialogTitle>
          </DialogHeader>
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          <label
            className="block font-medium text-sm"
            htmlFor="add-passkey-code"
          >
            Authenticator code
          </label>
          <MfaCodeInput
            id="add-passkey-code"
            onChange={(code) =>
              setDialog((current) =>
                current?.kind === "add-passkey" ? { ...current, code } : current
              )
            }
            value={addPasskeyCode}
          />
          <DialogFooter>
            <Button
              disabled={busy}
              onClick={closeDialog}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={busy || addPasskeyCode.trim().length < 6}
              onClick={() => void startPasskey()}
              type="button"
            >
              Continue
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog onOpenChange={closeUnlessBusy} open={disablePasskey !== null}>
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>Disable passkey?</DialogTitle>
            <DialogDescription>
              Confirm with your passkey or an unused backup code.
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          <Button
            disabled={busy}
            onClick={() => void disablePasskeyWithPasskey()}
            type="button"
            variant="outline"
          >
            Use passkey
          </Button>
          <div className="space-y-2">
            <label
              className="block font-medium text-sm"
              htmlFor="disable-passkey-backup-code"
            >
              Backup code
            </label>
            <Input
              autoComplete="off"
              id="disable-passkey-backup-code"
              onChange={(event) => {
                const backupCode = event.target.value;
                setDialog((current) =>
                  current?.kind === "disable-passkey"
                    ? { ...current, backupCode }
                    : current
                );
              }}
              placeholder="Enter a backup code"
              value={disablePasskeyBackupCode}
            />
          </div>
          <DialogFooter>
            <Button
              disabled={busy}
              onClick={closeDialog}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={busy || disablePasskeyBackupCode.trim().length === 0}
              onClick={() => void disablePasskeyWithBackupCode()}
              type="button"
              variant="destructive"
            >
              Disable passkey
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <BackupCodesDialog
        busy={busy}
        closeDialog={closeDialog}
        dialog={dialog}
        error={error}
        generateBackupCodes={generateBackupCodes}
        setDialog={setDialog}
        setError={setError}
        user={user}
      />
    </>
  );
}

export function MfaSettingsCard() {
  const { user, refreshSession } = useAuth();
  const [totpSetup, setTotpSetup] = useState<TotpSetup | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState(false);
  const [dialog, setDialog] = useState<MfaDialog | null>(null);

  useEffect(() => {
    client
      .getMfaPolicy()
      .then((policy) => setAvailable(policy.enabled))
      .catch(() => setAvailable(false));
  }, []);

  function openDialog(next: MfaDialog) {
    setError(null);
    setDialog(next);
  }

  function closeDialog() {
    setDialog(null);
    setError(null);
  }

  function openBackupCodeDialog() {
    if (!(user?.passkeyEnabled || user?.mfaEnabled)) {
      return;
    }

    openDialog({
      input: "",
      kind: "backup-codes",
      method: user.passkeyEnabled ? "passkey" : "mfa",
    });
  }

  async function generateBackupCodes() {
    if (dialog?.kind !== "backup-codes") {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      let input:
        | { mfaCode: string }
        | {
            passkey: PasskeyCredentialResponse;
            passkeyChallenge: string;
          };

      if (dialog.method === "passkey") {
        if (!user?.email) {
          return;
        }

        input = await provePasskey();
      } else {
        input = { mfaCode: dialog.input.trim() };
      }

      const result = await client.generateBackupCodes(input);
      setBackupCodes(result.backupCodes);
      setDialog(null);
      await refreshSession();
      toast("Backup codes generated. Save them now.");
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  async function startPasskey() {
    setBusy(true);
    setError(null);

    try {
      const result = await client.startPasskey(
        dialog?.kind === "add-passkey" ? { mfaCode: dialog.code.trim() } : {}
      );

      const credential = await createPasskey(result.options);

      const verification = await client.verifyPasskey(
        result.challenge,
        credential
      );

      if (verification.backupCodes.length > 0) {
        setBackupCodes(verification.backupCodes);
      }

      // The server drops a pending authenticator when a passkey is added.
      setTotpSetup(null);
      setDialog(null);
      await refreshSession();
      toast(
        verification.backupCodes.length > 0
          ? "Passkey enabled. Save these backup codes now."
          : "Passkey enabled. Existing backup codes were kept."
      );
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  async function disablePasskeyWithPasskey() {
    setBusy(true);
    setError(null);

    try {
      const result = await client.getPasskeyLoginOptions();
      const credential = await getPasskey(result.options);
      await client.disablePasskey({
        challenge: result.challenge,
        credential,
      });
      await refreshSession();
      setDialog(null);
      toast("Passkey disabled.");
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  async function disablePasskeyWithBackupCode() {
    if (dialog?.kind !== "disable-passkey") {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await client.disablePasskey({
        backupCode: dialog.backupCode.trim(),
      });
      await refreshSession();
      setDialog(null);
      toast("Passkey disabled.");
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  if (!available) {
    return null;
  }

  async function startTotp() {
    setBusy(true);
    setError(null);

    try {
      const result = await client.startTotp(
        user?.passkeyEnabled ? await provePasskey() : {}
      );

      setTotpSetup({ code: "", uri: result.uri });
      setBackupCodes([]);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  async function verifyTotp() {
    if (!totpSetup) {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      const result = await client.verifyTotp(totpSetup.code.trim());
      setBackupCodes(result.backupCodes);
      setTotpSetup(null);
      await refreshSession();
      toast(
        result.backupCodes.length > 0
          ? "Authenticator enabled. Save these backup codes now."
          : "Authenticator enabled."
      );
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  async function disableMfa() {
    if (dialog?.kind !== "disable-verify") {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await client.disableMfa(
        dialog.method === "totp"
          ? { code: dialog.code.trim() }
          : { backupCode: dialog.code.trim() }
      );
      setBackupCodes([]);
      setDialog(null);
      await refreshSession();
      toast("Authenticator disabled.");
    } catch (err) {
      setError(formatError(err));
    } finally {
      setBusy(false);
    }
  }

  function cancelTotpSetup() {
    setTotpSetup(null);
    setError(null);
  }

  return (
    <Card className="w-full overflow-hidden border-border dark:border-border/40 dark:bg-sidebar shadow-none">
      <MfaSettingsContent
        actions={{
          cancelTotpSetup,
          openBackupCodeDialog,
          openDialog,
          setTotpCode: (code) =>
            setTotpSetup((current) => (current ? { ...current, code } : null)),
          startPasskey,
          startTotp,
          verifyTotp,
        }}
        state={{ backupCodes, busy, error, totpSetup, user }}
      />
      <MfaActionDialogs
        actions={{
          closeDialog,
          disableMfa,
          disablePasskeyWithBackupCode,
          disablePasskeyWithPasskey,
          generateBackupCodes,
          setDialog,
          setError,
          startPasskey,
        }}
        state={{ busy, dialog, error, user }}
      />
    </Card>
  );
}
