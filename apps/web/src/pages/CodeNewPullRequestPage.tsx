import { onlineManager } from "@tanstack/react-query";
import { useState } from "react";
import { Navigate } from "react-router-dom";
import { useCodeProjects } from "@/components/CodeModeSidebar";
import { useCodeModePage } from "@/lib/code-mode";
import { PAGE_PATHS } from "@/lib/navigation";
import { BranchLoading } from "@/pages/CodeBranchBar";
import { NewPullRequest } from "@/pages/CodeNewPullRequestForm";
import { Frame } from "@/pages/CodePullRequestDetailPage";
import { Message } from "@/pages/CodePullRequestsList";

const LIST = PAGE_PATHS["pull-requests"];

export function CodeNewPullRequestPage() {
  const state = useCodeModePage();

  if (state === "opening") {
    return null;
  }

  return state === "ready" ? (
    <ProjectNewPullRequest />
  ) : (
    <Navigate replace to={PAGE_PATHS.chat} />
  );
}

function ProjectNewPullRequest() {
  const { active, failed, loading, retry } = useCodeProjects();
  const path = active?.absolutePath;
  const [openedPath, setOpenedPath] = useState(path);

  if (path && !openedPath) {
    setOpenedPath(path);
  }

  if (openedPath && openedPath !== path && !loading) {
    return <Navigate replace to={LIST} />;
  }

  if (path) {
    return <NewPullRequest key={path} path={path} />;
  }

  return (
    <Frame title="New pull request">
      {loading && onlineManager.isOnline() ? (
        <BranchLoading />
      ) : (
        <ProjectMessage
          failed={failed}
          loading={loading}
          onRetry={() => void retry()}
        />
      )}
    </Frame>
  );
}

function ProjectMessage({
  failed,
  loading,
  onRetry,
}: {
  failed: boolean;
  loading: boolean;
  onRetry: () => void;
}) {
  if (!(failed || loading)) {
    return <Message text="Add a project to create a pull request" />;
  }

  return (
    <Message
      alert
      onRetry={onRetry}
      text={
        loading
          ? "Connect to the internet to load projects."
          : "Projects did not load"
      }
    />
  );
}
