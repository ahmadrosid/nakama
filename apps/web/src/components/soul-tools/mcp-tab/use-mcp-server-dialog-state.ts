import type {
  CachedMcpToolSummary,
  CreateMcpServerRequest,
  McpHttpConfig,
  McpServerResponse,
  McpServerSummary,
  McpStdioConfig,
  McpTransport,
} from "@nakama/core/contract";
import { type ClipboardEvent, useState } from "react";
import {
  argsToArray,
  emptyHeaderRow,
  headersToRecord,
  type McpHeaderRow,
  recordToHeaderRows,
  resolveFormTransport,
} from "@/components/soul-tools/mcp-tab/shared";
import { useMcpServerDetailQuery } from "@/hooks/use-app-queries";
import { client, formatError } from "@/lib/client";
import {
  type McpServerProposal,
  type ParsedMcpServerImport,
  parseMcpConfigJson,
} from "@/lib/mcp-config-import";

export type McpServerKind = "http" | "signin" | "stdio";

function mcpServerKind(
  transport: McpTransport,
  signIn: boolean
): McpServerKind {
  if (transport === "stdio") {
    return "stdio";
  }

  return signIn ? "signin" : "http";
}

type McpTestResult = {
  ok: boolean;
  toolCount: number;
  message: string;
  requiresAuthorization: boolean;
  tools: CachedMcpToolSummary[];
};

type McpFormSetters = {
  setName: (value: string) => void;
  setKind: (value: McpServerKind) => void;
  setUrl: (value: string) => void;
  setHeaders: (value: McpHeaderRow[]) => void;
  setCommand: (value: string) => void;
  setArgs: (value: string[]) => void;
  setEnv: (value: McpHeaderRow[]) => void;
  setShareCaller: (value: boolean) => void;
  setSubmitError: (value: string | null) => void;
  setTestResult: (value: McpTestResult | null) => void;
  setTesting: (value: boolean) => void;
  setImportOpen: (value: boolean) => void;
  setImportDraft: (value: string) => void;
  setImportError: (value: string | null) => void;
};

function applyImportedServer(
  imported: ParsedMcpServerImport,
  setters: Pick<
    McpFormSetters,
    | "setName"
    | "setKind"
    | "setCommand"
    | "setArgs"
    | "setEnv"
    | "setUrl"
    | "setHeaders"
  >
) {
  setters.setName(imported.name);
  // A pasted config carries a URL or a command, never an OAuth grant.
  setters.setKind(mcpServerKind(imported.transport, false));

  if (imported.transport === "stdio") {
    // SAFETY: parseMcpConfigJson validates config for the selected transport.
    const stdioConfig = imported.config as McpStdioConfig;
    setters.setCommand(stdioConfig.command);
    setters.setArgs(stdioConfig.args ?? []);
    setters.setEnv(recordToHeaderRows(stdioConfig.env));
    setters.setUrl("");
    setters.setHeaders([emptyHeaderRow()]);

    return;
  }

  // SAFETY: parseMcpConfigJson validates config for the selected transport.
  const httpConfig = imported.config as McpHttpConfig;
  setters.setUrl(httpConfig.url);
  setters.setHeaders(recordToHeaderRows(httpConfig.headers));
  setters.setCommand("");
  setters.setArgs([]);
  setters.setEnv([emptyHeaderRow()]);
}

function applyMcpFormReset({
  open,
  prefill,
  server,
  detail,
  setters,
}: {
  open: boolean;
  prefill?: McpServerProposal | null;
  server?: McpServerSummary | null;
  detail: ReturnType<typeof useMcpServerDetailQuery>["data"];
  setters: McpFormSetters;
}) {
  if (!open) {
    setters.setImportOpen(false);
    setters.setImportDraft("");
    setters.setImportError(null);

    return;
  }

  if (!server) {
    setters.setName(prefill?.name ?? "");
    setters.setKind(prefill?.signIn ? "signin" : "http");
    setters.setUrl(prefill?.url ?? "");
    setters.setHeaders([{ key: "Authorization", value: "" }]);
    setters.setCommand("");
    setters.setArgs([]);
    setters.setEnv([emptyHeaderRow()]);
    setters.setShareCaller(false);
    setters.setSubmitError(null);
    setters.setTestResult(null);
    setters.setTesting(false);

    return;
  }

  if (!detail) {
    return;
  }

  setters.setName(detail.name);
  setters.setKind(mcpServerKind(detail.transport, detail.usesOAuth));
  setters.setShareCaller(detail.shareCaller);
  setters.setSubmitError(null);
  setters.setTestResult(null);
  setters.setTesting(false);

  if (detail.transport === "stdio") {
    // SAFETY: The server detail response pairs config with its transport.
    const stdioConfig = detail.config as McpStdioConfig;
    setters.setCommand(stdioConfig.command);
    setters.setArgs(stdioConfig.args ?? []);
    setters.setEnv(recordToHeaderRows(stdioConfig.env));
    setters.setUrl("");
    setters.setHeaders([emptyHeaderRow()]);

    return;
  }

  // SAFETY: The server detail response pairs config with its transport.
  const httpConfig = detail.config as McpHttpConfig;
  setters.setUrl(httpConfig.url);
  setters.setHeaders(recordToHeaderRows(httpConfig.headers));
  setters.setCommand("");
  setters.setArgs([]);
  setters.setEnv([emptyHeaderRow()]);
}

