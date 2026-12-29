import {
  type LlmToolDefinition,
  ProviderStreamInterruptedError,
} from "@nakama/core";

/**
 * DeepSeek writes tool calls as text in its own markup, and the host turns that into `tool_calls`.
 * Sometimes the model starts in the middle, and the whole reply is the end of a call, such as
 * `js</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>`. The tool name was never
 * written, so only a new request helps.
 */
const TOOL_MARKUP = /[｜|]DSML[｜|]/;

const ENDS_IN_TOOL_MARKUP = /<\/\s*[｜|]DSML[｜|]\s*\w+>\s*$/;

/** The whole reply is one tag without its `</`, which ended the reply before it. */
const ONLY_THE_REST_OF_A_TAG = /^\s*\/?\s*[｜|]DSML[｜|]\s*\w+>\s*$/;

/** Text held back at the start of a reply, and the most held once it has the markup in it. */
const HELD_CHARS = 64;

const MAX_HELD_CHARS = 4000;

const MAX_BROKEN_CALL_RETRIES = 2;

/** Nothing of the reply was shown, so the request can be sent again unseen. */
export class BrokenToolCallError extends ProviderStreamInterruptedError {
  constructor(label: string) {
    super(`${label} sent a broken tool call.`);
    this.name = "BrokenToolCallError";
  }
}

export function canBreakToolCalls(model: string, tools?: LlmToolDefinition[]) {
  return Boolean(tools?.length) && model.toLowerCase().includes("deepseek");
}

/** Per request, because the chat loop retries only once in a whole turn. */
export async function retryBrokenToolCalls<Result>(
  request: () => Promise<Result>
): Promise<Result> {
  for (let retries = 0; ; retries += 1) {
    try {
      return await request();
    } catch (error) {
      if (
        !(error instanceof BrokenToolCallError) ||
        retries >= MAX_BROKEN_CALL_RETRIES
      ) {
        throw error;
      }
    }
  }
}

/** The whole reply is only the end of a tool call. */
export function isBrokenToolCall(content: string) {
  return (
    ENDS_IN_TOOL_MARKUP.test(content) || ONLY_THE_REST_OF_A_TAG.test(content)
  );
}

/** True while the text can still turn out to be a broken tool call. */
export function mustHoldText(content: string) {
  return (
    content.length <= (TOOL_MARKUP.test(content) ? MAX_HELD_CHARS : HELD_CHARS)
  );
}
