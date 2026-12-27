import type {
  AuthUserResponse,
  OrganizationSummary,
  PasskeyCredentialResponse,
  SetupAuthRequest,
  UpdateOrganizationRequest,
  UserOrgSummary,
} from "@nakama/core/contract";
import { createContext } from "react";

export interface AuthContextValue {
  /** A platform admin can open an org they have no membership in. */
  activeOrg:
    | (OrganizationSummary &
        Partial<Pick<UserOrgSummary, "customRole" | "permissions" | "role">>)
    | null;
  archiveOrg: (orgId: string) => Promise<void>;
  createOrg: (input: { name: string; slug: string }) => Promise<void>;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (
    email: string,
    password: string,
    mfa?: {
      backupCode?: string;
      mfaCode?: string;
      passkey?: PasskeyCredentialResponse;
      passkeyChallenge?: string;
    }
  ) => Promise<AuthUserResponse>;
  logout: () => Promise<void>;
  orgs: UserOrgSummary[];
  platformOrgs: OrganizationSummary[];
  platformOrgsError: boolean;
  refreshPlatformOrgs: () => Promise<void>;
  refreshSession: () => Promise<void>;
  setup: (request: SetupAuthRequest) => Promise<void>;
  switchOrg: (orgId: string) => Promise<void>;
  updateOrg: (orgId: string, input: UpdateOrganizationRequest) => Promise<void>;
  user: AuthUserResponse | null;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
