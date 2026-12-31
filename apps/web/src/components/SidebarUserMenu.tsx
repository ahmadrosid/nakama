import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Input } from "@nakama/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@nakama/ui/tooltip";
import { cn } from "@nakama/ui/utils";
import {
  Building03Icon,
  ComputerIcon,
  Logout03Icon,
  MoonIcon,
  NewReleasesIcon,
  SparklesIcon,
  Sun01Icon,
  UserIcon,
} from "hugeicons-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { UserContextEditorDialog } from "@/components/UserContextCard";
import { useAppContext } from "@/context/use-app-context";
import { useAuth } from "@/context/use-auth";
import { useTheme } from "@/context/use-theme";
import { useNakamaVersionQuery } from "@/hooks/use-app-queries";
import { client, formatError } from "@/lib/client";
import { canAccessOrganizationPage, PAGE_PATHS } from "@/lib/navigation";
import type { Theme } from "@/lib/theme";

const RELEASES_URL = "https://github.com/ahmadrosid/nakama/releases";

const THEME_OPTIONS: {
  id: Theme;
  label: string;
  icon: typeof Sun01Icon;
}[] = [
  { icon: Sun01Icon, id: "light", label: "Light" },
  { icon: MoonIcon, id: "dark", label: "Dark" },
  { icon: ComputerIcon, id: "system", label: "System" },
];

function accountInitials(name: string) {
  const words = name.split(/\s+/).filter(Boolean);

  const letters =
    words.length > 1
      ? `${words[0][0]}${words[1][0]}`
      : (words[0] ?? "?").slice(0, 2);

  return letters.toUpperCase();
}

