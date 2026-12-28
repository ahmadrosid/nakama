import { NakamaApiError } from "@nakama/core/api-error";
import {
  CODE_PULL_REQUEST_REPOSITORY_CHANGED,
  type CodePullRequestBranchesResponse,
  type CodePullRequestCompareResponse,
  type CreateCodePullRequestParams,
  type CreateCodePullRequestResponse,
} from "@nakama/core/contract";
import { toastError } from "@nakama/ui/toast";
import type { PeopleToggle } from "@/pages/CodePullRequestSidePanel";
import { applyToggles } from "@/pages/code-issue.shared";
import {
  BODY_MAX_LENGTH,
  TITLE_MAX_LENGTH,
} from "@/pages/code-pull-request.shared";

const COMMIT_TITLE_MAX = 72;

const COMMIT_TITLE_CUT = 69;

export const offlineError = new Error(
  "Connect to the internet to create a pull request."
);

export type ExistingPullRequest = NonNullable<
  CodePullRequestCompareResponse["existing"]
>;

export interface NewPullRequestForm {
  assignees: string[];
  base: string | null;
  body: string | null;
  draft: boolean;
  head: string;
  labels: { color: string; name: string }[];
  linked: "body" | "title" | null;
  reviewers: string[];
  title: string | null;
}

export const EMPTY_FORM: NewPullRequestForm = {
  assignees: [],
  base: null,
  body: null,
  draft: false,
  head: "",
  labels: [],
  linked: null,
  reviewers: [],
  title: null,
};

export function recoverDetails(
  error: Error,
  attempted: CreateCodePullRequestParams,
  target: Pick<
    CreateCodePullRequestParams,
    "base" | "head" | "headRepository" | "repository"
  >,
  existing: ExistingPullRequest
) {
  const samePair =
    attempted.base === target.base &&
    attempted.head === target.head &&
    attempted.repository === target.repository &&
    attempted.headRepository === target.headRepository;

  if (
    !samePair ||
    error === offlineError ||
    (error instanceof NakamaApiError && error.status < 500) ||
    attempted.title !== existing.title ||
    existing.body === null ||
    normalizeBody(existing.body) !== normalizeBody(attempted.body)
  ) {
    return null;
  }

  const fields = ["assignees", "labels", "reviewers"] as const;

  return fields.filter((field) =>
    attempted[field].some(
      (name) =>
        !existing[field].some(
          (saved) => saved.toLowerCase() === name.toLowerCase()
        )
    )
  );
}

export function keepReady<
  T extends CodePullRequestBranchesResponse | CodePullRequestCompareResponse,
>(previous: T | undefined, reply: T): T {
  if (previous?.status === "ready") {
    switch (reply.status) {
      case "signed-out":
        throw new Error("GitHub CLI is not signed in.");
      case "missing":
        throw new Error("GitHub CLI is not installed.");
      case "no-access":
        throw new Error("Your GitHub account cannot open this repository.");
      default:
        break;
    }
  }

  return reply;
}

export function repositoryChanged(error: Error | null) {
  return (
    error instanceof NakamaApiError &&
    error.code === CODE_PULL_REQUEST_REPOSITORY_CHANGED
  );
}

export function applyChange(
  previous: NewPullRequestForm,
  values: Partial<NewPullRequestForm>
): NewPullRequestForm {
  const next = { ...previous, ...values };
  const { linked } = previous;

  if (!linked) {
    return next;
  }

  if (next.head !== previous.head || next.base !== previous.base) {
    return { ...next, [linked]: null, linked: null };
  }

  return next[linked] === previous[linked] ? next : { ...next, linked: null };
}

function splitCommitTitle(subject: string) {
  const characters = Array.from(subject);

  return characters.length > COMMIT_TITLE_MAX
    ? {
        rest: `…${characters.slice(COMMIT_TITLE_CUT).join("")}`,
        title: `${characters.slice(0, COMMIT_TITLE_CUT).join("")}…`,
      }
    : { rest: "", title: subject };
}

function normalizeBody(body: string) {
  return body.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
}

export function notifyMissing(failed: CreateCodePullRequestResponse["failed"]) {
  if (failed.length) {
    toastError(`GitHub did not save ${failed.join(", ")}.`);
  }
}

export function readyComparison(compared?: CodePullRequestCompareResponse) {
  return compared?.status === "ready" &&
    !compared.existing &&
    compared.commitCount > 0
    ? compared
    : null;
}

export function totalChanges({
  files,
  filesMissing,
}: CodePullRequestCompareResponse) {
  return filesMissing
    ? null
    : files.reduce(
        (total, file) => ({
          additions: total.additions + file.additions,
          deletions: total.deletions + file.deletions,
        }),
        { additions: 0, deletions: 0 }
      );
}

export function fillForm(
  form: NewPullRequestForm,
  compared?: CodePullRequestCompareResponse,
  template?: string
) {
  const commitTitle =
    compared?.commitCount === 1 ? (compared.commits[0]?.title ?? "") : "";

  const suggested =
    form.title === null && form.body === null
      ? splitCommitTitle(commitTitle)
      : { rest: "", title: commitTitle };

  const suggestedBody = [suggested.rest, template]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, BODY_MAX_LENGTH);

  return {
    body: form.body ?? suggestedBody,
    split: suggested.rest !== "",
    title:
      form.title ?? (suggested.title || form.head).slice(0, TITLE_MAX_LENGTH),
    written:
      form.title !== null ||
      (form.body !== null && form.body !== suggestedBody) ||
      form.draft ||
      form.assignees.length > 0 ||
      form.labels.length > 0 ||
      form.reviewers.length > 0,
  };
}

export function applyPeople(
  previous: NewPullRequestForm,
  toggle: Parameters<PeopleToggle>[0],
  options: NewPullRequestForm["labels"] = []
): NewPullRequestForm {
  const { field, name, on } = toggle;

  if (field === "label") {
    const label = options.find((option) => option.name === name);
    const others = previous.labels.filter((option) => option.name !== name);

    return { ...previous, labels: on && label ? [...others, label] : others };
  }

  const key = field === "reviewer" ? "reviewers" : "assignees";

  return { ...previous, [key]: applyToggles(previous[key], [toggle], field) };
}

export function createParams(
  form: NewPullRequestForm,
  text: { body: string; title: string },
  target: {
    base: string;
    branches?: CodePullRequestBranchesResponse;
    headRepository: string | null;
    repository: string | null;
  },
  path: string
): CreateCodePullRequestParams | null {
  const { base, branches, headRepository, repository } = target;
  const title = text.title.trim();

  if (!(title && repository && headRepository)) {
    return null;
  }

  const people = branches?.canTriage ? form : EMPTY_FORM;

  return {
    assignees: people.assignees,
    base,
    body: text.body,
    draft: form.draft,
    head: form.head,
    headRepository,
    labels: people.labels.map(({ name }) => name),
    path,
    repository,
    reviewers: people.reviewers,
    title,
  };
}
