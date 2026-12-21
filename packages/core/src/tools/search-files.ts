import { z } from "zod";
import type { ToolContext, ToolDefinition } from "../contract";
import { getProfileSoulDir } from "../soul/resolve";
import { projectWorkspaceRoot } from "./context";
import {
  guardFilePath,
  isWorkspaceAttachmentPath,
  PathGuardError,
  resolveWorkspaceRoot,
} from "./paths";
import { buildRipgrepArgs, type RipgrepMatch, runRipgrep } from "./ripgrep";
import {
  jsonSchemaFromZod,
  maxResultsSchema,
  optionalRegexFlag,
  parseToolInput,
  requiredTrimmedString,
  trimmedOptionalString,
} from "./schema";

export const searchFilesInputSchema = z
  .object({
    glob: trimmedOptionalString,
    maxResults: maxResultsSchema,
    path: trimmedOptionalString,
    query: requiredTrimmedString("query"),
    regex: optionalRegexFlag,
  })
  .strict();

export type SearchFilesInput = z.input<typeof searchFilesInputSchema>;

export interface SearchFilesOutput {
  matchCount: number;
  matches: RipgrepMatch[];
  query: string;
  root: string;
  truncated: boolean;
}

interface SearchFilesOptions {
  workspaceRoot?: string;
}

export const searchFilesTool: ToolDefinition<
  SearchFilesInput,
  SearchFilesOutput
> = {
  description:
    "Search text in files under the active profile workspace and return compact matching snippets.",
  name: "search_files",
  parallelSafe: true,
  parameters: jsonSchemaFromZod(searchFilesInputSchema),
  run(input, context) {
    return runSearchFiles(input, context);
  },
};

export async function runSearchFiles(
  input: SearchFilesInput,
  context: ToolContext,
  options: SearchFilesOptions = {}
): Promise<SearchFilesOutput> {
  const orgId = context.orgId?.trim();
  const profileId = context.profileId?.trim();

  if (!(orgId && profileId)) {
    throw new Error("orgId and profileId are required.");
  }

  const parsed = parseToolInput(searchFilesInputSchema, input);

  const projectRoot = options.workspaceRoot
    ? undefined
    : projectWorkspaceRoot(context);

  const workspaceRoot = await resolveWorkspaceRoot(
    options.workspaceRoot ?? projectRoot ?? getProfileSoulDir(orgId, profileId)
  );

  const searchRoot = await resolveSearchRoot(
    workspaceRoot,
    parsed.path ?? null
  );

  // A project folder may hold its own `attachments/` folder.
  if (!projectRoot && isWorkspaceAttachmentPath(workspaceRoot, searchRoot)) {
    throw new PathGuardError("Attachment files are private", "SPECIAL_FILE");
  }

  const args = buildRipgrepArgs({
    glob: parsed.glob ?? null,
    maxResults: parsed.maxResults,
    query: parsed.query,
    regex: parsed.regex,
    searchRoot,
  });

  // Exclude attachments when the search starts above their directory.
  if (!projectRoot) {
    args.splice(args.indexOf("--"), 0, "--glob", "!**/attachments/**");
  }

  const searchResult = await runRipgrep(args, {
    maxResults: parsed.maxResults,
    searchRoot,
    signal: context.planMode ? context.signal : undefined,
    workspaceRoot,
  });

  return {
    matchCount: searchResult.matches.length,
    matches: searchResult.matches,
    query: parsed.query,
    root: searchRoot,
    truncated: searchResult.truncated,
  };
}

async function resolveSearchRoot(
  workspaceRoot: string,
  subPath: string | null
): Promise<string> {
  if (!subPath) {
    return workspaceRoot;
  }

  const guarded = await guardFilePath(subPath, workspaceRoot, undefined, {
    allowedDirs: [workspaceRoot],
    cwd: workspaceRoot,
  });

  return guarded.resolved;
}
