import { Button } from "@nakama/ui/button";
import { Input } from "@nakama/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@nakama/ui/input-group";
import {
  ArrowRight01Icon,
  Upload04Icon,
  ViewIcon,
  ViewOffIcon,
} from "hugeicons-react";
import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { SetupStepBackupImport } from "@/components/setup-wizard/SetupStepBackupImport";
import type { SetupAccountDraft } from "@/components/setup-wizard/setup-wizard.shared";

interface SetupStepAccountProps {
  initialDraft?: Partial<SetupAccountDraft> | null;
  onNext: (account: SetupAccountDraft) => void;
}

type SetupAccountMode = "account" | "backup";

function seedFromDraft(draft: Partial<SetupAccountDraft> | null | undefined) {
  return {
    confirmPassword: draft?.password ?? "",
    email: draft?.email ?? "",
    name: draft?.name ?? "",
    password: draft?.password ?? "",
    phone: draft?.phone ?? "",
  };
}

export function SetupStepAccount({
  onNext,
  initialDraft,
}: SetupStepAccountProps) {
  const navigate = useNavigate();
  const backupInputRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<SetupAccountMode>("account");
  const [initialBackupFile, setInitialBackupFile] = useState<File | null>(null);
  const [seeded] = useState(() => seedFromDraft(initialDraft));
  const [name, setName] = useState(seeded.name);
  const [email, setEmail] = useState(seeded.email);
  const [phone, setPhone] = useState(seeded.phone);
  const [password, setPassword] = useState(seeded.password);

  const [confirmPassword, setConfirmPassword] = useState(
    seeded.confirmPassword
  );

  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [error, setError] = useState<string | null>(null);

  if (mode === "backup") {
    return (
      <SetupStepBackupImport
        initialFile={initialBackupFile}
        onBack={() => {
          setInitialBackupFile(null);
          setMode("account");
        }}
        onRestored={() => navigate("/login", { replace: true })}
      />
    );
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);

    if (password !== confirmPassword) {
      setError("Passwords do not match");

      return;
    }

    if (password.length < 8) {
      setError("Password must be at least 8 characters");

      return;
    }

    onNext({
      email: email.trim(),
      name: name.trim(),
      password,
      phone: phone.trim(),
    });
  };

  return (
    <form className="space-y-5" onSubmit={handleSubmit}>
      <div>
        <label
          className="mb-1.5 block font-medium text-sm"
          htmlFor="setup-name"
        >
          Your name
        </label>
        <Input
          id="setup-name"
          onChange={(event) => setName(event.target.value)}
          placeholder="Jane Admin"
          required
          value={name}
        />
      </div>
      <div>
        <label
          className="mb-1.5 block font-medium text-sm"
          htmlFor="setup-email"
        >
          Email
        </label>
        <Input
          id="setup-email"
          onChange={(event) => setEmail(event.target.value)}
          placeholder="admin@example.com"
          required
          type="email"
          value={email}
        />
      </div>
      <div>
        <label
          className="mb-1.5 block font-medium text-sm"
          htmlFor="setup-phone"
        >
          Phone{" "}
          <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <Input
          id="setup-phone"
          onChange={(event) => setPhone(event.target.value)}
          placeholder="+628123456789"
          type="tel"
          value={phone}
        />
      </div>
      <div className="grid gap-x-3 gap-y-5 sm:grid-cols-2">
        <div>
          <label
            className="mb-1.5 block font-medium text-sm"
            htmlFor="setup-password"
          >
            Password
          </label>
          <InputGroup>
            <InputGroupInput
              autoComplete="new-password"
              id="setup-password"
              minLength={8}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="••••••••"
              required
              type={showPassword ? "text" : "password"}
              value={password}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword(!showPassword)}
                size="icon-sm"
              >
                {showPassword ? <ViewOffIcon /> : <ViewIcon />}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </div>
        <div>
          <label
            className="mb-1.5 block font-medium text-sm"
            htmlFor="setup-confirm"
          >
            Confirm Password
          </label>
          <InputGroup>
            <InputGroupInput
              autoComplete="new-password"
              id="setup-confirm"
              onChange={(event) => setConfirmPassword(event.target.value)}
              placeholder="••••••••"
              required
              type={showConfirmPassword ? "text" : "password"}
              value={confirmPassword}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                aria-label={
                  showConfirmPassword
                    ? "Hide confirm password"
                    : "Show confirm password"
                }
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                size="icon-sm"
              >
                {showConfirmPassword ? <ViewOffIcon /> : <ViewIcon />}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </div>
      </div>
      {error && (
        <div className="rounded-md bg-red-50 px-3 py-2 text-red-800 text-sm dark:bg-red-950/30 dark:text-red-200">
          {error}
        </div>
      )}
      <Button className="mt-2 w-full" type="submit">
        Continue
      </Button>
      <div>
        <input
          accept=".zip,application/zip"
          aria-label="Choose a backup file"
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0] ?? null;
            event.target.value = "";

            if (!file) {
              return;
            }

            setInitialBackupFile(file);
            setMode("backup");
          }}
          ref={backupInputRef}
          type="file"
        />
        <Button
          className="h-13 w-full justify-start gap-3 rounded-xl pr-3.5 pl-2 text-base"
          onClick={() => backupInputRef.current?.click()}
          type="button"
          variant="outline"
        >
          <span className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Upload04Icon aria-hidden className="size-4" />
          </span>
          I have a backup
          <ArrowRight01Icon
            aria-hidden
            className="ml-auto size-4 text-muted-foreground"
          />
        </Button>
      </div>
    </form>
  );
}
