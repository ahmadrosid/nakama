import {
  createInMemoryDatabaseAdapter,
  type DatabaseAdapter,
} from "@nakama/db";
import { InstalledOrgService } from "../enterprise";
import { AgentGroupService } from "../services/agent-group-service";
import { AuthService } from "../services/auth-service";
import type { OrgService } from "../services/org-service";
import { SkillCuratorService } from "../services/skill-curator-service";
import { SkillsService } from "../services/skills-service";
import { createHonoApp } from "./app";
import type { ServerOptions } from "./context";

const defaultAgent = {
  profiles: { listProfiles: async () => ({ profiles: [{ id: "default" }] }) },
};

const defaultSystemStatus = {
  getStatus: async () => ({ ok: true }),
};

export type CreateMinimalHonoAppOverrides = {
  agent?: ServerOptions["agent"] | object;
  authService?: AuthService;
  automationService?: ServerOptions["automationService"] | object;
  codeTerminals?: ServerOptions["codeTerminals"];
  composioService?: ServerOptions["composioService"];
  computerAuth?: ServerOptions["computerAuth"];
  databaseAdapter?: DatabaseAdapter;
  mcpService?: ServerOptions["mcpService"] | object;
  oidcService?: ServerOptions["oidcService"];
  onBeforeDataRestore?: ServerOptions["onBeforeDataRestore"];
  onDataRestored?: ServerOptions["onDataRestored"];
  orgMemoryService?: ServerOptions["orgMemoryService"];
  orgService?: ServerOptions["orgService"];
  pluginService?: ServerOptions["pluginService"];
  skillCuratorService?: ServerOptions["skillCuratorService"];
  skillProposalService?: ServerOptions["skillProposalService"];
  skillSuggestionService?: ServerOptions["skillSuggestionService"];
  systemStatus?: ServerOptions["systemStatus"] | object;
  webDistDir?: ServerOptions["webDistDir"];
  workerManager?: ServerOptions["workerManager"] | object;
};

export function createMinimalHonoApp(
  overrides: CreateMinimalHonoAppOverrides = {}
) {
  const databaseAdapter =
    overrides.databaseAdapter ?? createInMemoryDatabaseAdapter();

  const authService = overrides.authService ?? new AuthService();

  const orgService: OrgService =
    overrides.orgService ??
    new InstalledOrgService(databaseAdapter, authService);

  const skillCuratorService =
    overrides.skillCuratorService ??
    new SkillCuratorService(
      databaseAdapter,
      new SkillsService(databaseAdapter)
    );

  const agent = overrides.agent ?? { ...defaultAgent };

  // Group routes read the agent's one group service; a stub without one gets
  // a service on itself, so replies use the stub.
  if (!("groups" in agent)) {
    // SAFETY: Route tests stub the agent methods their group requests call.
    Object.assign(agent, {
      groups: new AgentGroupService(databaseAdapter, agent as never),
    });
  }

  // SAFETY: Route tests provide every service method their requests call.
  const app = createHonoApp({
    agent: agent as ServerOptions["agent"],
    authService,
    automationService: (overrides.automationService ??
      {}) as ServerOptions["automationService"],
    codeTerminals: overrides.codeTerminals,
    composioService: overrides.composioService,
    computerAuth: overrides.computerAuth,
    databaseAdapter,
    mcpService: (overrides.mcpService ?? {}) as ServerOptions["mcpService"],
    oidcService: overrides.oidcService,
    onBeforeDataRestore: overrides.onBeforeDataRestore,
    onDataRestored: overrides.onDataRestored,
    orgMemoryService: overrides.orgMemoryService,
    orgService,
    pluginService: overrides.pluginService,
    skillCuratorService,
    skillProposalService: overrides.skillProposalService,
    skillSuggestionService: overrides.skillSuggestionService,
    systemStatus: (overrides.systemStatus ??
      defaultSystemStatus) as ServerOptions["systemStatus"],
    webDistDir:
      overrides.webDistDir === undefined ? null : overrides.webDistDir,
    workerManager: (overrides.workerManager ??
      {}) as ServerOptions["workerManager"],
  });

  return {
    app,
    authService,
    composioService: overrides.composioService,
    databaseAdapter,
    orgMemoryService: overrides.orgMemoryService,
    orgService,
    skillProposalService: overrides.skillProposalService,
    skillSuggestionService: overrides.skillSuggestionService,
  };
}

// Server options for app tests that build the app with createHonoApp and
// replace agent methods per test.
export function createServerOptions() {
  const databaseAdapter = createInMemoryDatabaseAdapter();
  const authService = new AuthService();

  // SAFETY: The test checks this response against the endpoint contract asserted below.
  return {
    agent: {
      assertSessionProfileAccess: async () => {},
      createSession: async () => "session_1",
      profiles: {
        getProfile: async () => ({ profile: { id: "default" } }),
        listProfiles: async () => ({ profiles: [{ id: "default" }] }),
      },
      getSessionMessages: async () => ({
        channel: "web",
        contextUsage: null,
        messageMeta: [],
        messages: [],
        model: null,
        questionnaire: null,
        todos: [],
      }),
      getSessionPlan: async () => null,
      getSessionQuestionnaire: async () => null,
      getSessionTodos: async () => [],
      listSessions: async (
        _orgId: string,
        profileId: string,
        channel: string
      ) => ({
        sessions: [{ id: `${profileId}-${channel}` }],
      }),
      skills: { listSkills: async () => ({ skills: [] }) },
      providerConfigured: true,
      turns: {
        start: async (
          _sessionId: string,
          _orgId: string,
          input: { message: string }
        ) => ({
          done: Promise.resolve({
            kind: "done",
            reply: `reply:${input.message}`,
          }),
          status: "started",
        }),
      },
    } as any,
    authService,
    automationService: {} as any,
    databaseAdapter,
    mcpService: {} as any,
    orgService: new InstalledOrgService(
      databaseAdapter,
      authService
    ) as OrgService,
    systemStatus: {
      getStatus: async () => ({ ok: true }),
    } as any,
    webDistDir: null,
    workerManager: {
      isValidWorker: () => true,
      startWorker: async () => {},
      stopWorker: async () => {},
    } as any,
  };
}
