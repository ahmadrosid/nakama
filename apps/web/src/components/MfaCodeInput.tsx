import { Input } from "@nakama/ui/input";
import { cn } from "@nakama/ui/utils";

const CODE_LENGTH = 6;

export function MfaCodeInput({
  id,
  invalid = false,
  phoneCells = false,
  value,
  onChange,
}: {
  id: string;
  invalid?: boolean;
  /** On a phone, show the code in one cell for each digit. */
  phoneCells?: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  const code = value.replace(/\D/g, "").slice(0, CODE_LENGTH);

  const input = (
    <Input
      aria-invalid={invalid || undefined}
      aria-label="6-digit authentication code"
      autoComplete="one-time-code"
      // The one real field lies over the cells, so paste and autofill work.
      className={
        phoneCells
          ? "max-sm:absolute max-sm:inset-0 max-sm:h-full max-sm:opacity-0"
          : undefined
      }
      id={id}
      inputMode="numeric"
      maxLength={CODE_LENGTH}
      onChange={(event) =>
        onChange(event.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH))
      }
      placeholder="Enter a 6-digit code"
      value={code}
    />
  );

  return phoneCells ? (
    <div className="group relative">
      <div aria-hidden className="flex gap-2 sm:hidden">
        {Array.from({ length: CODE_LENGTH }, (_, index) => (
          <span
            className={cn(
              "flex h-16 flex-1 items-center justify-center rounded-2xl border bg-background font-semibold text-2xl",
              invalid ? "border-destructive" : "border-transparent",
              index === Math.min(code.length, CODE_LENGTH - 1) &&
                "group-focus-within:border-primary"
            )}
            // oxlint-disable-next-line react/no-array-index-key -- The cells are fixed positions of the code.
            key={index}
          >
            {code[index]}
          </span>
        ))}
      </div>
      {input}
    </div>
  ) : (
    input
  );
}
