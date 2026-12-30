import type {
  CreateMcpServerRequest,
  ProfileSummary,
  ToolSetupPlan,
} from "@nakama/core/contract";
import { BASH_TOOL_ID } from "@nakama/core/tools/protected";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@nakama/ui/dialog";
import { Input } from "@nakama/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@nakama/ui/input-group";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Add01Icon,
  Search01Icon,
  Tick02Icon,
  ViewIcon,
  ViewOffIcon,
} from "hugeicons-react";
import { type FormEvent, useId, useState } from "react";
import { Link } from "react-router-dom";
import { AddSkillDialog } from "@/components/SkillInstallDialog";
import { McpServerDialog } from "@/components/soul-tools/mcp-tab/McpServerDialog";
import { ToolAssignDialog } from "@/components/ToolAssignDialog";
import { useAuth } from "@/context/use-auth";
import {
  useMcpServersQuery,
  useProfileQuery,
  useProfilesQuery,
  useSkillsQuery,
  useToolsQuery,
} from "@/hooks/use-app-queries";
import {
  pluginAgentAccessState,
  useOrgPlugins,
  useSavePluginAgentAccess,
} from "@/hooks/use-plugins";
import {
  useAssignMcpServerMutation,
  useAssignSkillMutation,
  useAssignToolMutation,
  useCreateMcpServerMutation,
  useDeleteSkillMutation,
  useInstallSkillMutation,
} from "@/hooks/use-resource-mutations";
import { client, formatError } from "@/lib/client";
import { readRecord, readString } from "@/lib/json-readers";
import type { McpServerProposal } from "@/lib/mcp-config-import";
import { pluginIcon, toolPlaygroundPath } from "@/lib/navigation";
import { hasOrgPermission } from "@/lib/org-roles";
import { invalidateQueries } from "@/lib/query-client";
import { PLUGIN_DESCRIPTIONS } from "@/pages/plugins/use-plugin-management";

type ToolCredentialResult =
  | { type: "tool_setup_required"; orgId: string; setupId: string }
  | {
      type: "tool_credentials_required";
      orgId: string;
      toolId: string;
      toolName: string;
    };

function isToolCredentialResult(value: unknown): value is ToolCredentialResult {
  const record = readRecord(value);

  if (!(record && readString(record.orgId))) {
    return false;
  }

  if (record.type === "tool_setup_required") {
    return Boolean(readString(record.setupId));
  }

  return (
    record.type === "tool_credentials_required" &&
    Boolean(readString(record.toolId)) &&
    Boolean(readString(record.toolName))
  );
}

export function ToolCredentialCard({
  result,
  sessionId,
  disabled,
  onContinue,
}: {
  result: unknown;
  sessionId?: string;
  disabled?: boolean;
  onContinue?: (setupId: string) => Promise<void>;
}) {
  const { user, activeOrg } = useAuth();

  if (!isToolCredentialResult(result)) {
    return null;
  }

  const value = result;

  if (
    value.type === "tool_setup_required" &&
    activeOrg &&
    value.orgId === activeOrg.id
  ) {
    return (
      <ToolSetupCard
        canManage={
          user?.isPlatformAdmin === true ||
          hasOrgPermission(activeOrg, "integrations.manage")
        }
        disabled={disabled}
        key={`${value.orgId}:${value.setupId}`}
        onContinue={onContinue}
        orgId={value.orgId}
        sessionId={sessionId}
        setupId={value.setupId}
      />
    );
  }

  if (
    value.type !== "tool_credentials_required" ||
    !activeOrg ||
    value.orgId !== activeOrg.id
  ) {
    return null;
  }

  return (
    <ToolCredentialForm
      canManage={
        user?.isPlatformAdmin === true ||
        hasOrgPermission(activeOrg, "integrations.manage")
      }
      key={`${value.orgId}:${value.toolId}`}
      orgId={value.orgId}
      toolId={value.toolId}
      toolName={value.toolName}
    />
  );
}

