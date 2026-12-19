import type {
  ImportKnowledgeBaseZipResponse,
  KnowledgeBaseDocument,
} from "@nakama/core/contract";
import { Button } from "@nakama/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@nakama/ui/dropdown-menu";
import { Input } from "@nakama/ui/input";
import { Spinner } from "@nakama/ui/spinner";
import { cn } from "@nakama/ui/utils";
import {
  ArrowDown02Icon,
  Building03Icon,
  Delete02Icon,
  File01Icon,
  LinkSquare02Icon,
  LockIcon,
  MoreHorizontalIcon,
  Search01Icon,
  Unlink02Icon,
  Upload04Icon,
  UserIcon,
} from "hugeicons-react";
import type { ReactNode, RefObject } from "react";
import { KnowledgeDocumentPreview } from "@/components/soul-tools/knowledge-document-preview";
import {
  KNOWLEDGE_MAX_MB,
  type KnowledgeRow,
  type KnowledgeScope,
  knowledgeCounts,
  knowledgeScopeSummary,
  knowledgeStatusLabel,
} from "@/components/soul-tools/knowledge-tab-panel.shared";
import { formatFileDay } from "@/lib/files-page.shared";
import { formatBytes, KNOWLEDGE_BASE_ACCEPT } from "@/lib/knowledge-base-files";
import { iconActionHitArea } from "@/pages/files/files-shared";
import { FilesEmptyState, FilesPane } from "@/pages/files/files-toolbar";

function formatDocumentCount(count: number): string {
  return count === 1 ? "1 document" : `${count} documents`;
}