function buildMcpServerRequest({
  transport,
  command,
  url,
  args,
  env,
  headers,
  name,
  isEdit,
  shareCaller,
  signIn,
  server,
}: {
  transport: McpTransport;
  command: string;
  url: string;
  args: string[];
  env: McpHeaderRow[];
  headers: McpHeaderRow[];
  name: string;
  isEdit: boolean;
  shareCaller: boolean;
  signIn: boolean;
  server?: McpServerSummary | null;
}): CreateMcpServerRequest {
  const activeTransport = resolveFormTransport(transport, command, url);

  if (activeTransport === "stdio") {
    const request: CreateMcpServerRequest = {
      config: {
        args: argsToArray(args) ?? (isEdit ? [] : undefined),
        command: command.trim(),
        env: headersToRecord(env, isEdit),
      },
      connect: false,
      name: name.trim(),
      shareCaller,
      transport: "stdio",
    };

    if (isEdit && server) {
      request.serverId = server.id;
    }

    return request;
  }

  const config: McpHttpConfig = { url: url.trim() };

  // The provider issues the credential, so there is no header to keep.
  if (!signIn) {
    config.headers = headersToRecord(headers, isEdit);
  }

  const request: CreateMcpServerRequest = {
    config,
    connect: false,
    name: name.trim(),
    shareCaller,
    transport: "http",
  };

  if (isEdit && server) {
    request.serverId = server.id;
  }

  // A server may list its tools without credentials and only refuse the tool
  // call, so the sign-in has to be asked for rather than waited on.
  if (signIn && !isEdit) {
    request.signIn = true;
  }

  return request;
}

function mcpConnectionTestResult(result: {
  ok: boolean;
  toolCount: number;
  error?: string;
  requiresAuthorization?: boolean;
  tools: CachedMcpToolSummary[];
}): McpTestResult {
  if (result.ok) {
    return {
      message:
        result.toolCount === 0
          ? "Connected, but no tools were returned."
          : `Connected. Found ${result.toolCount} tool${result.toolCount === 1 ? "" : "s"}.`,
      ok: true,
      requiresAuthorization: false,
      toolCount: result.toolCount,
      tools: result.tools,
    };
  }

  return {
    message: result.error ?? "Connection test failed.",
    ok: false,
    requiresAuthorization: result.requiresAuthorization === true,
    toolCount: 0,
    tools: [],
  };
}

function tryImportMcpJson(
  text: string,
  isEdit: boolean,
  transport: McpTransport,
  setters: Pick<
    McpFormSetters,
    | "setName"
    | "setKind"
    | "setCommand"
    | "setArgs"
    | "setEnv"
    | "setUrl"
    | "setHeaders"
    | "setSubmitError"
    | "setTestResult"
  >
): string | null {
  const result = parseMcpConfigJson(text);

  if (result === null) {
    return "Not a valid MCP server JSON config.";
  }

  if (!result.ok) {
    return result.error;
  }

  if (isEdit && result.server.transport !== transport) {
    return `Imported config uses ${result.server.transport}, but this server uses ${transport}.`;
  }

  applyImportedServer(result.server, setters);
  setters.setSubmitError(null);
  setters.setTestResult(null);

  return null;
}

/** Points the tab opened on submit at the sign-in page, or closes it when there is none. */
function sendSignInTab(tab: Window | null, url: string | undefined): boolean {
  if (!tab) {
    return false;
  }

  if (!url) {
    tab.close();

    return false;
  }

  tab.opener = null;
  tab.location.href = url;

  return true;
}

/** Changes when the form must be filled again: on open, and for new values. */
function mcpFormResetKey({
  open,
  prefill,
  server,
  detail,
}: {
  open: boolean;
  prefill?: McpServerProposal | null;
  server?: McpServerSummary | null;
  detail: ReturnType<typeof useMcpServerDetailQuery>["data"];
}): string {
  if (!open) {
    return "closed";
  }

  if (server) {
    return detail
      ? `edit-${server.id}-${detail.name}-${detail.transport}-${detail.shareCaller}`
      : `edit-${server.id}-loading`;
  }

  return prefill
    ? `create-${prefill.name}-${prefill.url}-${prefill.signIn}`
    : "create";
}

