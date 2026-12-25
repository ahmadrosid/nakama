import { COMMENT_MAX_CHARS } from "./github-pull-request-detail-queries";

const LABELS_SHOWN = 3;

const PEOPLE_SHOWN = 10;

const LINKED_SHOWN = 5;

const REFERENCES_SHOWN = 10;

export const LIST_QUERY = `
query($owner: String!, $name: String!, $states: [IssueState!], $order: IssueOrder!, $search: String!, $open: String!, $closed: String!, $find: Boolean!, $full: Boolean!, $first: Int, $last: Int, $after: String, $before: String) {
  repository(owner: $owner, name: $name) {
    hasIssuesEnabled
    viewerPermission
    list: issues(states: $states, first: $first, last: $last, after: $after, before: $before, orderBy: $order) @skip(if: $find) {
      totalCount
      pageInfo { startCursor endCursor }
      nodes { ...row }
    }
    openCount: issues(states: OPEN) @skip(if: $find) { totalCount }
    closedCount: issues(states: CLOSED) @skip(if: $find) { totalCount }
  }
  found: search(query: $search, type: ISSUE, first: $first, last: $last, after: $after, before: $before) @include(if: $find) {
    issueCount
    pageInfo { startCursor endCursor }
    nodes { ...row }
  }
  openSearch: search(query: $open, type: ISSUE, first: 0) @include(if: $find) { issueCount }
  closedSearch: search(query: $closed, type: ISSUE, first: 0) @include(if: $find) { issueCount }
}
fragment row on Issue {
  number title url state stateReason updatedAt author { login }
  labels(first: ${LABELS_SHOWN}) @include(if: $full) { totalCount nodes { name color } }
  assignees(first: ${PEOPLE_SHOWN}) { nodes { login } }
  comments @include(if: $full) { totalCount }
  closedByPullRequestsReferences(first: ${LINKED_SHOWN}) @include(if: $full) { totalCount nodes { number title state url repository { nameWithOwner } } }
}`;

export const PEOPLE_QUERY = `
query($owner: String!, $name: String!, $search: String!) {
  repository(owner: $owner, name: $name) {
    mentionableUsers(first: 50, query: $search) { nodes { login name } }
  }
}`;

export const REFERENCES_QUERY = `
query($owner: String!, $name: String!, $search: String!, $number: Int!, $exact: Boolean!) {
  repository(owner: $owner, name: $name) {
    id
    issueOrPullRequest(number: $number) @include(if: $exact) { ...reference }
  }
  search(query: $search, type: ISSUE, first: 50) { nodes { ...reference } }
}
fragment reference on Node {
  __typename
  ... on Issue { number title state }
  ... on PullRequest { number title state }
}`;

export const SAVED_REPLIES_QUERY =
  "query { viewer { savedReplies(first: 100) { nodes { id title body } } } }";

export const DETAIL_QUERY = `
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    hasIssuesEnabled
    viewerPermission
    issueOrPullRequest(number: $number) {
      __typename
      ... on Issue {
        number title body url state stateReason createdAt updatedAt closedAt locked
        author { login }
        milestone { title }
        issueType { name }
        duplicateOf { number title state url repository { nameWithOwner } }
        subIssuesSummary { total completed }
        labels(first: 100) { totalCount nodes { name color } }
        assignees(first: 100) { totalCount nodes { login } }
        comments { totalCount }
        viewerCanAssign viewerCanClose viewerCanLabel viewerCanReopen viewerCanUpdate
        closedByPullRequestsReferences(first: ${REFERENCES_SHOWN}) { totalCount nodes { number title state url repository { nameWithOwner } } }
      }
    }
  }
}`;

/** The first page is small, so it comes fast. */
export const TIMELINE_FIRST_PAGE = 10;

export const TIMELINE_PAGE = 50;

export const TIMELINE_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    hasIssuesEnabled
    issue(number: $number) {
      timelineItems(first: $first, after: $after, itemTypes: [ISSUE_COMMENT, CLOSED_EVENT, REOPENED_EVENT, LABELED_EVENT, UNLABELED_EVENT, ASSIGNED_EVENT, UNASSIGNED_EVENT, CROSS_REFERENCED_EVENT, RENAMED_TITLE_EVENT]) {
        pageInfo { hasNextPage endCursor }
        nodes {
          __typename
          ... on IssueComment { id body createdAt url author { login } }
          ... on ClosedEvent { id createdAt actor { login } stateReason }
          ... on ReopenedEvent { id createdAt actor { login } }
          ... on LabeledEvent { id createdAt actor { login } label { name color } }
          ... on UnlabeledEvent { id createdAt actor { login } label { name color } }
          ... on AssignedEvent { id createdAt actor { login } assignee { ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Organization { login } } }
          ... on UnassignedEvent { id createdAt actor { login } assignee { ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Organization { login } } }
          ... on CrossReferencedEvent { id createdAt actor { login } source { __typename ... on PullRequest { number title state url repository { nameWithOwner } } } }
          ... on RenamedTitleEvent { id createdAt actor { login } currentTitle }
        }
      }
    }
  }
}`;

export const TIMELINE_FILTER = `if .data.repository.issue then .data.repository.issue.timelineItems.nodes[] |= (if .__typename == "IssueComment" then .body |= .[0:${COMMENT_MAX_CHARS}] else . end) else . end`;

export const DUPLICATE_IDS_QUERY = `
query($owner: String!, $name: String!, $number: Int!, $original: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) { id }
    original: issue(number: $original) { id }
  }
}`;

export const CLOSE_DUPLICATE_QUERY = `
mutation($issue: ID!, $original: ID!) {
  closeIssue(input: { issueId: $issue, stateReason: DUPLICATE, duplicateIssueId: $original }) { issue { id } }
}`;
