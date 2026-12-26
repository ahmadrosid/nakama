import {
  formatAgentQuestionnaireAnswersMessage,
  hasActiveAgentQuestionnaire,
} from "@nakama/core/agent-questionnaire";
import type { AgentTodo } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Spinner } from "@nakama/ui/spinner";
import { cn } from "@nakama/ui/utils";
import {
  ComputerTerminal01Icon,
  GitCompareIcon,
  PlusSignIcon,
  SidebarRightIcon,
  SmartPhone01Icon,
  WorkflowSquare01Icon,
} from "hugeicons-react";
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { PromptInputProvider } from "@/components/ai-elements/prompt-input";
import {
  CodeChangesCard,
  CodeChangesControl,
  CodeChangesTab,
  useCodeChanges,
  useShowChangesPanel,
} from "@/components/CodeModeChanges";
import {
  CodePlanBridge,
  CodePlanCard,
  CodePlanControl,
  type CodePlanDraft,
  CodePlanTab,
} from "@/components/CodeModePlan";
import { CodeRunProvider } from "@/components/CodeModeRunBlock";
import {
  CodeTerminalButton,
  CodeTerminalTab,
  useShowTerminalPanel,
} from "@/components/CodeModeTerminal";
import { AgentTodoPanel } from "@/components/chat/AgentTodoPanel";
import { ArtifactStreamingPanelBridge } from "@/components/chat/artifact-streaming-panel-bridge";
import {
  BackgroundJobsButton,
  useShowBackgroundJobsPanel,
} from "@/components/chat/background-jobs-panel";
import { BrowserLiveViewPanelBridge } from "@/components/chat/browser-live-view-panel-bridge";
import { ChatCognitoControl } from "@/components/chat/chat-cognito-control";
import { ChatComposer } from "@/components/chat/chat-composer";
import {
  ChatMessageList,
  type SaveCaseReply,
} from "@/components/chat/chat-message-list";
import {
  CodeSimulatorButton,
  useShowSimulatorPanel,
} from "@/components/chat/code-simulator-panel";
import { PermissionRequestCard } from "@/components/chat/permission-request-card";
import { SubAgentsButton } from "@/components/chat/sub-agent-panel";
import { SaveRegressionCaseDialog } from "@/components/regression-cases";
import { UserContextEditorDialog } from "@/components/UserContextCard";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { CodeOpenTabsContext } from "@/context/chat-attachment-panel-context-shared";
import { useAuth } from "@/context/use-auth";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { useChatUsageVisible } from "@/hooks/use-chat-usage-visible";
import { usePostTurnSkillReviewOverlay } from "@/hooks/use-post-turn-skill-review-overlay";
import { formatSessionChannelLabel } from "@/lib/chat-history";
import { sumChatUsage } from "@/lib/chat-usage";
import {
  isCodeModeAvailable,
  isMacPlatform,
  planComposerProps,
} from "@/lib/code-mode";
import { extractModelId } from "@/lib/models";
import { canAccessIntegrationsPage } from "@/lib/navigation";
import {
  ChatGoalPrompt,
  ChatSetupChecklist,
  ChatSetupFinding,
  ChatSetupPill,
} from "@/pages/chat/chat-onboarding";
import { shouldShowCognitoControl } from "@/pages/chat/chat-page.shared";
import {
  ChatPageColumn,
  ChatSessionBar,
  ChatWelcome,
  NewChatTopBar,
} from "@/pages/chat/chat-page-layout";
import {
  ChatStatusArtifactOpener,
  ChatStatusButton,
  ChatStatusProvider,
  ChatStatusShortcut,
} from "@/pages/chat/chat-status-panel";
import { useAgentActivity } from "@/pages/chat/use-agent-activity";
import {
  type Onboarding,
  useOnboarding,
} from "@/pages/chat/use-chat-onboarding";
import type { ChatPageState } from "@/pages/chat/use-chat-page";

const NO_TODOS: AgentTodo[] = [];

const ProviderSetupForm = lazy(async () => ({
  default: (await import("@/components/ProviderSetupForm")).ProviderSetupForm,
}));

