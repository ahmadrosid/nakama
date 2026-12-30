import {
  CodePanelRows,
  SidePanelToggle,
} from "@/components/chat/attachment-detail-panel";
import { useChatAttachmentPanel } from "@/context/use-chat-attachment-panel";
import { isCodeModeAvailable } from "@/lib/code-mode";

/** Opens and closes the panel list. Its rows are off until a session starts. */
export function NewSessionPanelButton({
  inPageHeader = false,
}: {
  /** Hides the button while a panel is open: the panel's header has it. */
  inPageHeader?: boolean;
}) {
  const { hide, isOpen, show } = useChatAttachmentPanel();

  if (!isCodeModeAvailable() || (inPageHeader && isOpen)) {
    return null;
  }

  return (
    <SidePanelToggle
      isOpen={isOpen}
      onClick={() =>
        isOpen
          ? hide()
          : show({
              bodyClassName: "flex min-h-0 flex-col p-0",
              content: (
                <CodePanelRows
                  simulator={Boolean(window.nakamaDesktop?.codeSimulator)}
                />
              ),
              id: "code-panels",
              title: "Panels",
            })
      }
    />
  );
}