export function useMcpServerDialogState({
  open,
  busy,
  prefill,
  server,
  onSubmit,
}: {
  open: boolean;
  busy: boolean;
  /** Values a chat Connect card gives to a new server's form. */
  prefill?: McpServerProposal | null;
  server?: McpServerSummary | null;
  /** Return the response so a server that needs a browser sign-in can start it here. */
  onSubmit: (
    request: CreateMcpServerRequest
  ) => Promise<McpServerResponse | void>;
}) {
  const isEdit = server != null;

  const { data: detail, isLoading: loadingDetail } = useMcpServerDetailQuery(
    open && server ? server.id : null
  );

  const [name, setName] = useState(prefill?.name ?? "");

  const [kind, setKind] = useState<McpServerKind>(
    prefill?.signIn ? "signin" : "http"
  );

  const [url, setUrl] = useState(prefill?.url ?? "");
  const [headers, setHeaders] = useState<McpHeaderRow[]>([emptyHeaderRow()]);
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState<string[]>([]);
  const [env, setEnv] = useState<McpHeaderRow[]>([emptyHeaderRow()]);
  const [shareCaller, setShareCaller] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<McpTestResult | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importDraft, setImportDraft] = useState("");
  const [importError, setImportError] = useState<string | null>(null);

  const [pendingAuth, setPendingAuth] = useState<{
    name: string;
    opened: boolean;
    serverId: string;
    url: string;
  } | null>(null);

  const transport: McpTransport = kind === "stdio" ? "stdio" : "http";
  const signIn = kind === "signin";
  const idPrefix = server ? `mcp-edit-${server.id}` : "mcp-create";
  const loadingForm = isEdit && loadingDetail && !detail;
  const formDisabled = busy || testing || loadingForm;

  const requiredFields = [
    name,
    resolveFormTransport(transport, command, url) === "http" ? url : command,
  ];

  const canSubmit =
    !loadingForm && requiredFields.every((value) => value.trim().length > 0);

  const formResetKey = mcpFormResetKey({ detail, open, prefill, server });

  const [prevFormResetKey, setPrevFormResetKey] = useState(formResetKey);

  const formSetters: McpFormSetters = {
    setArgs,
    setCommand,
    setEnv,
    setHeaders,
    setImportDraft,
    setImportError,
    setImportOpen,
    setKind,
    setName,
    setShareCaller,
    setSubmitError,
    setTesting,
    setTestResult,
    setUrl,
  };

  if (formResetKey !== prevFormResetKey) {
    setPrevFormResetKey(formResetKey);
    setPendingAuth(null);
    applyMcpFormReset({ detail, open, prefill, server, setters: formSetters });
  }

  function buildRequest(): CreateMcpServerRequest {
    return buildMcpServerRequest({
      args,
      command,
      env,
      headers,
      isEdit,
      name,
      server,
      shareCaller,
      signIn,
      transport,
      url,
    });
  }

  function clearTestResult() {
    setTestResult(null);
  }

  function selectKind(next: McpServerKind) {
    setTestResult(null);
    setKind(next);

    if (next === "stdio") {
      setUrl("");

      return;
    }

    setCommand("");
  }

  async function handleTestConnection() {
    if (!canSubmit) {
      return;
    }

    setTesting(true);
    setSubmitError(null);
    setTestResult(null);

    try {
      const result = await client.testMcpServer(buildRequest());
      setTestResult(mcpConnectionTestResult(result));
    } catch (error) {
      setTestResult({
        message: formatError(error),
        ok: false,
        requiresAuthorization: false,
        toolCount: 0,
        tools: [],
      });
    } finally {
      setTesting(false);
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLFormElement>) {
    if (formDisabled) {
      return;
    }

    const text = event.clipboardData.getData("text/plain");
    const result = parseMcpConfigJson(text);

    if (result === null) {
      return;
    }

    event.preventDefault();
    tryImportMcpJson(text, isEdit, transport, formSetters);
  }

  function openImportDialog() {
    setImportDraft("");
    setImportError(null);
    setImportOpen(true);
  }

  function handleImportApply() {
    const error = tryImportMcpJson(importDraft, isEdit, transport, formSetters);

    if (error) {
      setImportError(error);
      setTestResult(null);

      return;
    }

    setImportOpen(false);
    setImportDraft("");
    setImportError(null);
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();

    if (!canSubmit || busy) {
      return;
    }

    setSubmitError(null);

    // Opened during the click: a tab opened after the request is a popup blocker's target.
    const signInTab = signIn && !isEdit ? window.open("", "_blank") : null;

    try {
      const response = await onSubmit(buildRequest());
      const opened = sendSignInTab(signInTab, response?.authorizationUrl);

      if (response?.authorizationUrl) {
        setPendingAuth({
          name: response.server.name,
          opened,
          serverId: response.server.id,
          url: response.authorizationUrl,
        });
      }
    } catch (error) {
      signInTab?.close();
      setSubmitError(
        error instanceof Error ? error.message : formatError(error)
      );
    }
  }

  return {
    args,
    canSubmit,
    clearTestResult,
    command,
    env,
    formDisabled,
    handleImportApply,
    handlePaste,
    handleSubmit,
    handleTestConnection,
    headers,
    idPrefix,
    importDraft,
    importError,
    importOpen,
    isEdit,
    kind,
    loadingForm,
    name,
    openImportDialog,
    pendingAuth,
    selectKind,
    setArgs,
    setCommand,
    setEnv,
    setHeaders,
    setImportDraft,
    setImportError,
    setImportOpen,
    setName,
    setShareCaller,
    setUrl,
    shareCaller,
    submitError,
    testing,
    testResult,
    transport,
    url,
  };
}