export function ChatPageContent({
  below,
  cognitoLocked = false,
  onBtw,
  ...state
}: ChatPageState & {
  below?: ReactNode;
  /** Cognito cannot be turned off here: no toggle, no cognito surface. */
  cognitoLocked?: boolean;
  onBtw?: (question: string) => void;
}) {
  const {
    session,
    messages,
    profileId,
    profiles,
    activeProfile,
    agentCommands,
    availableSkills,
    chatStatus,
    busy,
    lastSuccessfulTurnAt,
    canStop,
    error,
    composerDraftKey,
    composerEntry,
    queuedMessages,
    editQueuedMessage,
    removeQueuedMessage,
    sendQueuedMessageNow,
    showOfflineHint,
    providerConfigured,
    providerModelGroups,
    currentModelSelection,
    activeModelSupportsVision,
    thinkingEffortVisible,
    thinkingEffort,
    thinkingEffortDisabled,
    thinkingEffortOptions,
    readOnlySession,
    isEmptyState,
    composerDisabled,
    sessionChannel,
    contextUsage,
    handleProfileSwitch,
    handleModelChange,
    handleThinkingEffortChange,
    renderModelLabel,
    cognito,
    handleCognitoChange,
    stopStreaming,
    submitComposer,
    agentPlan,
    answerPermission,
    canPlan,
    permission,
    permissionRequest,
    planMode,
    promptHistoryRef,
  } = state;

  const [providerDialogOpen, setProviderDialogOpen] = useState(false);

  const onboarding = useOnboarding({
    cognito,
    cognitoLocked,
    isEmptyState,
    profileId,
    readOnlySession,
  });

  const cognitoToggle =
    !cognitoLocked && shouldShowCognitoControl(cognito, isEmptyState) ? (
      <ChatCognitoControl
        cognito={cognito}
        disabled={busy || readOnlySession}
        onCognitoChange={handleCognitoChange}
      />
    ) : null;

  // Pinned to the column's top-right corner, which is the top right of the
  // screen area. The backdrop keeps it readable over a scrolling transcript.
  const cognitoControl = (className?: string, extra?: ReactNode) =>
    cognitoToggle || extra ? (
      <div
        className={cn(
          "absolute top-2 right-3 z-20 rounded-full backdrop-blur sm:right-6",
          className
        )}
      >
        {cognitoToggle}
        {extra}
      </div>
    ) : null;

  const { visible: showUsage } = useChatUsageVisible();
  const sessionUsage = useMemo(() => sumChatUsage(messages), [messages]);

  const { banner: skillReviewBanner } = usePostTurnSkillReviewOverlay({
    lastSuccessfulTurnAt,
    profile: activeProfile,
    readOnlySession,
    sessionChannel,
    sessionId: session?.id ?? null,
  });

  const modelPickerTriggerRef = useRef<HTMLButtonElement>(null);

  const readOnlyBanner = readOnlySession ? (
    <p className="mb-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-muted-foreground text-sm">
      View-only {formatSessionChannelLabel(sessionChannel)} conversation. Reply
      from {formatSessionChannelLabel(sessionChannel)}.
    </p>
  ) : null;

  // A new draft starts the composer over. The transcript stays mounted: a remount
  // here would render the old chat again before the next one is even requested.
  const composerKey = `${composerDraftKey}:${composerEntry.revision}`;

  const composer = (
    <>
      {readOnlyBanner}
      <PermissionRequestCard
        key={permissionRequest?.id}
        onAnswer={answerPermission}
        request={permissionRequest}
      />
      <ChatComposer
        agentCommands={agentCommands}
        availableSkills={availableSkills}
        busy={busy}
        canStop={canStop}
        chatStatus={chatStatus}
        className={
          isEmptyState && !error
            ? "z-10 py-0 [&>p:first-child]:min-h-0"
            : "z-10 py-0"
        }
        contextUsage={contextUsage}
        currentModelSelection={currentModelSelection}
        disabled={composerDisabled}
        draftStorageKey={composerDraftKey}
        error={error}
        headerNotice={skillReviewBanner}
        key={composerKey}
        modelPickerTriggerRef={modelPickerTriggerRef}
        onBtw={onBtw}
        onConnectProvider={() => setProviderDialogOpen(true)}
        onEditQueuedMessage={editQueuedMessage}
        onModelChange={handleModelChange}
        onRemoveQueuedMessage={removeQueuedMessage}
        onSendQueuedMessageNow={sendQueuedMessageNow}
        onStop={stopStreaming}
        onSubmit={submitComposer}
        onThinkingEffortChange={handleThinkingEffortChange}
        optionsBelow={sessionChannel === "code"}
        {...planComposerProps({
          channel: sessionChannel,
          readOnly: readOnlySession || !session || !canPlan,
          permissionRequest,
          placeholder: isEmptyState ? composerEntry.placeholder : undefined,
          plan: agentPlan,
          planMode,
        })}
        permission={permission}
        primarySupportsVision={activeModelSupportsVision}
        profileId={profileId}
        profileModelId={extractModelId(currentModelSelection)}
        promptHistoryRef={promptHistoryRef}
        providerConfigured={providerConfigured}
        providerModelGroups={providerModelGroups}
        queuedMessages={queuedMessages}
        renderModelLabel={renderModelLabel}
        sessionUsage={sessionUsage}
        showOfflineHint={showOfflineHint}
        showTips={isEmptyState}
        thinkingEffort={thinkingEffort}
        thinkingEffortDisabled={thinkingEffortDisabled}
        thinkingEffortOptions={thinkingEffortOptions}
        thinkingEffortVisible={thinkingEffortVisible}
      />
    </>
  );

  const content = isEmptyState ? (
    <ChatAttachmentPanelProvider below={below} key={session?.id ?? "new"}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <NewChatTopBar toggle={cognitoToggle} />
        <ChatPageColumn centered>
          {cognitoControl("sm:hidden")}
          <div className="mx-auto mb-12 flex w-full max-w-3xl flex-col gap-1">
            <EmptyChatBody onboarding={onboarding}>
              <ChatWelcome
                cognito={cognito}
                onProfileSwitch={handleProfileSwitch}
                profile={activeProfile}
                profileId={profileId}
                profileSwitchDisabled={busy}
                profiles={profiles}
              />
              {composer}
            </EmptyChatBody>
          </div>
        </ChatPageColumn>
      </div>
    </ChatAttachmentPanelProvider>
  ) : (
    <ChatConversation
      below={below}
      // The session bar is hidden on phones, so the status button sits here.
      cognitoControl={cognitoControl("sm:hidden", <ChatStatusButton />)}
      cognitoToggle={cognitoToggle}
      composer={composer}
      onSwitchModel={() => modelPickerTriggerRef.current?.click()}
      showSessionBar={!cognitoLocked}
      showUsage={showUsage}
      state={state}
    />
  );

  return (
    <PromptInputProvider
      initialInput={composerEntry.initialInput}
      resetKey={composerKey}
    >
      {content}
      <Dialog onOpenChange={setProviderDialogOpen} open={providerDialogOpen}>
        <DialogContent className="w-[min(96vw,56rem)] grid-cols-1 sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Connect provider</DialogTitle>
          </DialogHeader>
          <Suspense fallback={<Spinner className="size-6" />}>
            <ProviderSetupForm
              onSuccess={() => setProviderDialogOpen(false)}
              showHeading={false}
              submitLabel="Connect provider"
            />
          </Suspense>
        </DialogContent>
      </Dialog>
    </PromptInputProvider>
  );
}