function ToolSetupCard({
  setupId,
  orgId,
  sessionId,
  canManage,
  disabled,
  onContinue,
}: {
  setupId: string;
  orgId: string;
  sessionId?: string;
  canManage: boolean;
  disabled?: boolean;
  onContinue?: (setupId: string) => Promise<void>;
}) {
  const queryClient = useQueryClient();
  const queryKey = ["tool-setup", orgId, setupId];

  const setup = useQuery({
    enabled: canManage,
    queryFn: () => client.forOrg(orgId).getToolSetup(setupId),
    queryKey,
    refetchInterval: (query) =>
      query.state.data?.status === "approved" ? 2000 : false,
  });

  const profiles = useProfilesQuery();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = saving || disabled;
  const plan = setup.data;

  if (
    !(canManage && plan) ||
    plan.sessionId !== sessionId ||
    plan.status === "ready" ||
    plan.status === "rejected" ||
    !profiles.data
  ) {
    return (
      <ToolSetupStatus
        canManage={canManage}
        plan={plan}
        profilesError={profiles.isError}
        sessionId={sessionId}
        setupError={setup.isError}
      />
    );
  }

  const approved = plan.status === "approved";
  const buttonLabel = approved ? "Continue build" : "Create & connect";

  return (
    <form
      className="flex w-full max-w-md flex-col gap-4 rounded-xl border bg-card p-4"
      onSubmit={async (event) => {
        event.preventDefault();

        if (locked || !onContinue) {
          return;
        }

        const form = event.currentTarget;
        const values = new FormData(form);
        setSaving(true);
        setError(null);

        try {
          if (!approved) {
            const profileId =
              String(values.get("profileId") ?? "") || undefined;

            const request = plan.requiresApiKey
              ? { apiKey: String(values.get("apiKey") ?? ""), profileId }
              : { profileId };

            const saved = await client
              .forOrg(orgId)
              .approveToolSetup(setupId, request);

            queryClient.setQueryData(queryKey, saved);
          }

          form.reset();
          await onContinue(setupId);
          await queryClient.invalidateQueries({ queryKey });
          await invalidateQueries(queryClient, ["profiles"]);
        } catch (error) {
          setError(formatError(error));
        } finally {
          form.reset();
          setSaving(false);
        }
      }}
    >
      <p className="font-medium">{plan.name}</p>
      <p className="whitespace-pre-wrap text-sm">{plan.plan}</p>
      <ToolSetupFields disabled={locked} plan={plan} profiles={profiles.data} />
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <Button disabled={locked || !onContinue} type="submit">
        {saving ? "Building…" : buttonLabel}
      </Button>
      <Button
        disabled={locked || saving}
        onClick={async () => {
          setSaving(true);
          setError(null);

          try {
            const rejected = await client
              .forOrg(orgId)
              .rejectToolSetup(setupId);

            queryClient.setQueryData(queryKey, rejected);
          } catch (error) {
            setError(formatError(error));
          } finally {
            setSaving(false);
          }
        }}
        type="button"
        variant="outline"
      >
        Cancel setup
      </Button>
    </form>
  );
}

function ToolSetupStatus({
  canManage,
  plan,
  profilesError,
  sessionId,
  setupError,
}: {
  canManage: boolean;
  plan: ToolSetupPlan | undefined;
  profilesError: boolean;
  sessionId?: string;
  setupError: boolean;
}) {
  if (!canManage) {
    return (
      <p className="text-muted-foreground text-sm">
        Ask an admin to create and connect this tool.
      </p>
    );
  }

  if (!plan) {
    return (
      <p className="text-muted-foreground text-sm" role="status">
        {setupError ? "Could not load tool setup." : "Loading tool setup…"}
      </p>
    );
  }

  if (plan.sessionId !== sessionId) {
    return (
      <p className="text-muted-foreground text-sm">
        Open the original chat to complete this tool setup.
      </p>
    );
  }

  if (plan.status === "ready") {
    return (
      <div className="w-full max-w-sm rounded-xl border bg-card p-4">
        <p className="font-medium text-sm">{plan.name}</p>
        <p className="text-sm" role="status">
          Ready
        </p>
      </div>
    );
  }

  if (plan.status === "rejected") {
    return <p className="text-muted-foreground text-sm">Tool setup closed.</p>;
  }

  return (
    <p className="text-muted-foreground text-sm" role="status">
      {profilesError ? "Could not load agents." : "Loading agents…"}
    </p>
  );
}

