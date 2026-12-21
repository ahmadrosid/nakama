import { hasActiveAgentQuestionnaire } from "@nakama/core/agent-questionnaire";
import type {
  AgentQuestionAnswer,
  AgentQuestionnaire,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import type { KeyboardEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type DraftAnswerState,
  isCustomChoice,
} from "@/components/chat/agent-questionnaire.shared";
import { AgentQuestionnaireNav } from "@/components/chat/agent-questionnaire-nav";
import { AgentQuestionnaireQuestion } from "@/components/chat/agent-questionnaire-question";

interface AgentQuestionnairePanelProps {
  disabled?: boolean;
  onSubmit: (answers: AgentQuestionAnswer[]) => void;
  questionnaire: AgentQuestionnaire | null;
}

export function AgentQuestionnairePanel({
  questionnaire,
  disabled = false,
  onSubmit,
}: AgentQuestionnairePanelProps) {
  const [answers, setAnswers] = useState<Record<string, DraftAnswerState>>({});
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const activeQuestionRef = useRef<HTMLDivElement | null>(null);
  const [syncedQuestionnaire, setSyncedQuestionnaire] = useState(questionnaire);

  if (questionnaire !== syncedQuestionnaire) {
    setSyncedQuestionnaire(questionnaire);

    if (questionnaire) {
      setAnswers(
        Object.fromEntries(
          questionnaire.questions.map((question) => [
            question.id,
            {
              customAnswer: "",
              selectedChoiceId: null,
              selectedChoiceLabel: null,
            },
          ])
        )
      );
      setCurrentQuestionIndex(0);
    } else {
      setAnswers({});
      setCurrentQuestionIndex(0);
    }
  }

  const resolvedAnswers = useMemo(() => {
    if (!questionnaire) {
      return [];
    }

    return questionnaire.questions.map((question) => {
      const state = answers[question.id];

      const customChoice = question.choices.find((choice) =>
        isCustomChoice(choice)
      );

      const useCustomAnswer =
        (question.allowCustomAnswer || Boolean(customChoice)) &&
        (state?.customAnswer.trim().length ?? 0) > 0;

      const answer = useCustomAnswer
        ? (state?.customAnswer.trim() ?? "")
        : (state?.selectedChoiceLabel ?? "");

      return {
        answer,
        choiceId: useCustomAnswer
          ? undefined
          : (state?.selectedChoiceId ?? undefined),
        prompt: question.prompt,
        questionId: question.id,
      };
    });
  }, [answers, questionnaire]);

  const activeQuestionId = hasActiveAgentQuestionnaire(questionnaire)
    ? questionnaire?.questions[currentQuestionIndex]?.id
    : null;

  useEffect(() => {
    if (!activeQuestionId) {
      return;
    }

    const focusTarget = window.requestAnimationFrame(() => {
      const activeQuestionElement = activeQuestionRef.current;

      if (!activeQuestionElement) {
        return;
      }

      const input = activeQuestionElement.querySelector<HTMLInputElement>(
        "input:not(:disabled)"
      );

      const selectedOption =
        activeQuestionElement.querySelector<HTMLButtonElement>(
          "button[data-question-option='true'][data-selected='true']:not(:disabled)"
        );

      const firstOption =
        activeQuestionElement.querySelector<HTMLButtonElement>(
          "button[data-question-option='true']:not(:disabled)"
        );

      (selectedOption ?? firstOption ?? input)?.focus();
    });

    return () => window.cancelAnimationFrame(focusTarget);
  }, [activeQuestionId]);

  if (!hasActiveAgentQuestionnaire(questionnaire)) {
    return null;
  }

  const activeQuestionnaire = questionnaire!;
  const activeQuestion = activeQuestionnaire.questions[currentQuestionIndex]!;

  const activeState = answers[activeQuestion.id] ?? {
    customAnswer: "",
    selectedChoiceId: null,
    selectedChoiceLabel: null,
  };

  const canGoPrevious = currentQuestionIndex > 0;

  const canGoNext =
    currentQuestionIndex < activeQuestionnaire.questions.length - 1;

  const activeAnswer =
    resolvedAnswers[currentQuestionIndex]?.answer.trim() ?? "";

  const canSubmit = resolvedAnswers.some(
    (answer) => answer.answer.trim().length > 0
  );

  const canContinue = canGoNext ? activeAnswer.length > 0 : canSubmit;

  function handleContinue(): void {
    if (disabled || !canContinue) {
      return;
    }

    if (canGoNext) {
      setCurrentQuestionIndex((current) => current + 1);

      return;
    }

    onSubmit(resolvedAnswers);
  }

  function selectChoice(choiceIndex: number): void {
    const choice = activeQuestion.choices[choiceIndex];

    if (!choice) {
      return;
    }

    setAnswers((current) => ({
      ...current,
      [activeQuestion.id]: {
        customAnswer: isCustomChoice(choice) ? activeState.customAnswer : "",
        selectedChoiceId: choice.id,
        selectedChoiceLabel: choice.label,
      },
    }));
  }

  function selectChoiceByOffset(offset: number): void {
    if (disabled || activeQuestion.choices.length === 0) {
      return;
    }

    const selectedIndex = activeQuestion.choices.findIndex(
      (choice) => choice.id === activeState.selectedChoiceId
    );

    const nextIndex =
      selectedIndex === -1
        ? offset > 0
          ? 0
          : activeQuestion.choices.length - 1
        : (selectedIndex + offset + activeQuestion.choices.length) %
          activeQuestion.choices.length;

    selectChoice(nextIndex);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      selectChoiceByOffset(1);

      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      selectChoiceByOffset(-1);

      return;
    }

    const isTyping = event.target instanceof HTMLInputElement;

    if (!isTyping && /^[1-9]$/.test(event.key)) {
      event.preventDefault();

      if (!disabled) {
        selectChoice(Number(event.key) - 1);
      }

      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleContinue();
    }
  }

  function handleSkip(): void {
    if (canGoNext) {
      setCurrentQuestionIndex((current) => current + 1);

      return;
    }

    onSubmit(resolvedAnswers);
  }

  return (
    <div className="w-full max-w-xl">
      <section
        aria-label="Agent questions"
        className="rounded-2xl border border-border bg-background"
      >
        <AgentQuestionnaireNav
          answered={resolvedAnswers.map(
            (answer) => answer.answer.trim().length > 0
          )}
          currentQuestionIndex={currentQuestionIndex}
        />
        <div className="space-y-4 px-4 pb-4" onKeyDown={handleKeyDown}>
          <div key={activeQuestion.id} ref={activeQuestionRef}>
            <AgentQuestionnaireQuestion
              disabled={disabled}
              onStateChange={(nextState) =>
                setAnswers((current) => ({
                  ...current,
                  [activeQuestion.id]: nextState,
                }))
              }
              question={activeQuestion}
              state={activeState}
            />
          </div>
          <div className="flex items-center justify-between">
            <button
              className="text-muted-foreground text-sm transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
              disabled={disabled}
              onClick={handleSkip}
              type="button"
            >
              Skip
            </button>
            <div className="flex items-center gap-2">
              {canGoPrevious ? (
                <Button
                  disabled={disabled}
                  onClick={() =>
                    setCurrentQuestionIndex((current) => current - 1)
                  }
                  type="button"
                  variant="outline"
                >
                  Back
                </Button>
              ) : null}
              <Button
                disabled={disabled || !canContinue}
                onClick={handleContinue}
                type="button"
              >
                {canGoNext ? "Continue" : "Submit"}
              </Button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

export function AgentQuestionnaireAnswers({
  answers,
}: {
  answers: AgentQuestionAnswer[];
}) {
  return (
    <section
      aria-label="Agent questions"
      className="w-full max-w-2xl rounded-xl border border-border bg-background px-3 py-3"
    >
      <p className="font-medium text-sm">Questions · Confirmed</p>
      <div className="mt-3 space-y-3">
        {answers.map((entry, index) => (
          <div key={entry.questionId}>
            <p className="font-medium text-sm">
              {index + 1}. {entry.prompt}
            </p>
            <p className="mt-1 whitespace-pre-wrap text-muted-foreground text-sm">
              {entry.answer || "Skipped"}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}
