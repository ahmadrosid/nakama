import type { ProviderModelOption } from "@nakama/core/contract";
import { cn } from "@nakama/ui/utils";
import { AiChipIcon } from "hugeicons-react";
import { type ReactNode, useId } from "react";
import { ACP_AGENT_LABELS } from "@/lib/acp-settings";
import { DeepSeekLogo, OllamaLogo, OpenAILogo } from "./model-maker-logos";

function LogoFrame({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-muted outline outline-1 outline-black/10 -outline-offset-1 dark:outline-white/10",
        className
      )}
    >
      {children}
    </span>
  );
}

// Codex mark from @lobehub/icons-static-svg 1.107.0 (MIT), without its tile.
function CodexLogo({ className }: { className?: string }) {
  const gradientId = useId();

  return (
    <svg
      aria-hidden
      className={className}
      viewBox="3 2 18 20"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient
          gradientUnits="userSpaceOnUse"
          id={gradientId}
          x1="12"
          x2="12"
          y1="3"
          y2="21"
        >
          <stop stopColor="#B1A7FF" />
          <stop offset=".5" stopColor="#7A9DFF" />
          <stop offset="1" stopColor="#3941FF" />
        </linearGradient>
      </defs>
      <path
        d="M9.064 3.344a4.578 4.578 0 012.285-.312c1 .115 1.891.54 2.673 1.275.01.01.024.017.037.021a.09.09 0 00.043 0 4.55 4.55 0 013.046.275l.047.022.116.057a4.581 4.581 0 012.188 2.399c.209.51.313 1.041.315 1.595a4.24 4.24 0 01-.134 1.223.123.123 0 00.03.115c.594.607.988 1.33 1.183 2.17.289 1.425-.007 2.71-.887 3.854l-.136.166a4.548 4.548 0 01-2.201 1.388.123.123 0 00-.081.076c-.191.551-.383 1.023-.74 1.494-.9 1.187-2.222 1.846-3.711 1.838-1.187-.006-2.239-.44-3.157-1.302a.107.107 0 00-.105-.024c-.388.125-.78.143-1.204.138a4.441 4.441 0 01-1.945-.466 4.544 4.544 0 01-1.61-1.335c-.152-.202-.303-.392-.414-.617a5.81 5.81 0 01-.37-.961 4.582 4.582 0 01-.014-2.298.124.124 0 00.006-.056.085.085 0 00-.027-.048 4.467 4.467 0 01-1.034-1.651 3.896 3.896 0 01-.251-1.192 5.189 5.189 0 01.141-1.6c.337-1.112.982-1.985 1.933-2.618.212-.141.413-.251.601-.33.215-.089.43-.164.646-.227a.098.098 0 00.065-.066 4.51 4.51 0 01.829-1.615 4.535 4.535 0 011.837-1.388zm3.482 10.565a.637.637 0 000 1.272h3.636a.637.637 0 100-1.272h-3.636zM8.462 9.23a.637.637 0 00-1.106.631l1.272 2.224-1.266 2.136a.636.636 0 101.095.649l1.454-2.455a.636.636 0 00.005-.64L8.462 9.23z"
        fill={`url(#${gradientId})`}
      />
    </svg>
  );
}