/** Swaps the welcome and composer for the onboarding step that is active. */
function EmptyChatBody({
  children,
  onboarding,
}: {
  children: ReactNode;
  onboarding: Onboarding;
}) {
  const dialog = (
    <UserContextEditorDialog
      onOpenChange={onboarding.setAboutYouOpen}
      onSaved={onboarding.markAboutYouSaved}
      open={onboarding.aboutYouOpen}
    />
  );

  switch (onboarding.view) {
    case "goal":
      return (
        <ChatGoalPrompt
          error={onboarding.goalError}
          onSave={onboarding.saveGoal}
          onSkip={onboarding.skipGoal}
          saving={onboarding.savingGoal}
        />
      );
    case "finding":
      return <ChatSetupFinding goal={onboarding.goal} />;
    case "checklist":
      return (
        <>
          <ChatSetupChecklist
            busyKey={onboarding.busyKey}
            error={onboarding.actionError}
            goal={onboarding.goal}
            onAction={onboarding.runAction}
            onFinish={onboarding.finish}
            onSkipRest={onboarding.skipRest}
            rows={onboarding.rows}
          />
          {dialog}
        </>
      );
    default:
      return (
        <>
          {onboarding.pill ? (
            <ChatSetupPill
              done={onboarding.pill.done}
              onOpen={onboarding.openChecklist}
              total={onboarding.pill.total}
            />
          ) : null}
          {children}
        </>
      );
  }
}