function ToolSetupFields({
  disabled,
  plan,
  profiles,
}: {
  disabled?: boolean;
  plan: ToolSetupPlan;
  profiles: ProfileSummary[];
}) {
  const fieldId = useId();

  if (plan.status === "approved") {
    return null;
  }

  return (
    <>
      <div className="space-y-2">
        <label className="text-sm" htmlFor={`${fieldId}-profile`}>
          Agent
        </label>
        <select
          className="h-9 w-full rounded-md border bg-background px-3 text-sm"
          defaultValue={plan.profileId ?? ""}
          disabled={disabled}
          id={`${fieldId}-profile`}
          name="profileId"
        >
          <option value="">Assign later</option>
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profile.name}
            </option>
          ))}
        </select>
      </div>
      {plan.requiresApiKey ? (
        <div className="space-y-2">
          <label className="text-sm" htmlFor={`${fieldId}-key`}>
            API key
          </label>
          <Input
            autoComplete="off"
            disabled={disabled}
            id={`${fieldId}-key`}
            maxLength={8192}
            name="apiKey"
            required
            type="password"
          />
        </div>
      ) : null}
    </>
  );
}

interface ToolCredentialFormProps {
  canManage: boolean;
  orgId: string;
  toolId: string;
  toolName: string;
}

function ToolCredentialForm(props: ToolCredentialFormProps) {
  const { canManage, orgId, toolId, toolName } = props;

  const status = useQuery({
    enabled: canManage,
    queryFn: () => client.forOrg(orgId).getToolCredentialStatus(toolId),
    queryKey: ["tool-credentials", orgId, toolId],
  });

  const envFields = status.data?.env;

  if (!(canManage && envFields)) {
    return <ToolApiKeyForm {...props} />;
  }

  // Tools with several declared settings are filled in on the playground,
  // which shows one field per variable.
  return (
    <div className="flex w-full max-w-sm items-center justify-between gap-3 rounded-xl border bg-card p-4">
      <div className="min-w-0">
        <p className="truncate font-medium text-sm">{toolName}</p>
        <p className="text-muted-foreground text-xs" role="status">
          {envFields.every((field) => field.configured)
            ? "Settings saved"
            : "Connect settings"}
        </p>
      </div>
      <Button
        nativeButton={false}
        render={<Link to={toolPlaygroundPath(toolId)} />}
        size="sm"
        variant="outline"
      >
        Configure
      </Button>
    </div>
  );
}

function ToolApiKeyForm({
  toolId,
  toolName,
  orgId,
  canManage,
}: ToolCredentialFormProps) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const queryClient = useQueryClient();
  const queryKey = ["tool-credentials", orgId, toolId];

  const status = useQuery({
    enabled: canManage,
    queryFn: () => client.forOrg(orgId).getToolCredentialStatus(toolId),
    queryKey,
  });

  async function manageKey(action: "clear" | "use-stored") {
    setSaving(true);
    setError(null);

    try {
      const next = await client
        .forOrg(orgId)
        .manageToolCredential(toolId, action);

      queryClient.setQueryData(queryKey, next);
      setOpen(false);
    } catch {
      setError("Could not change the API key.");
    } finally {
      setSaving(false);
    }
  }

  async function saveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (saving) {
      return;
    }

    const form = event.currentTarget;
    const apiKey = String(new FormData(form).get("apiKey") ?? "");
    form.reset();
    setSaving(true);
    setError(null);

    try {
      const saved = await client
        .forOrg(orgId)
        .saveToolCredential(toolId, apiKey);

      queryClient.setQueryData(queryKey, saved);
      setOpen(false);
    } catch {
      setError("Could not save the API key. Enter it again to retry.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex w-full max-w-sm items-center justify-between gap-3 rounded-xl border bg-card p-4">
      <div className="min-w-0">
        <p className="truncate font-medium text-sm">{toolName}</p>
        <p className="text-muted-foreground text-xs" role="status">
          {canManage
            ? status.data?.source === "environment"
              ? `Managed by ${status.data.envName}`
              : status.data?.configured
                ? "API key saved"
                : "Connect API key"
            : "Ask an admin to connect the API key"}
        </p>
      </div>
      {canManage ? (
        <Dialog
          onOpenChange={(next) => {
            if (!saving) {
              setOpen(next);
              setError(null);
            }
          }}
          open={open}
        >
          <DialogTrigger render={<Button size="sm" variant="outline" />}>
            {status.data?.source === "environment"
              ? "View key source"
              : status.data?.configured
                ? "Replace key"
                : "Configure"}
          </DialogTrigger>
          {open ? (
            <ToolCredentialDialogContent
              error={error}
              inputId={inputId}
              onManage={manageKey}
              onSave={saveKey}
              saving={saving}
              status={status.data}
              toolName={toolName}
            />
          ) : null}
        </Dialog>
      ) : null}
    </div>
  );
}

