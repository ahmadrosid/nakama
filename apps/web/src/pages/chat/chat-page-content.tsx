import {
  formatAgentQuestionnaireAnswersMessage,
  hasActiveAgentQuestionnaire,
} from "@nakama/core/agent-questionnaire";
import type { AgentTodo } from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@nakama/ui/dialog";
import { Spinner } from "@nakama/ui/spinner";
import { cn } from "@nakama/ui/utils";
import { PlusSignIcon } from "hugeicons-react";
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";
import { PromptInputProvider } from "@/components/ai-elements/prompt-input";
import { CodeSessionFolder } from "@/components/CodeModeBranches";
import {
  CodeChangesCard,
  CodeChangesTab,
  useCodeChanges,
  useCodeChangesShortcut,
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
  CodeTerminalTab,
  useCodeTerminalShortcut,
  useShowTerminalPanel,
} from "@/components/CodeModeTerminal";
import { AgentTodoPanel } from "@/components/chat/AgentTodoPanel";
import { ArtifactStreamingPanelBridge } from "@/components/chat/artifact-streaming-panel-bridge";
import { FailedTurnCard } from "@/components/chat/assistant-tool-group";
import {
  CodePanelRows,
  SidePanelToggle,
} from "@/components/chat/attachment-detail-panel";
import {
  BackgroundJobsButton,
  useShowBackgroundJobsPanel,
} from "@/components/chat/background-jobs-panel";
import { BrowserLiveViewPanelBridge } from "@/components/chat/browser-live-view-panel-bridge";
import { ChatCognitoControl } from "@/components/chat/chat-cognito-control";
import { ChatComposer, RetryModelMenu } from "@/components/chat/chat-composer";
import { ChatMessageList } from "@/components/chat/chat-message-list";
import { ChatProfileSwitcher } from "@/components/chat/chat-profile-switcher";
import {
  useOpenSimulatorForAgent,
  useShowSimulatorPanel,
} from "@/components/chat/code-simulator-panel";
import { PermissionRequestCard } from "@/components/chat/permission-request-card";
import { SubAgentsButton } from "@/components/chat/sub-agent-panel";
import { UserContextEditorDialog } from "@/components/UserContextCard";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { CodeOpenTabsContext } from "@/context/chat-attachment-panel-context-shared";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { useChatUsageVisible } from "@/hooks/use-chat-usage-visible";
import { usePostTurnSkillReviewOverlay } from "@/hooks/use-post-turn-skill-review-overlay";
import { formatSessionChannelLabel } from "@/lib/chat-history";
import { sumChatUsage } from "@/lib/chat-usage";
import {
  codeChatSessionId,
  isCodeModeAvailable,
  planComposerProps,
} from "@/lib/code-mode";
import { extractModelId } from "@/lib/models";
import {
  ChatGoalPrompt,
  ChatSetupChecklist,
  ChatSetupFinding,
  ChatSetupPill,
} from "@/pages/chat/chat-onboarding";
import {
  lastFailedTurn,
  shouldShowCognitoControl,
} from "@/pages/chat/chat-page.shared";
import {
  ChatPageColumn,
  ChatPhoneHeader,
  ChatSessionBar,
  ChatWelcome,
  NewChatTopBar,
} from "@/pages/chat/chat-page-layout";
import {
  ChatStatusArtifactOpener,
  ChatStatusButton,
  ChatStatusMenuItem,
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
    agentQuestionnaire,
    answerPermission,
    canPlan,
    permission,
    permissionRequest,
    planMode,
    promptHistoryRef,
    setPlanMode,
    startPlan,
  } = state;

  const [providerDialogOpen, setProviderDialogOpen] = useState(false);
  const [clearPlanSessionId, setClearPlanSessionId] = useState<string>();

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

  const modelLabel = renderModelLabel(currentModelSelection);

  const phoneSwitcher = (
    <ChatProfileSwitcher
      activeProfile={activeProfile}
      disabled={busy}
      modelLabel={modelLabel}
      onProfileSwitch={handleProfileSwitch}
      profileId={profileId}
      profiles={profiles}
      variant="header"
    />
  );

  const plan = useCodePlanProps(state);

  const codePanelTabs = renderCodePanelTabs(state, plan);
  const sidePanelToggle = renderSidePanelToggle(state);

  const { visible: showUsage } = useChatUsageVisible();
  const sessionUsage = useMemo(() => sumChatUsage(messages), [messages]);

  const { banner: skillReviewBanner } = usePostTurnSkillReviewOverlay({
    lastSuccessfulTurnAt,
    profile: activeProfile,
    readOnlySession,
    sessionChannel,
    sessionId: session?.id ?? null,
  });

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
      <LastTurnFailure state={state} />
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
        onBtw={onBtw}
        onConnectProvider={() => setProviderDialogOpen(true)}
        onEditQueuedMessage={editQueuedMessage}
        onModelChange={handleModelChange}
        onRemoveQueuedMessage={removeQueuedMessage}
        onSendQueuedMessageNow={sendQueuedMessageNow}
        onStop={stopStreaming}
        onSubmit={submitComposer}
        onThinkingEffortChange={handleThinkingEffortChange}
        {...planComposerProps({
          channel: sessionChannel,
          onLeavePlanMode: () => {
            // Leaving deletes both, so ask when there is something to lose.
            if (agentPlan || hasActiveAgentQuestionnaire(agentQuestionnaire)) {
              setClearPlanSessionId(session?.id);
            } else {
              void setPlanMode(false);
            }
          },
          onPlan: startPlan,
          readOnly: readOnlySession || !session || !canPlan,
          permission,
          permissionRequest,
          placeholder: isEmptyState ? composerEntry.placeholder : undefined,
          plan: agentPlan,
          planMode,
        })}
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
      <SessionFolder
        busy={busy}
        channel={sessionChannel}
        sessionId={session?.id}
      />
    </>
  );

  const content = isEmptyState ? (
    <ChatAttachmentPanelProvider
      below={below}
      codePanelTabs={codePanelTabs}
      key={session?.id ?? "new"}
      sidePanelToggle={sidePanelToggle}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <NewChatTopBar
          toggle={
            <EmptyChatActions cognitoToggle={cognitoToggle} state={state} />
          }
        />
        <ChatPageColumn centered>
          {cognitoLocked ? null : (
            <ChatPhoneHeader switcher={phoneSwitcher}>
              {cognitoToggle}
            </ChatPhoneHeader>
          )}
          <div className="mx-auto mb-12 flex w-full max-w-3xl flex-col gap-1 max-sm:mb-0 max-sm:min-h-0 max-sm:flex-1 max-sm:justify-center max-sm:pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <EmptyChatBody onboarding={onboarding}>
              <ChatWelcome
                cognito={cognito}
                onProfileSwitch={handleProfileSwitch}
                onSend={(text) => void submitComposer(text, [])}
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
      codePanelTabs={codePanelTabs}
      // A side chat has no header, so its status button sits here on phones.
      cognitoControl={
        cognitoLocked ? cognitoControl("sm:hidden", <ChatStatusButton />) : null
      }
      cognitoToggle={cognitoToggle}
      composer={composer}
      phoneSwitcher={phoneSwitcher}
      plan={plan}
      showSessionBar={!cognitoLocked}
      showUsage={showUsage}
      sidePanelToggle={sidePanelToggle}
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
      <ClearPlanDialog
        onClear={() => void setPlanMode(false)}
        onClose={() => setClearPlanSessionId(undefined)}
        open={
          clearPlanSessionId !== undefined && clearPlanSessionId === session?.id
        }
      />
    </PromptInputProvider>
  );
}