function ChatConversation({
  below,
  cognitoControl,
  cognitoToggle,
  composer,
  onSwitchModel,
  showSessionBar,
  showUsage,
  state,
}: {
  below?: ReactNode;
  cognitoControl: ReactNode;
  cognitoToggle: ReactNode;
  composer: ReactNode;
  onSwitchModel: () => void;
  showSessionBar: boolean;
  showUsage: boolean;
  state: ChatPageState;
}) {
  const {
    activeProfile,
    agentPlanWrites,
    agentQuestionnaire,
    agentTodos,
    branchingMessageId,
    busy,
    cognito,
    contextUsage,
    currentModelSelection,
    handleBranchMessage,
    handleEditMessage,
    handleTryAgainMessage,
    lastSuccessfulTurnAt,
    messages,
    profileId,
    queuedMessages,
    readOnlySession,
    renderModelLabel,
    sendMessage,
    session,
    sessionChannel,
    showThinking,
    turnStartedAt,
  } = state;

  const plan = useCodePlanProps(state);

  const agentActivity = useAgentActivity(
    busy,
    messages,
    lastSuccessfulTurnAt,
    session?.id ?? "new"
  );

  const caseDraft = useChatCaseDraft(session?.id, profileId, cognito);
  const { caseTarget, setCaseDraft } = caseDraft;

  // Cognito chats are not kept, so neither is their open panel.
  const rememberId = session && !cognito ? session.id : undefined;
  const modelLabel = renderModelLabel(currentModelSelection);

  const changesCard = useMemo(
    () => (
      <>
        <AgentTodoPanel
          todos={
            hasActiveAgentQuestionnaire(agentQuestionnaire)
              ? NO_TODOS
              : agentTodos
          }
        />
        <CodePlanCard {...plan} channel={sessionChannel} />
        <CodeChangesCard
          busy={busy}
          channel={sessionChannel}
          session={session}
        />
      </>
    ),
    [plan, agentQuestionnaire, agentTodos, busy, session, sessionChannel]
  );

  const statusData = useMemo(
    () => ({
      busy,
      channel: sessionChannel,
      contextUsage,
      messages,
      modelLabel,
      profile: activeProfile,
      profileId,
    }),
    [
      activeProfile,
      busy,
      contextUsage,
      messages,
      modelLabel,
      profileId,
      sessionChannel,
    ]
  );

  return (
    <ChatStatusProvider data={statusData} key={session?.id ?? "new"}>
      <ChatAttachmentPanelProvider
        below={below}
        codePanelTabs={
          session && hasCodePanels(sessionChannel) ? (
            <CodePanelTabs plan={plan} sessionId={session.id} />
          ) : undefined
        }
        key={session?.id ?? "new"}
        rememberId={rememberId}
      >
        <ArtifactStreamingPanelBridge
          messages={messages}
          profileId={profileId}
        />
        <ChatStatusArtifactOpener />
        <CodePlanBridge
          {...plan}
          channel={sessionChannel}
          writes={agentPlanWrites}
        />
        <ChatStatusShortcut />
        <BrowserLiveViewPanelBridge
          messages={messages}
          sessionId={session?.id}
        />
        <ChatPageColumn>
          {cognitoControl}
          {session && showSessionBar ? (
            <ChatSessionBar
              actions={
                <ChatSessionActions
                  cognitoToggle={cognitoToggle}
                  modelLabel={modelLabel}
                  plan={plan}
                  sessionId={session.id}
                  state={state}
                />
              }
              activity={agentActivity}
              cognito={cognito}
              profile={activeProfile}
              profileId={profileId}
              sessionId={session.id}
            />
          ) : null}
          <div className="mx-auto flex min-h-0 w-full flex-1 flex-col">
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <CodeRunProvider
                channel={sessionChannel}
                readOnly={readOnlySession}
                session={session}
              >
                <ChatMessageList
                  actionsDisabled={busy || readOnlySession}
                  branchingMessageId={branchingMessageId}
                  contentClassName="mx-auto w-full max-w-3xl px-4"
                  lastWorkFooter={changesCard}
                  messages={messages}
                  modelLabel={
                    currentModelSelection
                      ? renderModelLabel(currentModelSelection)
                      : null
                  }
                  onBranchMessage={(message) =>
                    void handleBranchMessage(message)
                  }
                  onContinueToolSetup={async (setupId) => {
                    await sendMessage(
                      `Build the approved tool setup ${setupId}. Use this setupId with create_tool to connect the saved credentials and selected agent.`,
                      []
                    );
                  }}
                  onEditMessage={(message, text) =>
                    void handleEditMessage(message, text)
                  }
                  onRetryMessage={(message) =>
                    void handleTryAgainMessage(message)
                  }
                  onSaveAsCase={
                    caseTarget
                      ? (reply) =>
                          setCaseDraft({
                            ...reply,
                            sessionId: caseTarget.sessionId,
                          })
                      : undefined
                  }
                  onSubmitQuestionnaire={(answers) => {
                    void sendMessage(
                      formatAgentQuestionnaireAnswersMessage(answers),
                      [],
                      { questionnaireAnswers: answers }
                    );
                  }}
                  onSwitchModel={onSwitchModel}
                  profileId={profileId}
                  questionnaire={
                    !busy && queuedMessages.length === 0
                      ? agentQuestionnaire
                      : null
                  }
                  sessionId={session?.id}
                  showThinking={showThinking}
                  showUsage={showUsage}
                  // Not `busy`: a chat that only loads keeps its reply buttons,
                  // or every row grows when the load ends.
                  streamActive={turnStartedAt !== null}
                  turnStartedAt={turnStartedAt}
                />
              </CodeRunProvider>
            </div>

            <div className="sticky bottom-0 z-10 mt-auto w-full shrink-0 bg-background/95 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur supports-[backdrop-filter]:bg-background/85 sm:pt-4 sm:pb-4">
              <div className="mx-auto w-full max-w-3xl">{composer}</div>
            </div>
          </div>
          <ChatCaseDialog {...caseDraft} />
        </ChatPageColumn>
      </ChatAttachmentPanelProvider>
    </ChatStatusProvider>
  );
}

