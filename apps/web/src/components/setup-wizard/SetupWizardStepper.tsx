import { cn } from "@nakama/ui/utils";
import {
  SETUP_STEPS,
  type SetupStepId,
} from "@/components/setup-wizard/setup-wizard.shared";

interface SetupWizardStepperProps {
  currentStep: SetupStepId;
}

export function SetupWizardStepper({ currentStep }: SetupWizardStepperProps) {
  const next = SETUP_STEPS.find((step) => step.id === currentStep + 1);

  return (
    <nav aria-label="Setup progress" className="shrink-0">
      <ol className="sr-only">
        {SETUP_STEPS.map((step) => (
          <li
            aria-current={currentStep === step.id ? "step" : undefined}
            key={step.id}
          >
            {step.label}
            {currentStep > step.id
              ? ", completed"
              : currentStep === step.id
                ? ", current"
                : ", upcoming"}
          </li>
        ))}
      </ol>

      <div aria-hidden className="flex items-center gap-3">
        {next ? (
          <div className="hidden text-right sm:block">
            <p className="text-13 text-muted-foreground">Next</p>
            <p className="font-medium text-foreground text-sm">{next.label}</p>
          </div>
        ) : null}

        <div className="relative flex size-16 items-center justify-center">
          <svg
            className="absolute inset-0 size-full"
            fill="none"
            viewBox="0 0 64 64"
          >
            {SETUP_STEPS.map((step, index) => (
              <path
                className={cn(
                  "transition-colors",
                  currentStep >= step.id ? "stroke-primary" : "stroke-border"
                )}
                d="M37.96 4.64A28 28 0 0 1 59.36 26.04"
                key={step.id}
                strokeLinecap="round"
                strokeWidth="6"
                transform={`rotate(${index * 90} 32 32)`}
              />
            ))}
          </svg>
          <span className="font-semibold text-base text-foreground tabular-nums">
            {currentStep}/{SETUP_STEPS.length}
          </span>
        </div>
      </div>
    </nav>
  );
}