/** Says why the last reply stopped, and retries it on this or another model. */
function LastTurnFailure({ state }: { state: ChatPageState }) {
  const {
    branchingMessageId,
    busy,
    composerDisabled,
    handleRetryWithModel,
    handleTryAgainMessage,
    messages,
    providerModelGroups,
    renderModelLabel,
  } = state;

  const failed = lastFailedTurn(messages);

  if (!failed) {
    return null;
  }

  const { failedModel } = failed;
  const disabled = busy || composerDisabled || branchingMessageId !== null;

  return (
    <FailedTurnCard
      disabled={disabled}
      key={failed.id}
      message={failed}
      modelLabel={failedModel ? renderModelLabel(failedModel) : null}
      onRetry={() => void handleTryAgainMessage(failed)}
      switchModel={
        <RetryModelMenu
          disabled={disabled}
          failedModel={failedModel}
          groups={providerModelGroups}
          onSelect={(model) => void handleRetryWithModel(failed, model)}
        />
      }
    />
  );
}

function ClearPlanDialog({
  onClear,
  onClose,
  open,
}: {
  onClear: () => void;
  onClose: () => void;
  open: boolean;
}) {
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Clear plan?</DialogTitle>
          <DialogDescription>
            Turning off plan mode deletes the saved plan and open questions.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onClose} variant="outline">
            Cancel
          </Button>
          <Button
            onClick={() => {
              onClose();
              onClear();
            }}
          >
            Clear plan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The buttons in the title row of a chat with no messages. */