type CodePlanProps = ReturnType<typeof useCodePlanProps>;

/** The props every Code plan surface shares, with the unsaved plan edit. */
function useCodePlanProps(state: ChatPageState) {
  const {
    agentPlan,
    agentQuestionnaire,
    approveAgentPlan,
    busy,
    messages,
    planReview,
    readOnlySession,
    reviewAgentPlan,
    saveAgentPlan,
    session,
  } = state;

  const [localPlanDraft, setLocalPlanDraft] = useState<{
    sessionId: string;
    draft: CodePlanDraft;
  }>();

  const draft =
    localPlanDraft?.sessionId === session?.id
      ? (localPlanDraft?.draft ?? null)
      : null;

  const onDraftChange = useCallback(
    (next: CodePlanDraft | null) => {
      if (next && session) {
        setLocalPlanDraft({ draft: next, sessionId: session.id });
      } else {
        setLocalPlanDraft(undefined);
      }
    },
    [session]
  );

  // A new element each render would render every turn again.
  const answers = useMemo(
    () =>
      messages
        .flatMap((message) => message.questionnaireAnswers ?? [])
        .slice(-15),
    [messages]
  );

  const locked = busy || readOnlySession;

  return useMemo(
    () => ({
      answers,
      draft,
      onApprove: locked ? undefined : approveAgentPlan,
      onDraftChange,
      onReview: locked || agentQuestionnaire ? undefined : reviewAgentPlan,
      onSave: saveAgentPlan,
      plan: agentPlan,
      review: planReview,
    }),
    [
      answers,
      draft,
      locked,
      approveAgentPlan,
      onDraftChange,
      agentQuestionnaire,
      reviewAgentPlan,
      saveAgentPlan,
      agentPlan,
      planReview,
    ]
  );
}