export function SidebarUserMenu({
  large = false,
}: {
  /** The size for touch, in the phone drawer. */
  large?: boolean;
} = {}) {
  const { user, activeOrg, logout, refreshSession } = useAuth();
  const { health } = useAppContext();
  const { theme, setTheme } = useTheme();
  const [profileOpen, setProfileOpen] = useState(false);
  const [personalisationOpen, setPersonalisationOpen] = useState(false);
  const version = health?.version?.trim();

  // A dev or custom build has no release of its own, so it gets the list.
  const releaseNotesUrl =
    version && /^\d+\.\d+\.\d+$/.test(version)
      ? `${RELEASES_URL}/tag/v${version}`
      : RELEASES_URL;

  const canCheckUpdates =
    user?.isPlatformAdmin === true && health?.updateCheckEnabled === true;

  const updateAvailable =
    useNakamaVersionQuery(canCheckUpdates).data?.updateAvailable === true;

  if (!user) {
    return null;
  }

  const displayName = user.name?.trim() || user.email;

  const initial = (
    user.name?.trim()?.[0] ??
    user.email[0] ??
    "?"
  ).toUpperCase();

  const initials = accountInitials(displayName);

  const trigger = (
    <button
      aria-label="Account menu"
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-sidebar-accent/55 hover:text-foreground",
        large ? "size-11 -mx-0.75" : "size-7"
      )}
      type="button"
    >
      <span
        className={cn(
          "flex items-center justify-center rounded-full font-semibold",
          large
            ? "size-9.5 bg-foreground text-background text-base"
            : "size-7 bg-muted text-2xs text-foreground"
        )}
      >
        {initial}
      </span>
    </button>
  );

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="inline-flex">
              <DropdownMenu>
                <DropdownMenuTrigger render={trigger} />
                <DropdownMenuContent
                  align="end"
                  className="w-64 gap-0 overflow-hidden p-0"
                  side="right"
                  sideOffset={8}
                >
                  <div className="flex items-center gap-2.5 px-3.5 py-3">
                    <span
                      aria-hidden="true"
                      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary font-semibold text-primary-foreground text-xs"
                    >
                      {initials}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-foreground text-sm">
                        {displayName}
                      </p>
                      <p className="truncate text-muted-foreground text-xs">
                        {user.email}
                      </p>
                    </div>
                  </div>

                  <div className="h-px bg-border" />

                  <div className="p-1">
                    <DropdownMenuItem
                      className="px-2.5 py-1.5"
                      onClick={() => {
                        setProfileOpen(true);
                      }}
                    >
                      <UserIcon className="size-4 text-muted-foreground" />
                      Profile
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="px-2.5 py-1.5"
                      onClick={() => {
                        setPersonalisationOpen(true);
                      }}
                    >
                      <SparklesIcon className="size-4 text-muted-foreground" />
                      Personalisation
                    </DropdownMenuItem>
                    {canAccessOrganizationPage(
                      user.isPlatformAdmin === true,
                      activeOrg?.role
                    ) && (
                      <DropdownMenuItem
                        className="px-2.5 py-1.5"
                        render={<Link to={PAGE_PATHS.organization} />}
                      >
                        <Building03Icon
                          aria-hidden="true"
                          className="size-4 text-muted-foreground"
                        />
                        Organization
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                      className="px-2.5 py-1.5"
                      render={
                        <a
                          aria-label="What's new"
                          href={releaseNotesUrl}
                          rel="noreferrer"
                          target="_blank"
                        />
                      }
                    >
                      <NewReleasesIcon
                        aria-hidden="true"
                        className="size-4 text-muted-foreground"
                      />
                      What's new
                    </DropdownMenuItem>
                  </div>

                  <div className="h-px bg-border" />

                  <div className="flex items-center justify-between gap-3 px-3.5 py-2">
                    <span className="text-muted-foreground text-sm">Theme</span>
                    <div
                      aria-label="Color theme"
                      className="flex gap-0.5 rounded-md bg-muted p-0.5"
                      role="group"
                    >
                      {THEME_OPTIONS.map((option) => {
                        const Icon = option.icon;
                        const selected = theme === option.id;

                        return (
                          <button
                            aria-label={option.label}
                            aria-pressed={selected}
                            className={cn(
                              "rounded-sm px-2 py-1 text-muted-foreground transition-colors hover:text-foreground",
                              selected &&
                                "bg-background text-foreground shadow-sm"
                            )}
                            key={option.id}
                            onClick={() => {
                              setTheme(option.id);
                            }}
                            type="button"
                          >
                            <Icon
                              aria-hidden="true"
                              className="size-3.5"
                              strokeWidth={1.75}
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="h-px bg-border" />

                  <div className="p-1">
                    <DropdownMenuItem
                      className="px-2.5 py-1.5"
                      onClick={() => {
                        void logout();
                      }}
                      variant="destructive"
                    >
                      <Logout03Icon className="size-4" />
                      Log out
                    </DropdownMenuItem>
                  </div>

                  {version ? (
                    <>
                      <div className="h-px bg-border" />
                      {canCheckUpdates ? (
                        <DropdownMenuItem
                          className="rounded-none px-3.5 py-2 font-mono text-2xs text-muted-foreground tabular-nums"
                          render={<Link to={PAGE_PATHS.settings} />}
                        >
                          Nakama {version}
                          {updateAvailable ? (
                            <span className="text-primary">
                              {" "}
                              · Update available
                            </span>
                          ) : null}
                        </DropdownMenuItem>
                      ) : (
                        <p className="px-3.5 py-2 font-mono text-2xs text-muted-foreground tabular-nums">
                          Nakama {version}
                        </p>
                      )}
                    </>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          }
        />
        <TooltipContent side="right" sideOffset={8}>
          {displayName}
        </TooltipContent>
      </Tooltip>

      <UserProfileDialog
        email={user.email}
        name={user.name ?? ""}
        onOpenChange={setProfileOpen}
        onSaved={({ passwordChanged }) => {
          if (passwordChanged) {
            // Server revoked all sessions and cleared cookies; drop local auth
            // so AuthGuard sends the user to login with the new password.
            void logout();

            return;
          }

          void refreshSession();
        }}
        open={profileOpen}
        phone={user.phone ?? ""}
      />

      <UserContextEditorDialog
        onOpenChange={setPersonalisationOpen}
        open={personalisationOpen}
      />
    </>
  );
}

function UserProfileDialog({
  open,
  onOpenChange,
  email,
  name,
  phone,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  email: string;
  name: string;
  phone: string;
  onSaved: (result: { passwordChanged: boolean }) => void;
}) {
  const [formName, setFormName] = useState(name);
  const [formEmail, setFormEmail] = useState(email);
  const [formPhone, setFormPhone] = useState(phone);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      setFormName(name);
      setFormEmail(email);
      setFormPhone(phone);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setError(null);
    }

    onOpenChange(nextOpen);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const trimmedEmail = formEmail.trim();

    if (!trimmedEmail) {
      setError("Email is required.");

      return;
    }

    const emailChanged = trimmedEmail.toLowerCase() !== email.toLowerCase();

    if (emailChanged && !currentPassword) {
      setError("Enter your current password to change email.");

      return;
    }

    const wantsPasswordChange = Boolean(newPassword || confirmPassword);

    if (wantsPasswordChange) {
      if (!(currentPassword && newPassword)) {
        setError("Enter your current password and a new password.");

        return;
      }

      if (newPassword !== confirmPassword) {
        setError("New password and confirmation do not match.");

        return;
      }
    }

    setPending(true);

    try {
      const request: Parameters<typeof client.updateAuthProfile>[0] = {
        email: trimmedEmail,
        name: formName,
        phone: formPhone,
      };

      if (emailChanged) {
        request.currentPassword = currentPassword;
      }

      await client.updateAuthProfile(request);

      if (wantsPasswordChange) {
        await client.changePassword({
          currentPassword,
          newPassword,
        });
        onOpenChange(false);
        onSaved({ passwordChanged: true });

        return;
      }

      onSaved({ passwordChanged: false });
      onOpenChange(false);
    } catch (err) {
      setError(formatError(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Profile</DialogTitle>
          <DialogDescription>
            Update your name, email, phone, or password.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <div>
            <label
              className="mb-1 block font-medium text-sm"
              htmlFor="profile-name"
            >
              Name
            </label>
            <Input
              id="profile-name"
              onChange={(event) => setFormName(event.target.value)}
              placeholder="Your name"
              value={formName}
            />
          </div>
          <div>
            <label
              className="mb-1 block font-medium text-sm"
              htmlFor="profile-email"
            >
              Email
            </label>
            <Input
              id="profile-email"
              onChange={(event) => setFormEmail(event.target.value)}
              required
              type="email"
              value={formEmail}
            />
          </div>
          <div>
            <label
              className="mb-1 block font-medium text-sm"
              htmlFor="profile-phone"
            >
              Phone{" "}
              <span className="font-normal text-muted-foreground">
                (optional)
              </span>
            </label>
            <Input
              id="profile-phone"
              onChange={(event) => setFormPhone(event.target.value)}
              placeholder="+1234567890"
              value={formPhone}
            />
          </div>

          <div className="space-y-3 border-border border-t pt-4">
            <div>
              <p className="font-medium text-sm">Password</p>
              <p className="text-muted-foreground text-xs">
                Enter your current password to change email or password.
              </p>
            </div>
            <div>
              <label
                className="mb-1 block font-medium text-sm"
                htmlFor="profile-current-password"
              >
                Current
              </label>
              <Input
                autoComplete="current-password"
                id="profile-current-password"
                onChange={(event) => setCurrentPassword(event.target.value)}
                placeholder="••••••••"
                type="password"
                value={currentPassword}
              />
            </div>
            <div>
              <label
                className="mb-1 block font-medium text-sm"
                htmlFor="profile-new-password"
              >
                New
              </label>
              <Input
                autoComplete="new-password"
                id="profile-new-password"
                onChange={(event) => setNewPassword(event.target.value)}
                placeholder="••••••••"
                type="password"
                value={newPassword}
              />
            </div>
            <div>
              <label
                className="mb-1 block font-medium text-sm"
                htmlFor="profile-confirm-password"
              >
                Confirm
              </label>
              <Input
                autoComplete="new-password"
                id="profile-confirm-password"
                onChange={(event) => setConfirmPassword(event.target.value)}
                placeholder="••••••••"
                type="password"
                value={confirmPassword}
              />
            </div>
          </div>

          {error ? <p className="text-destructive text-sm">{error}</p> : null}

          <DialogFooter>
            <Button
              onClick={() => onOpenChange(false)}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button disabled={pending} type="submit">
              {pending ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