function ToolCredentialDialogContent({
  error,
  inputId,
  onManage,
  onSave,
  saving,
  status,
  toolName,
}: {
  error: string | null;
  inputId: string;
  onManage: (action: "clear" | "use-stored") => Promise<void>;
  onSave: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  saving: boolean;
  status:
    | Awaited<ReturnType<typeof client.getToolCredentialStatus>>
    | undefined;
  toolName: string;
}) {
  const [showKey, setShowKey] = useState(false);
  const locked = saving || status?.source === "environment";

  const displayName = toolName
    .replaceAll(/[_-]+/g, " ")
    .replaceAll(/\b\w/g, (letter) => letter.toUpperCase());

  return (
    <DialogContent
      aria-describedby={undefined}
      className="gap-5 p-6 sm:max-w-sm [&>[data-slot=dialog-close]]:top-4 [&>[data-slot=dialog-close]]:right-4"
    >
      <DialogHeader>
        <DialogTitle>Connect {displayName}</DialogTitle>
      </DialogHeader>
      {status?.source === "environment" ? (
        <p className="text-sm">
          Managed by {status.envName}. Restart Nakama after you change it.
        </p>
      ) : null}
      <form className="space-y-5" onSubmit={onSave}>
        <div className="space-y-2">
          <label className="font-medium text-sm" htmlFor={inputId}>
            API key
          </label>
          <InputGroup className="h-10">
            <InputGroupInput
              autoComplete="off"
              className="font-mono"
              disabled={locked}
              id={inputId}
              maxLength={8192}
              name="apiKey"
              required
              type={showKey ? "text" : "password"}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                aria-label={showKey ? "Hide key" : "Show key"}
                disabled={locked}
                onClick={() => setShowKey((value) => !value)}
                size="icon-sm"
                type="button"
              >
                {showKey ? (
                  <ViewOffIcon className="size-4" />
                ) : (
                  <ViewIcon className="size-4" />
                )}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </div>
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <DialogClose
            disabled={saving}
            render={<Button type="button" variant="outline" />}
          >
            Cancel
          </DialogClose>
          <Button disabled={locked} type="submit">
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
      {status?.savedAvailable && status.source === "missing" ? (
        <Button
          disabled={saving}
          onClick={() => void onManage("use-stored")}
          type="button"
          variant="outline"
        >
          Use saved key
        </Button>
      ) : null}
      {status?.source === "settings" ? (
        <Button
          disabled={saving}
          onClick={() => void onManage("clear")}
          type="button"
          variant="outline"
        >
          Clear saved key
        </Button>
      ) : null}
    </DialogContent>
  );
}