function ClaudeLogo({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={className}
      preserveAspectRatio="xMidYMid"
      viewBox="0 0 256 257"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="m50.228 170.321 50.357-28.257.843-2.463-.843-1.361h-2.462l-8.426-.518-28.775-.778-24.952-1.037-24.175-1.296-6.092-1.297L0 125.796l.583-3.759 5.12-3.434 7.324.648 16.202 1.101 24.304 1.685 17.629 1.037 26.118 2.722h4.148l.583-1.685-1.426-1.037-1.101-1.037-25.147-17.045-27.22-18.017-14.258-10.37-7.713-5.25-3.888-4.925-1.685-10.758 7-7.713 9.397.649 2.398.648 9.527 7.323 20.35 15.75L94.817 91.9l3.889 3.24 1.555-1.102.195-.777-1.75-2.917-14.453-26.118-15.425-26.572-6.87-11.018-1.814-6.61c-.648-2.723-1.102-4.991-1.102-7.778l7.972-10.823L71.42 0 82.05 1.426l4.472 3.888 6.61 15.101 10.694 23.786 16.591 32.34 4.861 9.592 2.592 8.879.973 2.722h1.685v-1.556l1.36-18.211 2.528-22.36 2.463-28.776.843-8.1 4.018-9.722 7.971-5.25 6.222 2.981 5.12 7.324-.713 4.73-3.046 19.768-5.962 30.98-3.889 20.739h2.268l2.593-2.593 10.499-13.934 17.628-22.036 7.778-8.749 9.073-9.657 5.833-4.601h11.018l8.1 12.055-3.628 12.443-11.342 14.388-9.398 12.184-13.48 18.147-8.426 14.518.778 1.166 2.01-.194 30.46-6.481 16.462-2.982 19.637-3.37 8.88 4.148.971 4.213-3.5 8.62-20.998 5.184-24.628 4.926-36.682 8.685-.454.324.519.648 16.526 1.555 7.065.389h17.304l32.21 2.398 8.426 5.574 5.055 6.805-.843 5.184-12.962 6.611-17.498-4.148-40.83-9.721-14-3.5h-1.944v1.167l11.666 11.406 21.387 19.314 26.767 24.887 1.36 6.157-3.434 4.86-3.63-.518-23.526-17.693-9.073-7.972-20.545-17.304h-1.36v1.814l4.73 6.935 25.017 37.59 1.296 11.536-1.814 3.76-6.481 2.268-7.13-1.297-14.647-20.544-15.1-23.138-12.185-20.739-1.49.843-7.194 77.448-3.37 3.953-7.778 2.981-6.48-4.925-3.436-7.972 3.435-15.749 4.148-20.544 3.37-16.333 3.046-20.285 1.815-6.74-.13-.454-1.49.194-15.295 20.999-23.267 31.433-18.406 19.702-4.407 1.75-7.648-3.954.713-7.064 4.277-6.286 25.47-32.405 15.36-20.092 9.917-11.6-.065-1.686h-.583L44.07 198.125l-12.055 1.555-5.185-4.86.648-7.972 2.463-2.593 20.35-13.999-.064.065Z"
        fill="#D97757"
      />
    </svg>
  );
}

function OpenCodeLogo({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={className}
      fill="none"
      viewBox="96 96 320 320"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        className="fill-muted-foreground/25"
        d="M320 224V352H192V224H320Z"
      />
      <path
        className="fill-foreground"
        clipRule="evenodd"
        d="M384 416H128V96H384V416ZM320 160H192V352H320V160Z"
        fillRule="evenodd"
      />
    </svg>
  );
}

function CursorLogo({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={className}
      viewBox="0 0 466.73 532.09"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        className="fill-foreground"
        d="M457.43,125.94L244.42,2.96c-6.84-3.95-15.28-3.95-22.12,0L9.3,125.94c-5.75,3.32-9.3,9.46-9.3,16.11v247.99c0,6.65,3.55,12.79,9.3,16.11l213.01,122.98c6.84,3.95,15.28,3.95,22.12,0l213.01-122.98c5.75-3.32,9.3-9.46,9.3-16.11v-247.99c0-6.65-3.55-12.79-9.3-16.11h-.01ZM444.05,151.99l-205.63,356.16c-1.39,2.4-5.06,1.42-5.06-1.36v-233.21c0-4.66-2.49-8.97-6.53-11.31L24.87,145.67c-2.4-1.39-1.42-5.06,1.36-5.06h411.26c5.84,0,9.49,6.33,6.57,11.39h-.01Z"
      />
    </svg>
  );
}

function PiLogo({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      className={className}
      viewBox="165.29 165.29 469.43 469.43"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        className="fill-foreground"
        d="M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z"
        fillRule="evenodd"
      />
      <path className="fill-foreground" d="M517.36 400H634.72V634.72H517.36Z" />
    </svg>
  );
}