export function KnowledgeZipImportResult({
  result,
}: {
  result: ImportKnowledgeBaseZipResponse;
}) {
  const problemEntries = result.entries.filter(
    (entry) => entry.outcome !== "created" || entry.status === "failed"
  );

  return (
    <div
      className="rounded-md border border-border px-4 py-3 text-sm"
      role="status"
    >
      <p className="font-medium">
        ZIP import: {result.totals.created} added, {result.totals.duplicate}{" "}
        duplicates, {result.totals.unsupported} unsupported,{" "}
        {result.totals.error} errors
        {result.totals.failedExtraction > 0
          ? `, ${result.totals.failedExtraction} unreadable`
          : ""}
      </p>
      {problemEntries.length > 0 ? (
        <ul className="mt-2 list-inside list-disc text-muted-foreground">
          {problemEntries.map((entry) => (
            <li key={entry.filename}>
              {entry.filename}:{" "}
              {entry.outcome === "created" ? "unreadable" : entry.outcome}
              {entry.match ? ` (${entry.match.replace("_", " ")})` : ""}
              {entry.reason ? ` — ${entry.reason}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const SCOPE_LABELS: Record<KnowledgeScope, string> = {
  all: "All",
  organization: "Organization",
  profile: "Profile",
};

type UploadControls = {
  busy: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  uploadPending: boolean;
};

function UploadButton({
  busy,
  fileInputRef,
  label,
  uploadPending,
  variant,
}: UploadControls & { label: string; variant: "default" | "outline" }) {
  return (
    <Button
      disabled={busy}
      onClick={() => fileInputRef.current?.click()}
      size="sm"
      type="button"
      variant={variant}
    >
      {uploadPending ? (
        <Spinner className="size-3.5" />
      ) : (
        <Upload04Icon aria-hidden className="size-3.5" />
      )}
      {label}
    </Button>
  );
}

export function KnowledgeTabPanel({
  rows,
  scope,
  search,
  profileId,
  busy,
  uploadPending,
  fileInputRef,
  notices,
  onScopeChange,
  onSearchChange,
  onUpload,
  onRemove,
  onAttach,
}: UploadControls & {
  rows: KnowledgeRow[];
  scope: KnowledgeScope;
  search: string;
  profileId: string;
  /** Upload errors and ZIP import results. */
  notices: ReactNode;
  onScopeChange: (scope: KnowledgeScope) => void;
  onSearchChange: (search: string) => void;
  onUpload: (files: FileList | null) => void;
  onRemove: (document: KnowledgeBaseDocument) => void;
  onAttach: (documentId: string) => void;
}) {
  const counts = knowledgeCounts(rows);
  const inScope = rows.filter((row) => scope === "all" || row.source === scope);
  const upload = { busy, fileInputRef, uploadPending };

  const totalBytes = inScope.reduce(
    (sum, row) => sum + row.document.sizeBytes,
    0
  );

  return (
    <FilesPane
      statusEnd={`${formatDocumentCount(inScope.length)}${inScope.length > 0 ? ` · ${formatBytes(totalBytes)}` : ""}`}
      statusStart={
        <span className="truncate">{knowledgeScopeSummary(scope, counts)}</span>
      }
      toolbar={
        <div className="flex flex-wrap items-center gap-2">
          <KnowledgeScopeSwitch
            counts={counts}
            onChange={onScopeChange}
            scope={scope}
          />
          <div className="relative min-w-40 flex-1">
            <Search01Icon
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              aria-label="Search documents"
              className="h-8 border-border bg-card pl-8 text-[13px] shadow-none"
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Search documents…"
              value={search}
            />
          </div>
          <input
            accept={KNOWLEDGE_BASE_ACCEPT}
            className="hidden"
            multiple
            onChange={(event) => onUpload(event.target.files)}
            ref={fileInputRef}
            type="file"
          />
          {scope === "organization" ? null : (
            <UploadButton {...upload} label="Add document" variant="default" />
          )}
        </div>
      }
    >
      {notices}
      {scope === "organization" && inScope.length > 0 ? (
        <p className="flex h-9 shrink-0 items-center gap-2 border-border border-b bg-primary/5 px-5 text-[13px] text-amber-900 dark:text-amber-200">
          <LockIcon aria-hidden className="size-3.5 shrink-0" />
          Read-only. Organization admins manage these documents.
        </p>
      ) : null}
      {inScope.length === 0 ? (
        <KnowledgeEmptyState
          organization={scope === "organization"}
          upload={upload}
        />
      ) : (
        <KnowledgeTable
          busy={busy}
          onAttach={onAttach}
          onRemove={onRemove}
          profileId={profileId}
          rows={inScope}
          search={search}
          showSource={scope === "all"}
        />
      )}
    </FilesPane>
  );
}

function KnowledgeScopeSwitch({
  counts,
  onChange,
  scope,
}: {
  counts: Record<KnowledgeScope, number>;
  onChange: (scope: KnowledgeScope) => void;
  scope: KnowledgeScope;
}) {
  return (
    <div
      aria-label="Knowledge source"
      className="flex h-8 shrink-0 items-center gap-0.5 rounded-md bg-muted p-0.5"
      role="group"
    >
      {(["all", "profile", "organization"] as const).map((option) => (
        <button
          aria-pressed={scope === option}
          className={cn(
            "flex h-7 items-center gap-1.5 rounded-[5px] px-2.5 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            scope === option
              ? "bg-background font-medium text-foreground shadow-xs"
              : "text-muted-foreground hover:text-foreground"
          )}
          key={option}
          onClick={() => onChange(option)}
          type="button"
        >
          {SCOPE_LABELS[option]}
          <span className="font-mono font-normal text-muted-foreground text-xs">
            {counts[option]}
          </span>
        </button>
      ))}
    </div>
  );
}

function KnowledgeEmptyState({
  organization,
  upload,
}: {
  organization: boolean;
  upload: UploadControls;
}) {
  return organization ? (
    <FilesEmptyState
      action={
        <UploadButton
          {...upload}
          label="Add to this profile"
          variant="outline"
        />
      }
      description="Organization admins share documents here. Attach one to use it in this profile."
      icon={<Building03Icon aria-hidden className="size-6" />}
      title="No organization documents yet"
    />
  ) : (
    <FilesEmptyState
      action={
        <UploadButton {...upload} label="Add document" variant="default" />
      }
      description={`Add txt, md, csv, pdf, docx or zip files up to ${KNOWLEDGE_MAX_MB} MB. The agent searches them when it answers.`}
      icon={<File01Icon aria-hidden className="size-6" />}
      title="No documents yet"
    />
  );
}

function KnowledgeTable({
  busy,
  onAttach,
  onRemove,
  profileId,
  rows,
  search,
  showSource,
}: {
  busy: boolean;
  onAttach: (documentId: string) => void;
  onRemove: (document: KnowledgeBaseDocument) => void;
  profileId: string;
  rows: KnowledgeRow[];
  search: string;
  showSource: boolean;
}) {
  const query = search.trim().toLowerCase();

  const visible = rows.filter((row) =>
    row.document.filename.toLowerCase().includes(query)
  );

  if (visible.length === 0) {
    return (
      <p className="px-5 py-6 text-muted-foreground text-sm">
        No documents match “{search.trim()}”.
      </p>
    );
  }

  return (
    <table className="w-full table-fixed text-left text-[13px]">
      <thead className="border-border border-b bg-muted/60 text-muted-foreground text-xs">
        <tr className="h-9">
          <th
            aria-sort="ascending"
            className="pr-3 pl-5 font-medium text-foreground"
            scope="col"
          >
            <span className="inline-flex items-center gap-1">
              Name
              <ArrowDown02Icon aria-hidden className="size-3" />
            </span>
          </th>
          {showSource ? (
            <th
              className="hidden w-32 px-3 font-medium md:table-cell"
              scope="col"
            >
              Source
            </th>
          ) : null}
          <th className="w-28 px-3 font-medium" scope="col">
            Status
          </th>
          <th
            className="hidden w-24 px-3 text-right font-medium sm:table-cell"
            scope="col"
          >
            Size
          </th>
          <th
            className="hidden w-32 px-3 text-right font-medium lg:table-cell"
            scope="col"
          >
            Modified
          </th>
          <th className="w-14 pr-5" scope="col">
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {visible.map((row) => (
          <KnowledgeDocumentRow
            busy={busy}
            key={row.document.id}
            onAttach={onAttach}
            onRemove={onRemove}
            profileId={profileId}
            row={row}
            showSource={showSource}
          />
        ))}
      </tbody>
    </table>
  );
}

const nameCellClassName =
  "flex min-h-10 w-full min-w-0 items-center gap-2.5 pr-3 pl-5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default";

function KnowledgeDocumentRow({
  busy,
  onAttach,
  onRemove,
  profileId,
  row,
  showSource,
}: {
  busy: boolean;
  onAttach: (documentId: string) => void;
  onRemove: (document: KnowledgeBaseDocument) => void;
  profileId: string;
  row: KnowledgeRow;
  showSource: boolean;
}) {
  const { document } = row;
  const failed = document.status === "failed";

  return (
    <tr className="group/file h-10 border-border/70 border-b hover:bg-muted/40">
      <td className="p-0">
        <KnowledgeNameCell profileId={profileId} row={row} />
        {failed && document.error ? (
          <p className="text-pretty pr-3 pb-2 pl-[46px] text-destructive text-xs">
            {document.error}
          </p>
        ) : null}
      </td>
      {showSource ? <KnowledgeSourceCell source={row.source} /> : null}
      <td
        className={cn(
          "truncate px-3",
          failed ? "text-destructive" : "text-muted-foreground"
        )}
      >
        {knowledgeStatusLabel(row)}
      </td>
      <td className="hidden px-3 text-right font-mono text-muted-foreground text-xs tabular-nums sm:table-cell">
        {formatBytes(document.sizeBytes)}
      </td>
      <td className="hidden px-3 text-right font-mono text-muted-foreground text-xs tabular-nums lg:table-cell">
        {formatFileDay(document.uploadedAt)}
      </td>
      <td className="pr-5 text-right">
        <KnowledgeRowMenu
          busy={busy}
          onAttach={onAttach}
          onRemove={onRemove}
          row={row}
        />
      </td>
    </tr>
  );
}

function KnowledgeNameCell({
  profileId,
  row,
}: {
  profileId: string;
  row: KnowledgeRow;
}) {
  // The profile can read only its own documents and the attached ones.
  if (row.source === "profile" || row.attached) {
    return (
      <KnowledgeDocumentPreview
        className={nameCellClassName}
        document={row.document}
        profileId={profileId}
        variant="name"
      />
    );
  }

  return (
    <span className={nameCellClassName} title={row.document.filename}>
      <File01Icon
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 truncate font-medium text-foreground">
        {row.document.filename}
      </span>
    </span>
  );
}

function KnowledgeSourceCell({ source }: { source: KnowledgeRow["source"] }) {
  const Icon = source === "organization" ? Building03Icon : UserIcon;

  return (
    <td className="hidden px-3 text-muted-foreground md:table-cell">
      <span className="flex items-center gap-1.5">
        <Icon aria-hidden className="size-3.5 shrink-0" />
        {source === "organization" ? "Organization" : "Profile"}
      </span>
    </td>
  );
}

function KnowledgeRowMenu({
  busy,
  onAttach,
  onRemove,
  row,
}: {
  busy: boolean;
  onAttach: (documentId: string) => void;
  onRemove: (document: KnowledgeBaseDocument) => void;
  row: KnowledgeRow;
}) {
  const { attached, document, source } = row;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={`Actions for ${document.filename}`}
            className={`${iconActionHitArea} text-muted-foreground data-popup-open:bg-muted data-popup-open:text-foreground`}
            disabled={busy}
            size="icon-sm"
            variant="ghost"
          />
        }
      >
        <MoreHorizontalIcon aria-hidden className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        {source === "profile" ? (
          <DropdownMenuItem
            onClick={() => onRemove(document)}
            variant="destructive"
          >
            <Delete02Icon aria-hidden />
            Delete
          </DropdownMenuItem>
        ) : attached ? (
          <DropdownMenuItem onClick={() => onRemove(document)}>
            <Unlink02Icon aria-hidden />
            Detach from this profile
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onClick={() => onAttach(document.id)}>
            <LinkSquare02Icon aria-hidden />
            Attach to this profile
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