export function ChatAddCapabilitiesDialogs({
  pluginOpen,
  onPluginOpenChange,
  mcpOpen,
  mcpPrefill,
  onMcpOpenChange,
  onToolOpenChange,
  onSkillOpenChange,
  profileId,
  skillOpen,
  toolOpen,
}: {
  /** Values a chat Connect card gives to the Add MCP server form. */
  mcpPrefill?: McpServerProposal | null;
  pluginOpen: boolean;
  onPluginOpenChange(open: boolean): void;
  mcpOpen: boolean;
  onMcpOpenChange: (open: boolean) => void;
  onToolOpenChange: (open: boolean) => void;
  onSkillOpenChange: (open: boolean) => void;
  profileId: string;
  skillOpen: boolean;
  toolOpen: boolean;
}) {
  const dialogOpen = toolOpen || mcpOpen;
  const { data: tools = [] } = useToolsQuery({ enabled: dialogOpen });
  const { data: servers = [] } = useMcpServersQuery({ enabled: dialogOpen });
  const { data: profile } = useProfileQuery(dialogOpen ? profileId : null);
  const assignToolMutation = useAssignToolMutation();
  const assignMcpMutation = useAssignMcpServerMutation();
  const createMcpMutation = useCreateMcpServerMutation();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const assignedToolIds = new Set(profile?.tools.map((tool) => tool.id) ?? []);

  const assignedMcpIds = new Set(
    profile?.mcpServers.map((server) => server.id) ?? []
  );

  const availableTools = tools.filter((tool) => !assignedToolIds.has(tool.id));

  const availableMcpServers = servers.filter(
    (server) => !assignedMcpIds.has(server.id)
  );

  const busy =
    assignToolMutation.isPending ||
    assignMcpMutation.isPending ||
    createMcpMutation.isPending;

  async function handleAssignTool(toolId: string) {
    setError(null);
    setNotice(null);

    try {
      await assignToolMutation.mutateAsync({ profileId, toolId });
      onToolOpenChange(false);
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleAssignMcp(serverId: string) {
    setError(null);
    setNotice(null);

    try {
      await assignMcpMutation.mutateAsync({ profileId, serverId });
      onMcpOpenChange(false);
    } catch (err) {
      setError(formatError(err));
    }
  }

  async function handleCreateMcp(request: CreateMcpServerRequest) {
    setError(null);
    setNotice(null);

    try {
      const response = await createMcpMutation.mutateAsync({
        ...request,
        connect: true,
      });

      await assignMcpMutation.mutateAsync({
        profileId,
        serverId: response.server.id,
      });

      if (!response.authorizationUrl) {
        onMcpOpenChange(false);
      }

      return response;
    } catch (err) {
      const message = formatError(err);
      setError(message);
      throw new Error(message);
    }
  }

  return (
    <>
      {pluginOpen ? (
        <ChatPluginDialog
          onOpenChange={onPluginOpenChange}
          profileId={profileId}
        />
      ) : null}
      <ToolAssignDialog
        disabled={busy}
        error={toolOpen ? error : null}
        hideTrigger
        onAssign={handleAssignTool}
        onOpenChange={(open) => {
          if (!open) {
            setError(null);
          }

          onToolOpenChange(open);
        }}
        open={toolOpen}
        tools={availableTools}
      />
      <McpServerDialog
        availableServers={availableMcpServers}
        busy={busy}
        error={mcpOpen ? (error ?? notice) : null}
        onAssign={handleAssignMcp}
        onOpenChange={(open) => {
          if (!open) {
            setError(null);
          }

          onMcpOpenChange(open);
        }}
        onSubmit={handleCreateMcp}
        open={mcpOpen}
        prefill={mcpPrefill}
        profileId={profileId}
      />
      <ChatSkillDialog
        onOpenChange={onSkillOpenChange}
        open={skillOpen}
        profileId={profileId}
      />
    </>
  );
}

function ChatSkillDialog({
  onOpenChange,
  open,
  profileId,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  profileId: string;
}) {
  const { activeOrg } = useAuth();
  const { data: profile } = useProfileQuery(open ? profileId : null);

  const {
    data: skills = [],
    isLoading: skillsLoading,
    error: skillsError,
  } = useSkillsQuery({ enabled: open });

  const assignToolMutation = useAssignToolMutation();
  const assignSkillMutation = useAssignSkillMutation();
  const deleteSkillMutation = useDeleteSkillMutation();
  const installSkillMutation = useInstallSkillMutation();

  return (
    <AddSkillDialog
      assignedSkillIds={new Set(profile?.skills.map((skill) => skill.id) ?? [])}
      bashAssigned={
        profile?.tools.some((tool) => tool.id === BASH_TOOL_ID) ?? false
      }
      busy={
        installSkillMutation.isPending ||
        assignSkillMutation.isPending ||
        assignToolMutation.isPending ||
        deleteSkillMutation.isPending
      }
      onAssign={async (skillId) => {
        await assignSkillMutation.mutateAsync({ profileId, skillId });
      }}
      onAssignBash={async () => {
        await assignToolMutation.mutateAsync({
          profileId,
          toolId: [BASH_TOOL_ID],
        });
      }}
      onDelete={(skillId) => deleteSkillMutation.mutateAsync(skillId)}
      onInstall={async (request) => {
        await installSkillMutation.mutateAsync(request);
        onOpenChange(false);
      }}
      onOpenChange={onOpenChange}
      open={open}
      orgId={activeOrg?.id ?? null}
      profileId={profileId}
      skills={skills.filter((skill) => !skill.pluginId)}
      skillsError={skillsError}
      skillsLoading={skillsLoading}
    />
  );
}

function pluginDescription(plugin: { description?: string; pluginId: string }) {
  return PLUGIN_DESCRIPTIONS.get(plugin.pluginId) || plugin.description;
}

function ChatPluginDialog({
  profileId,
  onOpenChange,
}: {
  profileId: string;
  onOpenChange(open: boolean): void;
}) {
  const { user } = useAuth();
  const plugins = useOrgPlugins();
  const profile = useProfileQuery(profileId);
  const tools = useToolsQuery();
  const skills = useSkillsQuery();
  const save = useSavePluginAgentAccess();
  const [query, setQuery] = useState("");

  if (!user?.isPlatformAdmin) {
    return null;
  }

  const loading =
    plugins.isLoading ||
    profile.isLoading ||
    tools.isLoading ||
    skills.isLoading;

  const error =
    save.error || plugins.error || profile.error || tools.error || skills.error;

  const needle = query.trim().toLowerCase();

  const enabled = (plugins.data ?? [])
    .filter((plugin) => plugin.installed && plugin.lifecycleState === "enabled")
    .filter((plugin) =>
      [plugin.name, pluginDescription(plugin)].some((text) =>
        text?.toLowerCase().includes(needle)
      )
    );

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!save.isPending) {
          onOpenChange(open);
        }
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Plugins</DialogTitle>
        </DialogHeader>
        <div className="relative">
          <Search01Icon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label="Search plugins"
            className="pl-9"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search plugins"
            type="search"
            value={query}
          />
        </div>
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {formatError(error)}
          </p>
        ) : null}
        {loading ? (
          <p className="text-muted-foreground text-sm">Loading plugins…</p>
        ) : (
          <ul className="max-h-80 divide-y divide-border overflow-auto rounded-xl border border-border">
            {enabled.map((plugin) => {
              const assigned =
                profile.data &&
                pluginAgentAccessState(profile.data, plugin.pluginId, {
                  skills: skills.data ?? [],
                  tools: tools.data ?? [],
                });

              const Icon = pluginIcon(plugin.pluginId);
              const description = pluginDescription(plugin);

              return (
                <li
                  className="flex items-center gap-3 px-4 py-3"
                  key={plugin.pluginId}
                >
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-foreground">
                    <Icon
                      aria-hidden="true"
                      className="size-5"
                      strokeWidth={1.75}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="break-words font-medium text-sm">
                      {plugin.name}
                    </p>
                    {description ? (
                      <p className="line-clamp-1 break-words text-muted-foreground text-sm">
                        {description}
                      </p>
                    ) : null}
                  </div>
                  {assigned?.full ? (
                    <span className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-emerald-500/10 px-3 font-medium text-emerald-700 text-sm dark:text-emerald-400">
                      <Tick02Icon aria-hidden="true" className="size-4" />
                      Added
                    </span>
                  ) : (
                    <Button
                      aria-label={`Add ${plugin.name}`}
                      className="shrink-0 rounded-full"
                      disabled={
                        !assigned || assigned.total === 0 || save.isPending
                      }
                      onClick={() =>
                        save.mutate({
                          changes: { [profileId]: true },
                          pluginId: plugin.pluginId,
                        })
                      }
                      size="sm"
                      variant="outline"
                    >
                      <Add01Icon aria-hidden="true" className="size-4" />
                      Add
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {!loading && enabled.length === 0 ? (
          <p className="text-center text-muted-foreground text-sm">
            {needle ? "No plugins match." : "No plugins available."}
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