function EmptyChatActions({
  cognitoToggle,
  state,
}: {
  cognitoToggle: ReactNode;
  state: ChatPageState;
}) {
  const sessionId = codeChatSessionId(state.session, state.sessionChannel);

  return (
    <div className="flex items-center gap-1">
      {cognitoToggle}
      {sessionId ? (
        <CodeSidePanelButton inPageHeader sessionId={sessionId} />
      ) : null}
    </div>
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
  codePanelTabs,
  cognitoControl,
  cognitoToggle,
  composer,
  phoneSwitcher,
  plan,
  showSessionBar,
  showUsage,
  sidePanelToggle,
  state,
}: {
  below?: ReactNode;
  codePanelTabs: ReactNode;
  cognitoControl: ReactNode;
  cognitoToggle: ReactNode;
  composer: ReactNode;
  phoneSwitcher: ReactNode;
  plan: CodePlanProps;
  showSessionBar: boolean;
  showUsage: boolean;
  sidePanelToggle: ReactNode;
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
    conversationKey,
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

  const agentActivity = useAgentActivity(
    busy,
    messages,
    lastSuccessfulTurnAt,
    session?.id ?? "new"
  );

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
    <ChatStatusProvider data={statusData} key={conversationKey}>
      <ChatAttachmentPanelProvider
        below={below}
        codePanelTabs={codePanelTabs}
        key={conversationKey}
        rememberId={rememberId}
        sidePanelToggle={sidePanelToggle}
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
              phoneActions={cognitoToggle}
              phoneMenu={<ChatStatusMenuItem />}
              phoneSwitcher={phoneSwitcher}
              profile={activeProfile}
              profileId={profileId}
              sessionId={session.id}
            />
          ) : null}
          {/* Holds the bar's place, so a sent message does not move down when
              its session arrives. */}
          {!session && showSessionBar && messages.length > 0 ? (
            <div className="-mx-6 shrink-0">
              <ChatPhoneHeader switcher={phoneSwitcher}>
                {cognitoToggle}
              </ChatPhoneHeader>
              <NewChatTopBar toggle={cognitoToggle} />
            </div>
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
                  listKey={conversationKey}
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
                  onSubmitQuestionnaire={(answers) => {
                    void sendMessage(
                      formatAgentQuestionnaireAnswersMessage(answers),
                      [],
                      { questionnaireAnswers: answers }
                    );
                  }}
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
        </ChatPageColumn>
      </ChatAttachmentPanelProvider>
    </ChatStatusProvider>
  );
}