const CODING_AGENT_LOGOS = {
  agent: CursorLogo,
  claude: ClaudeLogo,
  codex: CodexLogo,
  opencode: OpenCodeLogo,
  pi: PiLogo,
} as const;

const CODING_AGENT_COMMAND_PATTERN =
  /(?:^|[;&|(]\s*)(codex|claude|opencode|pi|agent|cursor-agent)(?=\s|$)/m;

/** Logo for the coding agent a shell command runs, else `fallback`. */
export function CodingAgentCommandLogo({
  command,
  className,
  fallback,
}: {
  command: string;
  className?: string;
  fallback: ReactNode;
}) {
  const match = command.trim().match(CODING_AGENT_COMMAND_PATTERN)?.[1];

  if (!match) {
    return fallback;
  }

  // SAFETY: CODING_AGENT_COMMAND_PATTERN only matches the logo keys below.
  const Logo =
    CODING_AGENT_LOGOS[
      match === "cursor-agent"
        ? "agent"
        : (match as keyof typeof CODING_AGENT_LOGOS)
    ];

  return <Logo className={className} />;
}

export function CodingAgentLogo({
  command,
  name,
}: {
  command: string;
  name: string;
}) {
  if (command.startsWith("codex ")) {
    return (
      <LogoFrame>
        <CodexLogo className="size-5 text-foreground" />
      </LogoFrame>
    );
  }

  if (command.startsWith("claude ")) {
    return (
      <LogoFrame>
        <ClaudeLogo className="size-5" />
      </LogoFrame>
    );
  }

  if (command.startsWith("opencode ")) {
    return (
      <LogoFrame>
        <OpenCodeLogo className="size-5" />
      </LogoFrame>
    );
  }

  if (command.startsWith("pi ")) {
    return (
      <LogoFrame>
        <PiLogo className="size-5" />
      </LogoFrame>
    );
  }

  if (command.startsWith("agent") || name === "Cursor Agent") {
    return (
      <LogoFrame>
        <CursorLogo className="size-5" />
      </LogoFrame>
    );
  }

  return (
    <LogoFrame>
      <span className="font-medium text-muted-foreground text-xs">
        {name.slice(0, 1).toUpperCase()}
      </span>
    </LogoFrame>
  );
}

/** The model's maker mark in a 16px box: Claude, DeepSeek, OpenAI, Ollama, else a chip. */
export function ModelLogo({
  model,
}: {
  model: Pick<ProviderModelOption, "id" | "provider" | "providerLabel">;
}) {
  // An ACP agent names its models by alias ("opus", "default"), so its
  // group label says whose they are.
  const acpAgent = model.provider === "acp" ? model.providerLabel : undefined;

  let logo = (
    <AiChipIcon className="size-4 text-muted-foreground" strokeWidth={1.75} />
  );

  if (
    model.provider === "anthropic" ||
    acpAgent === ACP_AGENT_LABELS.claude ||
    /claude/i.test(model.id)
  ) {
    logo = <ClaudeLogo className="size-3.5" />;
  } else if (model.provider === "deepseek" || /deepseek/i.test(model.id)) {
    logo = <DeepSeekLogo className="size-[15px]" />;
  } else if (acpAgent === ACP_AGENT_LABELS.codex) {
    logo = <CodexLogo className="size-[15px] text-foreground" />;
  } else if (acpAgent === ACP_AGENT_LABELS.opencode) {
    logo = <OpenCodeLogo className="size-3.5" />;
  } else if (model.provider === "openai" || model.provider === "chatgpt") {
    logo = <OpenAILogo className="size-[15px] text-foreground" />;
  } else if (model.provider === "ollama") {
    logo = <OllamaLogo className="size-3.5 text-foreground" />;
  }

  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center"
    >
      {logo}
    </span>
  );
}

/** A provider's mark in a small frame, for the providers table. */
export function ProviderLogo({
  label,
  type,
}: {
  /** For a coding agent: its name, which picks the mark. */
  label?: string;
  type: ProviderModelOption["provider"];
}) {
  return (
    <LogoFrame className="size-7">
      <ModelLogo model={{ id: "", provider: type, providerLabel: label }} />
    </LogoFrame>
  );
}
