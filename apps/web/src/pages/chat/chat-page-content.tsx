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
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { PromptInputProvider } from "@/components/ai-elements/prompt-input";
import {
  CodeChangesCard,
  CodeChangesControl,
} from "@/components/CodeModeChanges";
import {
  CodePlanBridge,
  CodePlanCard,
  CodePlanControl,
  type CodePlanDraft,
} from "@/components/CodeModePlan";
import { CodeRunProvider } from "@/components/CodeModeRunBlock";
import { CodeSimulatorButton } from "@/components/chat/code-simulator-panel";
import { CodeTerminalButton } from "@/components/CodeModeTerminal";
import { AgentTodoPanel } from "@/components/chat/AgentTodoPanel";
import { ArtifactStreamingPanelBridge } from "@/components/chat/artifact-streaming-panel-bridge";
import { BrowserLiveViewPanelBridge } from "@/components/chat/browser-live-view-panel-bridge";
import { ChatCognitoControl } from "@/components/chat/chat-cognito-control";
import { ChatComposer } from "@/components/chat/chat-composer";
import {
  ChatMessageList,
  type SaveCaseReply,
} from "@/components/chat/chat-message-list";
import { SubAgentsButton } from "@/components/chat/sub-agent-panel";
import { SaveRegressionCaseDialog } from "@/components/regression-cases";
import { UserContextEditorDialog } from "@/components/UserContextCard";
import { ChatAttachmentPanelProvider } from "@/context/chat-attachment-panel-context";
import { useAuth } from "@/context/use-auth";
import { useChatUsageVisible } from "@/hooks/use-chat-usage-visible";
import { usePostTurnSkillReviewOverlay } from "@/hooks/use-post-turn-skill-review-overlay";
import { formatSessionChannelLabel } from "@/lib/chat-history";
import { sumChatUsage } from "@/lib/chat-usage";
import { planComposerProps } from "@/lib/code-mode";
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
    health,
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
    sendMessage,
    stopStreaming,
    agentPlan,
    canPlan,
    planMode,
    setPlanMode,
    promptHistoryRef,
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

  const composer = (
    <>
      {readOnlyBanner}
      <ChatComposer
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
        modelPickerTriggerRef={modelPickerTriggerRef}
        onBtw={onBtw}
        onConnectProvider={() => setProviderDialogOpen(true)}
        onEditQueuedMessage={editQueuedMessage}
        onModelChange={handleModelChange}
        onRemoveQueuedMessage={removeQueuedMessage}
        onSendQueuedMessageNow={sendQueuedMessageNow}
        onStop={stopStreaming}
        onSubmit={(text, files) => {
          void sendMessage(text, files);
        }}
        onThinkingEffortChange={handleThinkingEffortChange}
        optionsBelow={sessionChannel === "code"}
        {...planComposerProps({
          channel: sessionChannel,
          readOnly: readOnlySession || !session || !canPlan,
          placeholder: isEmptyState ? composerEntry.placeholder : undefined,
          plan: agentPlan,
          planMode,
          setPlanMode: (on) => {
            if (on) {
              void setPlanMode(true);
            } else {
              setClearPlanSessionId(session?.id);
            }
          },
        })}
        primarySupportsVision={activeModelSupportsVision}
        profileId={profileId}
        profileModelId={extractModelId(currentModelSelection)}
        promptHistoryRef={promptHistoryRef}
        providerConfigured={health?.providerConfigured}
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
      key={`${composerDraftKey}:${composerEntry.revision}`}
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
      <Dialog
        onOpenChange={(open) => {
          if (!open) {
            setClearPlanSessionId(undefined);
          }
        }}
        open={
          clearPlanSessionId !== undefined && clearPlanSessionId === session?.id
        }
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Clear plan?</DialogTitle>
            <DialogDescription>
              Clear the saved plan and pending questions. The chat stays in Plan
              mode.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={() => setClearPlanSessionId(undefined)}
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                setClearPlanSessionId(undefined);
                void setPlanMode(false);
              }}
            >
              Clear plan
            </Button>
          </DialogFooter>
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
    agentPlan,
    agentPlanWrites,
    approveAgentPlan,
    planReview,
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
    reviewAgentPlan,
    saveAgentPlan,
    sendMessage,
    session,
    sessionChannel,
    showThinking,
    turnStartedAt,
  } = state;

  const [localPlanDraft, setLocalPlanDraft] = useState<{
    sessionId: string;
    draft: CodePlanDraft;
  }>();

  const planDraft =
    localPlanDraft?.sessionId === session?.id
      ? (localPlanDraft?.draft ?? null)
      : null;

  const updatePlanDraft = useCallback(
    (draft: CodePlanDraft | null) => {
      if (draft && session) {
        setLocalPlanDraft({ draft, sessionId: session.id });
      } else {
        setLocalPlanDraft(undefined);
      }
    },
    [session]
  );

  const agentActivity = useAgentActivity(
    busy,
    messages,
    lastSuccessfulTurnAt,
    session?.id ?? "new"
  );

  const { caseTarget, openCase, setCaseDraft } = useChatCaseDraft(
    session?.id,
    profileId,
    cognito
  );

  // Cognito chats are not kept, so neither is their open panel.
  const rememberId = session && !cognito ? session.id : undefined;
  const modelLabel = renderModelLabel(currentModelSelection);

  // A new element each render would render every turn again.
  const planAnswers = useMemo(
    () =>
      messages
        .flatMap((message) => message.questionnaireAnswers ?? [])
        .slice(-15),
    [messages]
  );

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
        <CodePlanCard
          answers={planAnswers}
          channel={sessionChannel}
          draft={planDraft}
          onApprove={busy || readOnlySession ? undefined : approveAgentPlan}
          onDraftChange={updatePlanDraft}
          onReview={
            busy || readOnlySession || agentQuestionnaire
              ? undefined
              : reviewAgentPlan
          }
          onSave={saveAgentPlan}
          plan={agentPlan}
          review={planReview}
        />
        <CodeChangesCard
          busy={busy}
          channel={sessionChannel}
          session={session}
        />
      </>
    ),
    [
      agentPlan,
      approveAgentPlan,
      reviewAgentPlan,
      planReview,
      planDraft,
      planAnswers,
      updatePlanDraft,
      readOnlySession,
      agentQuestionnaire,
      agentTodos,
      busy,
      saveAgentPlan,
      session,
      sessionChannel,
    ]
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
        codePanelActions={
          session && sessionChannel === "code" ? (
            <>
              <CodePlanControl
                answers={planAnswers}
                draft={planDraft}
                onApprove={
                  busy || readOnlySession ? undefined : approveAgentPlan
                }
                onDraftChange={updatePlanDraft}
                onReview={
                  busy || readOnlySession || agentQuestionnaire
                    ? undefined
                    : reviewAgentPlan
                }
                onSave={saveAgentPlan}
                plan={agentPlan}
                review={planReview}
              />
              <CodeChangesControl
                busy={busy}
                channel={sessionChannel}
                inPanel
                sessionId={session.id}
              />
              <CodeTerminalButton
                channel={sessionChannel}
                sessionId={session.id}
                withShortcut={false}
              />
            </>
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
          answers={planAnswers}
          channel={sessionChannel}
          draft={planDraft}
          onApprove={busy || readOnlySession ? undefined : approveAgentPlan}
          onDraftChange={updatePlanDraft}
          onReview={
            busy || readOnlySession || agentQuestionnaire
              ? undefined
              : reviewAgentPlan
          }
          onSave={saveAgentPlan}
          plan={agentPlan}
          review={planReview}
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
                <>
                  {cognitoToggle}
                  {sessionChannel === "code" ? (
                    <CodePlanControl
                      answers={planAnswers}
                      draft={planDraft}
                      onApprove={
                        busy || readOnlySession ? undefined : approveAgentPlan
                      }
                      onDraftChange={updatePlanDraft}
                      onReview={
                        busy || readOnlySession || agentQuestionnaire
                          ? undefined
                          : reviewAgentPlan
                      }
                      onSave={saveAgentPlan}
                      plan={agentPlan}
                      review={planReview}
                    />
                  ) : null}
                  <CodeChangesControl
                    busy={busy}
                    channel={sessionChannel}
                    sessionId={session.id}
                  />
                  <SubAgentsButton
                    channel={sessionChannel}
                    messages={messages}
                    modelLabel={modelLabel}
                    profileId={profileId}
                  />
                  <CodeTerminalButton
                    channel={sessionChannel}
                    sessionId={session.id}
                  />
                  <CodeSimulatorButton
                    channel={sessionChannel}
                    sessionId={session.id}
                  />
                  <ChatStatusButton />
                </>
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
                  streamActive={busy}
                  turnStartedAt={turnStartedAt}
                  workStreamActive={turnStartedAt !== null}
                />
              </CodeRunProvider>
            </div>

            <div className="sticky bottom-0 z-10 mt-auto w-full shrink-0 bg-background/95 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur supports-[backdrop-filter]:bg-background/85 sm:pt-4 sm:pb-4">
              <div className="mx-auto w-full max-w-3xl">{composer}</div>
            </div>
          </div>
          {caseTarget && openCase ? (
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
          ) : null}
        </ChatPageColumn>
      </ChatAttachmentPanelProvider>
    </ChatStatusProvider>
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