function SessionFolder({
  busy,
  channel,
  sessionId,
}: {
  busy: boolean;
  channel: ChatPageState["sessionChannel"];
  sessionId: string | undefined;
}) {
  const showChanges = useShowChangesPanel(sessionId ?? "");

  return sessionId && channel === "code" && isCodeModeAvailable() ? (
    <CodeSessionFolder
      busy={busy}
      key={sessionId}
      onViewChanges={showChanges}
      sessionId={sessionId}
    />
  ) : null;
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

/** Undefined, not an empty element: a panel with no tabs shows its title. */
function renderCodePanelTabs(
  { session, sessionChannel }: ChatPageState,
  plan: CodePlanProps
) {
  return session && hasCodePanels(sessionChannel) ? (
    <CodePanelTabs plan={plan} sessionId={session.id} />
  ) : undefined;
}

/** Undefined outside Code: a panel then shows its own close button. */
function renderSidePanelToggle({ session, sessionChannel }: ChatPageState) {
  return session && hasCodePanels(sessionChannel) ? (
    <CodeSidePanelButton sessionId={session.id} />
  ) : undefined;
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

/** The panel list of a Code chat with a session. */
function CodePanelList({ sessionId }: { sessionId: string }) {
  const changes = useCodeChanges(sessionId, {}).data;
  const showChanges = useShowChangesPanel(sessionId);
  const showTerminal = useShowTerminalPanel(sessionId);
  const jobs = useShowBackgroundJobsPanel(sessionId);
  const showSimulator = useShowSimulatorPanel(sessionId);

  return (
    <CodePanelRows
      changes={changes}
      onChanges={() => showChanges()}
      onJobs={jobs.showPanel}
      onSimulator={showSimulator ?? undefined}
      onTerminal={() => showTerminal()}
      simulator={showSimulator !== null}
    />
  );
}

/**
 * Opens the panel list. Closes the open panel, unless it is a Plan, Changes
 * or Terminal tab: from those it opens the list.
 */
export function CodeSidePanelButton({
  inPageHeader = false,
  sessionId,
}: {
  /** Hides the button while a panel is open: the panel's header has it. */
  inPageHeader?: boolean;
  sessionId: string;
}) {
  const { activeId, isOpen } = useChatAttachmentPanel();
  const { closePanel, openTabs } = useContext(CodeOpenTabsContext);
  const showPanels = useShowCodePanels(sessionId);
  const showsTab = activeId !== null && openTabs.includes(activeId);

  if (!isCodeModeAvailable() || (inPageHeader && isOpen)) {
    return null;
  }

  return (
    <SidePanelToggle
      isOpen={isOpen}
      onClick={isOpen && !showsTab ? closePanel : showPanels}
    />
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
      {/* The Terminal panel's own + opens a new terminal. On a wide screen
          the Side panel button opens the list; on a narrow one the panel
          covers that button. */}
      {activeId === "code-terminal" ? null : (
        <Button
          aria-label="Open a panel"
          aria-pressed={listOpen}
          className={cn(
            "shrink-0 text-muted-foreground md:hidden",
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

  // These panels have no button here: the Side panel button lists them.
  useCodeChangesShortcut({ busy, channel: sessionChannel, sessionId });
  useCodeTerminalShortcut({ channel: sessionChannel, sessionId });
  useOpenSimulatorForAgent({ channel: sessionChannel, sessionId });

  return (
    <>
      {cognitoToggle}
      {sessionChannel === "code" ? <CodePlanControl {...plan} /> : null}
      <SubAgentsButton
        channel={sessionChannel}
        messages={messages}
        modelLabel={modelLabel}
        profileId={profileId}
      />
      <BackgroundJobsButton channel={sessionChannel} sessionId={sessionId} />
      <ChatStatusButton />
      {sessionChannel === "code" ? (
        <CodeSidePanelButton inPageHeader sessionId={sessionId} />
      ) : null}
    </>
  );
}
