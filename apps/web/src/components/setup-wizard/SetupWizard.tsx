import { cn } from "@nakama/ui/utils";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { SetupStepAccount } from "@/components/setup-wizard/SetupStepAccount";
import { SetupStepOrganization } from "@/components/setup-wizard/SetupStepOrganization";
import { SetupStepProvider } from "@/components/setup-wizard/SetupStepProvider";
import { SetupStepUserContext } from "@/components/setup-wizard/SetupStepUserContext";
import { SetupWizardStepper } from "@/components/setup-wizard/SetupWizardStepper";
import {
  clearStoredAccountDraft,
  loadStoredAccountDraft,
  type SetupAccountDraft,
  type SetupStepId,
  type SetupWizardProps,
  saveStoredAccountDraft,
} from "@/components/setup-wizard/setup-wizard.shared";
import { useAppContext } from "@/context/use-app-context";
import { markProviderSetupSeen } from "@/lib/code-mode";
import { pathForPage } from "@/lib/navigation";

/** Larger fields and main button in every step, also in the forms the steps share with Settings. */
const SETUP_FIELDS_CLASS = cn(
  "[&_:is([data-slot=input],[data-slot=input-group],[data-slot=popover-trigger],[data-slot=select-trigger])]:h-11.5",
  "[&_:is([data-slot=input],[data-slot=input-group],[data-slot=popover-trigger],[data-slot=select-trigger],[data-slot=textarea])]:rounded-xl",
  "[&_:is([data-slot=input],[data-slot=input-group-control],[data-slot=popover-trigger],[data-slot=select-trigger],[data-slot=textarea])]:px-4",
  "[&_:is([data-slot=input],[data-slot=input-group-control],[data-slot=popover-trigger],[data-slot=select-trigger],[data-slot=textarea])]:text-base",
  "[&_[type=submit]]:h-12 [&_[type=submit]]:rounded-xl [&_[type=submit]]:px-5 [&_[type=submit]]:text-base"
);

const NEXT_STEP: Record<SetupStepId, SetupStepId> = {
  1: 2,
  2: 3,
  3: 4,
  4: 4,
};

const PREVIOUS_STEP: Record<SetupStepId, SetupStepId> = {
  1: 1,
  2: 1,
  3: 2,
  4: 3,
};

export function SetupWizard({ onComplete }: SetupWizardProps) {
  const navigate = useNavigate();
  const { health } = useAppContext();
  const userAlreadyConfigured = health?.userConfigured === true;
  const firstStep: SetupStepId = userAlreadyConfigured ? 3 : 1;
  const [currentStep, setCurrentStep] = useState<SetupStepId>(firstStep);

  const [accountDraft, setAccountDraft] = useState<SetupAccountDraft | null>(
    null
  );

  const [storedDraft] = useState(loadStoredAccountDraft);

  useEffect(() => {
    if (!userAlreadyConfigured && currentStep === 2 && !accountDraft) {
      setCurrentStep(1);
    }
  }, [currentStep, accountDraft, userAlreadyConfigured]);

  const goNext = useCallback(() => {
    setCurrentStep((prev) => NEXT_STEP[prev]);
  }, []);

  const goSkip = useCallback(() => {
    setCurrentStep((prev) => NEXT_STEP[prev]);
  }, []);

  const goBack = useCallback(() => {
    setCurrentStep((prev) => {
      if (prev <= firstStep) {
        return firstStep;
      }

      return PREVIOUS_STEP[prev];
    });
  }, [firstStep]);

  const handleComplete = useCallback(() => {
    markProviderSetupSeen();

    if (onComplete) {
      onComplete();
    } else {
      navigate(pathForPage("chat"), { replace: true });
    }
  }, [navigate, onComplete]);

  const handleStepAdvance = useCallback(() => {
    if (currentStep >= 4) {
      handleComplete();
    } else {
      goNext();
    }
  }, [currentStep, goNext, handleComplete]);

  const handleSkip = useCallback(() => {
    if (currentStep >= 4) {
      handleComplete();
    } else {
      goSkip();
    }
  }, [currentStep, goSkip, handleComplete]);

  const heading =
    currentStep === 1
      ? "Create your admin account"
      : currentStep === 2
        ? "Create your organization"
        : currentStep === 3
          ? "Add an AI provider"
          : "Tell us about yourself";

  function renderStep(): ReactNode {
    switch (currentStep) {
      case 1:
        return (
          <SetupStepAccount
            initialDraft={accountDraft ?? storedDraft}
            onNext={(account) => {
              saveStoredAccountDraft(account);
              setAccountDraft(account);
              goNext();
            }}
          />
        );
      case 2:
        if (!accountDraft) {
          return null;
        }

        return (
          <SetupStepOrganization
            account={accountDraft}
            onBack={goBack}
            onNext={() => {
              clearStoredAccountDraft();
              handleStepAdvance();
            }}
          />
        );
      case 3:
        return (
          <SetupStepProvider
            onNext={() => handleStepAdvance()}
            onSkip={handleSkip}
          />
        );
      case 4:
        return (
          <SetupStepUserContext
            onBack={goBack}
            onNext={handleStepAdvance}
            onSkip={handleSkip}
          />
        );
      default:
        throw new Error(`Unexpected setup step: ${currentStep}`);
    }
  }

  return (
    <div className="space-y-8">
      <div className="flex items-end justify-between gap-4">
        <h1 className="max-w-65 font-semibold text-[2rem] text-foreground leading-9 tracking-[-0.0375em]">
          {heading}
        </h1>
        <SetupWizardStepper currentStep={currentStep} />
      </div>

      <div className={SETUP_FIELDS_CLASS} key={currentStep}>
        {renderStep()}
      </div>
    </div>
  );
}