const PANELS_ID = "code-panels";

/** Changes and Terminal work only in the desktop app. */
function hasCodePanels(channel: ChatPageState["sessionChannel"]) {
  return channel === "code" && isCodeModeAvailable();
}

/** Opens the list of the panels a Code chat can show. */
function useShowCodePanels(sessionId: string) {
  const { show } = useChatAttachmentPanel();

  return () =>
    show({
      bodyClassName: "flex min-h-0 flex-col p-0",
      content: <CodePanelList sessionId={sessionId} />,
      id: PANELS_ID,
      title: "Panels",
    });
}

/** The panels a Code chat can show, each with its shortcut. */
function CodePanelList({ sessionId }: { sessionId: string }) {
  const changes = useCodeChanges(sessionId, {}).data;
  const showChanges = useShowChangesPanel(sessionId);
  const showTerminal = useShowTerminalPanel(sessionId);
  const jobs = useShowBackgroundJobsPanel(sessionId);
  const showSimulator = useShowSimulatorPanel(sessionId);
  const mac = isMacPlatform();

  const items = [
    {
      counts: changes,
      icon: GitCompareIcon,
      label: "Changes",
      open: () => showChanges(),
      shortcut: mac ? "⇧⌘D" : "Ctrl+Shift+D",
    },
    {
      icon: ComputerTerminal01Icon,
      label: "Terminal",
      open: () => showTerminal(),
      shortcut: mac ? "⌘J" : "Ctrl+J",
    },
    {
      icon: WorkflowSquare01Icon,
      label: "Background jobs",
      open: jobs.showPanel,
    },
    ...(showSimulator
      ? [{ icon: SmartPhone01Icon, label: "Simulator", open: showSimulator }]
      : []),
  ];

  return (
    <div className="grid flex-1 place-items-center overflow-y-auto p-4">
      <ul className="flex w-full max-w-64 flex-col gap-1">
        {items.map(({ counts, icon: Icon, label, open, shortcut }) => (
          <li key={label}>
            <button
              className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm hover:bg-muted/60"
              onClick={open}
              type="button"
            >
              <Icon aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 truncate">{label}</span>
              {counts && counts.added + counts.removed > 0 ? (
                <span className="shrink-0 text-xs tabular-nums">
                  <span className="text-diff-add">+{counts.added}</span>{" "}
                  <span className="text-diff-del">−{counts.removed}</span>
                </span>
              ) : null}
              {shortcut ? (
                <kbd className="ml-auto shrink-0 font-sans text-muted-foreground text-xs">
                  {shortcut}
                </kbd>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Opens the panel list, or closes the open panel. */
function CodeSidePanelButton({ sessionId }: { sessionId: string }) {
  const { isOpen } = useChatAttachmentPanel();
  const { closePanel } = useContext(CodeOpenTabsContext);
  const showPanels = useShowCodePanels(sessionId);

  if (!isCodeModeAvailable()) {
    return null;
  }

  return (
    <Button
      aria-label="Side panel"
      aria-pressed={isOpen}
      className={cn(
        "text-muted-foreground",
        isOpen && "bg-accent text-foreground"
      )}
      onClick={isOpen ? closePanel : showPanels}
      size="icon-sm"
      title="Side panel"
      variant="ghost"
    >
      <SidebarRightIcon aria-hidden className="size-4" />
    </Button>
  );
}

/** Plan, Changes and Terminal tabs in the header of a Code chat panel. */
function CodePanelTabs({
  plan,
  sessionId,
}: {
  plan: CodePlanProps;
  sessionId: string;
}) {
  const { activeId } = useChatAttachmentPanel();
  const showPanels = useShowCodePanels(sessionId);
  const listOpen = activeId === PANELS_ID;

  return (
    <>
      <CodePlanTab {...plan} />
      <CodeChangesTab sessionId={sessionId} />
      <CodeTerminalTab sessionId={sessionId} />
      {/* The Terminal panel's own + opens a new terminal. */}
      {activeId === "code-terminal" ? null : (
        <Button
          aria-label="Open a panel"
          aria-pressed={listOpen}
          className={cn(
            "shrink-0 text-muted-foreground",
            listOpen && "bg-muted/80 text-foreground"
          )}
          onClick={() => (listOpen ? undefined : showPanels())}
          size="icon-sm"
          variant="ghost"
        >
          <PlusSignIcon aria-hidden className="size-4" />
        </Button>
      )}
    </>
  );
}

/** The buttons in the chat session bar. */
function ChatSessionActions({
  cognitoToggle,
  modelLabel,
  plan,
  sessionId,
  state,
}: {
  cognitoToggle: ReactNode;
  modelLabel: ReturnType<ChatPageState["renderModelLabel"]>;
  plan: CodePlanProps;
  sessionId: string;
  state: ChatPageState;
}) {
  const { busy, messages, profileId, sessionChannel } = state;

  return (
    <>
      {cognitoToggle}
      {sessionChannel === "code" ? <CodePlanControl {...plan} /> : null}
      <CodeChangesControl
        busy={busy}
        channel={sessionChannel}
        sessionId={sessionId}
      />
      <SubAgentsButton
        channel={sessionChannel}
        messages={messages}
        modelLabel={modelLabel}
        profileId={profileId}
      />
      <BackgroundJobsButton channel={sessionChannel} sessionId={sessionId} />
      <CodeTerminalButton channel={sessionChannel} sessionId={sessionId} />
      <CodeSimulatorButton channel={sessionChannel} sessionId={sessionId} />
      <ChatStatusButton />
      {sessionChannel === "code" ? (
        <CodeSidePanelButton sessionId={sessionId} />
      ) : null}
    </>
  );
}

function ChatCaseDialog({
  caseTarget,
  openCase,
  setCaseDraft,
}: ReturnType<typeof useChatCaseDraft>) {
  if (!(caseTarget && openCase)) {
    return null;
  }

  return (
    <SaveRegressionCaseDialog
      expectedResult={openCase.expectedResult}
      onOpenChange={(open) => {
        if (!open) {
          setCaseDraft(null);
        }
      }}
      open
      profileId={caseTarget.profileId}
      source={{
        messageIndex: openCase.messageIndex,
        sourceId: caseTarget.sessionId,
        sourceType: "session",
      }}
    />
  );
}

/** The reply a member is saving as a test case, and where it saves. */
function useChatCaseDraft(
  sessionId: string | undefined,
  profileId: ChatPageState["profileId"],
  cognito: boolean
) {
  const { activeOrg } = useAuth();

  // Tied to the chat it came from: the page does not remount between chats.
  const [caseDraft, setCaseDraft] = useState<
    (SaveCaseReply & { sessionId: string }) | null
  >(null);

  // Cognito chats are never stored, so there is no run to save.
  const caseTarget =
    canAccessIntegrationsPage(activeOrg?.role) &&
    sessionId &&
    profileId &&
    !cognito
      ? { profileId, sessionId }
      : null;

  const openCase =
    caseDraft && caseDraft.sessionId === caseTarget?.sessionId
      ? caseDraft
      : null;

  return { caseTarget, openCase, setCaseDraft };
}
