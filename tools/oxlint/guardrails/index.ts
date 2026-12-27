// Lint rules for bug shapes this repo has shipped before. Each rule names the
// helper or the shape that fixed the bug. index.test.ts holds the bad and the
// fixed code of a past bug for each rule. Findings older than a rule live in
// oxlint-suppressions.json, and that file can only shrink.
import { eslintCompatPlugin } from "@oxlint/plugins";
import {
  ancestor,
  CONFIG_WRITERS,
  calledName,
  guard,
  isBackend,
  isDb,
  isFunction,
  isInDataListener,
  isNothing,
  isProcessEnv,
  isRuntime,
  isServer,
  isSource,
  isTest,
  isWeb,
  keyName,
  type Node,
  PALE_TEXT,
  propertyName,
  QUADRATIC,
} from "./helpers";

export const rules = {
  "bounded-body": guard(
    "This reads a whole remote body into memory. Use `readBoundedBody` with a byte cap.",
    isBackend,
    (report, context) => ({
      CallExpression(node) {
        if (
          node.arguments.length === 0 &&
          node.callee.type === "MemberExpression" &&
          ["arrayBuffer", "blob", "json", "text"].includes(calledName(node)) &&
          /(^|\.)(res|response|upstream)$/i.test(
            context.sourceCode.getText(node.callee.object)
          )
        ) {
          report(node);
        }
      },
    })
  ),
  "bounded-module-map": guard(
    "This module-level Map only grows. Delete old entries or cap its size.",
    isBackend,
    (report, context) => ({
      VariableDeclarator(node) {
        const scope = node.parent.parent?.type;

        if (
          (scope !== "Program" && scope !== "ExportNamedDeclaration") ||
          node.id.type !== "Identifier" ||
          node.init?.type !== "NewExpression" ||
          node.init.callee.type !== "Identifier" ||
          node.init.callee.name !== "Map" ||
          node.init.arguments.length > 0
        ) {
          return;
        }

        const { name } = node.id;
        const file = context.sourceCode.text;

        if (
          file.includes(`${name}.set(`) &&
          !file.includes(`${name}.delete(`) &&
          !file.includes(`${name}.clear(`)
        ) {
          report(node);
        }
      },
    })
  ),
  "bounded-unzip": guard(
    "Unzip with a `filter` that checks entry count and size, or a small upload can fill memory.",
    isBackend,
    (report) => ({
      CallExpression(node) {
        if (
          /^unzip(Sync)?$/.test(calledName(node)) &&
          node.arguments.length < 2
        ) {
          report(node);
        }
      },
    })
  ),
  "config-write-in-lock": guard(
    "Read and write the config file inside `withUserConfigSaveLock`, or two saves lose one change.",
    isBackend,
    (report) => ({
      CallExpression(node) {
        if (
          CONFIG_WRITERS.test(calledName(node)) &&
          !ancestor(
            node,
            (parent) =>
              parent.type === "CallExpression" &&
              /lock/i.test(calledName(parent))
          )
        ) {
          report(node);
        }
      },
    })
  ),
  "content-disposition-helper": guard(
    "Build this header with `contentDisposition()`. A raw file name breaks on non-ASCII letters and quotes.",
    isBackend,
    (report) => ({
      TemplateLiteral(node) {
        if (
          node.expressions.length > 0 &&
          node.quasis.some((part) => /filename\*?=/.test(part.value.raw))
        ) {
          report(node);
        }
      },
    })
  ),
  "cut-text-whole": guard(
    "A cut at a fixed index can split an emoji. Cut at `cutIndex(text, max)`.",
    isBackend,
    (report, context) => ({
      CallExpression(node) {
        const [start, end] = node.arguments;

        if (
          node.arguments.length !== 2 ||
          !["slice", "substring"].includes(calledName(node)) ||
          start?.type !== "Literal" ||
          start.value !== 0 ||
          !end
        ) {
          return;
        }

        const limit = context.sourceCode.getText(end);

        const target =
          node.callee.type === "MemberExpression"
            ? context.sourceCode.getText(node.callee.object)
            : "";

        if (
          !(
            limit.includes("cutIndex") ||
            /(bytes|buffer|chunk|hash|digest|uuid|\bid|items|list|rows|results|entries|files|messages|sessions|digest\(.*\)|toISOString\(\))$/i.test(
              target
            )
          ) &&
          /(max|limit)\w*(chars|length|text)|^max$|^limit$|_CHARS|_LENGTH|^\d{2,}$/i.test(
            limit
          )
        ) {
          report(node);
        }
      },
    })
  ),
  "fetch-needs-signal": guard(
    "Pass a `signal` with a deadline. A dead host must not hold this call forever.",
    isBackend,
    (report) => ({
      CallExpression(node) {
        // `channel.fetch()` and `app.fetch()` are not network calls to a URL.
        const isNetwork =
          node.callee.type === "Identifier"
            ? /^(fetch|fetchImpl|fetchFn)$/.test(node.callee.name)
            : /^(fetchImpl|fetchFn)$/.test(calledName(node));

        if (!isNetwork) {
          return;
        }

        const init = node.arguments[1];

        if (
          !init ||
          (init.type === "ObjectExpression" &&
            !init.properties.some(
              (entry) =>
                entry.type === "SpreadElement" || keyName(entry) === "signal"
            ))
        ) {
          report(node);
        }
      },
    })
  ),
  "forwarded-header-helper": guard(
    "A client can send this header. Read it only in the helpers that check NAKAMA_TRUST_PROXY.",
    isBackend,
    (report) => ({
      Literal(node) {
        if (/^x-forwarded-/i.test(String(node.value))) {
          report(node);
        }
      },
    })
  ),
  "kill-escalates": guard(
    "A child can ignore SIGTERM. Stop it with `killProcessTree` and escalate to SIGKILL.",
    isRuntime,
    (report, context) => ({
      CallExpression(node) {
        const [signal] = node.arguments;

        if (
          node.callee.type === "MemberExpression" &&
          calledName(node) === "kill" &&
          context.sourceCode.getText(node.callee.object) !== "process" &&
          (!signal ||
            (signal.type === "Literal" && signal.value === "SIGTERM")) &&
          !context.sourceCode.text.includes("SIGKILL")
        ) {
          report(node);
        }
      },
    })
  ),
  "multi-write-transaction": guard(
    "More than one write needs one transaction, or a crash leaves half of it.",
    isDb,
    (report, context) => {
      const check = (node: Node, body: Node | null | undefined) => {
        const code = body ? context.sourceCode.getText(body) : "";
        const writes = code.match(/\.run\(/g)?.length ?? 0;
        const loops = /\bfor \(|\.forEach\(/.test(code);

        if (
          (writes > 1 || (writes === 1 && loops)) &&
          !/transaction|atomic/i.test(code)
        ) {
          report(node);
        }
      };

      return {
        FunctionDeclaration(node) {
          check(node, node.body);
        },
        MethodDefinition(node) {
          check(node, node.value.body);
        },
        Property(node) {
          if (
            node.value.type === "FunctionExpression" ||
            node.value.type === "ArrowFunctionExpression"
          ) {
            check(node, node.value.body);
          }
        },
      };
    }
  ),
  "mutation-updates-cache": guard(
    "This mutation never touches the query cache, so the page shows old data. Invalidate or set the query.",
    isWeb,
    (report, context) => ({
      CallExpression(node) {
        if (
          calledName(node) === "useMutation" &&
          !/invalidate|setQuer|refetch|resetQueries|removeQueries|\.clear\(/i.test(
            context.sourceCode.getText(node)
          )
        ) {
          report(node);
        }
      },
    })
  ),
  "no-content-trim": guard(
    "Do not trim file or message content. Spaces and newlines in it are data.",
    isBackend,
    (report, context) => ({
      CallExpression(node) {
        const [field] = node.arguments;

        if (
          /trimmed/i.test(calledName(node)) &&
          field?.type === "Literal" &&
          /^(content|text|oldText|newText)$/.test(String(field.value))
        ) {
          report(node);
        }
      },
      Property(node) {
        if (
          /^(content|oldText|newText)$/.test(keyName(node)) &&
          /^z\b[\s\S]*\.trim\(\)/.test(context.sourceCode.getText(node.value))
        ) {
          report(node);
        }
      },
    })
  ),
  "no-dynamic-replacement": guard(
    "`$&` or `$1` in this text is expanded. Pass a function: `.replace(x, () => value)`.",
    isSource,
    (report, context) => ({
      CallExpression(node) {
        const replacement = node.arguments[1];

        if (
          node.callee.type !== "MemberExpression" ||
          !["replace", "replaceAll"].includes(calledName(node)) ||
          node.arguments.length !== 2 ||
          !replacement ||
          replacement.type === "Literal" ||
          // A constant such as TOKEN_LINE, or text that asks for the raw form.
          /^[A-Z][A-Z0-9_]+$|^String\.raw/.test(
            context.sourceCode.getText(replacement)
          ) ||
          isFunction(replacement) ||
          (replacement.type === "TemplateLiteral" &&
            replacement.expressions.length === 0)
        ) {
          return;
        }

        report(node);
      },
    })
  ),
  "no-fixed-sleep": guard(
    "A fixed wait is a flaky test. Await the event, or poll for the state with a deadline.",
    (file) => /\.test\./.test(file),
    (report) => ({
      CallExpression(node) {
        const [first, second] = node.arguments;

        const sleeps =
          calledName(node) === "sleep" &&
          first?.type === "Literal" &&
          Number(first.value) > 0;

        const waits =
          calledName(node) === "setTimeout" &&
          first?.type === "Identifier" &&
          second?.type === "Literal" &&
          Number(second.value) > 0;

        if (sleeps || waits) {
          report(node);
        }
      },
    })
  ),
  "no-inherited-env": guard(
    "A child must not get every server secret. Build its env with an allowlist helper.",
    isRuntime,
    (report) => ({
      Property(node) {
        if (keyName(node) === "env" && isProcessEnv(node.value)) {
          report(node);
        }
      },
      SpreadElement(node) {
        if (isProcessEnv(node.argument)) {
          report(node);
        }
      },
    })
  ),
  "no-internal-anchor": guard(
    "An `<a href>` to a Nakama page reloads the whole app. Use the router `Link`.",
    isWeb,
    (report) => ({
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "a") {
          return;
        }

        const target = node.attributes.find(
          (entry) =>
            entry.type === "JSXAttribute" &&
            entry.name.type === "JSXIdentifier" &&
            entry.name.name === "href"
        );

        if (
          target?.type === "JSXAttribute" &&
          target.value?.type === "Literal" &&
          String(target.value.value).startsWith("/")
        ) {
          report(node);
        }
      },
    })
  ),
  "no-node-in-web": guard(
    "This pulls Node code into the browser bundle. Import a browser-safe `@nakama/core/<file>`.",
    isWeb,
    (report) => ({
      ImportDeclaration(node) {
        const source = node.source.value;

        const hasValue =
          node.importKind !== "type" &&
          (node.specifiers.length === 0 ||
            node.specifiers.some(
              (entry) =>
                entry.type !== "ImportSpecifier" || entry.importKind !== "type"
            ));

        if (
          hasValue &&
          (source === "@nakama/core" || source.startsWith("node:"))
        ) {
          report(node);
        }
      },
    })
  ),
  "no-quadratic-regex": guard(
    "This pattern can scan long input again and again. Use `indexOf` or a bounded pattern.",
    isBackend,
    (report) => ({
      Literal(node) {
        if (
          "regex" in node &&
          node.regex &&
          QUADRATIC.test(node.regex.pattern)
        ) {
          report(node);
        }
      },
    })
  ),
  "no-raw-error-response": guard(
    "This can show an internal error or a token to the caller. Use `formatServerError(error)`.",
    isServer,
    (report, context) => ({
      CallExpression(node) {
        const [body] = node.arguments;

        if (
          !(
            body &&
            /^(errorResponse|json)$/.test(calledName(node)) &&
            /\b(err|error|cause)\.message\b|String\((err|error|cause)\)/.test(
              context.sourceCode.getText(body)
            )
          )
        ) {
          return;
        }

        const safe = ancestor(
          node,
          (parent) =>
            parent.type === "IfStatement" &&
            /instanceof \w+/.test(context.sourceCode.getText(parent.test)) &&
            !/instanceof Error\b/.test(context.sourceCode.getText(parent.test))
        );

        if (!safe) {
          report(node);
        }
      },
    })
  ),
  "no-secure-context-api": guard(
    "Browsers remove this API on plain HTTP hosts. Use the helper in `lib/client-id.ts`.",
    isWeb,
    (report) => ({
      MemberExpression(node) {
        if (
          propertyName(node) === "randomUUID" ||
          (propertyName(node) === "subtle" &&
            node.object.type === "Identifier" &&
            node.object.name === "crypto")
        ) {
          report(node);
        }
      },
    })
  ),
  "no-silent-catch": guard(
    "This hides the error. Log it, rethrow it, or say in a comment why it is safe to drop.",
    isSource,
    (report, context) => ({
      CallExpression(node) {
        const [handler] = node.arguments;

        if (
          calledName(node) === "catch" &&
          handler?.type === "ArrowFunctionExpression" &&
          isNothing(handler.body) &&
          context.sourceCode.getCommentsInside(node).length === 0
        ) {
          report(node);
        }
      },
      CatchClause(node) {
        if (
          node.body.body.length === 0 &&
          context.sourceCode.getCommentsInside(node.body).length === 0
        ) {
          report(node);
        }
      },
    })
  ),
  "no-split-chunk-decode": guard(
    'A chunk can end inside a character. Call `stream.setEncoding("utf8")` first.',
    isBackend,
    (report) => ({
      CallExpression(node) {
        const decodes =
          (node.callee.type === "MemberExpression" &&
            calledName(node) === "toString") ||
          (node.callee.type === "Identifier" && calledName(node) === "String");

        if (decodes && isInDataListener(node)) {
          report(node);
        }
      },
    })
  ),
  "no-uncontrolled-value": guard(
    "`undefined` makes this field uncontrolled, so it keeps its old value. Pass `null` or an empty string.",
    isWeb,
    (report) => ({
      JSXAttribute(node) {
        if (
          node.name.name === "value" &&
          node.value?.type === "JSXExpressionContainer" &&
          node.value.expression.type === "LogicalExpression" &&
          node.value.expression.right.type === "Identifier" &&
          node.value.expression.right.name === "undefined"
        ) {
          report(node);
        }
      },
    })
  ),
  "no-undefined-env": guard(
    'This can store the text "undefined". Delete the variable when there is no value.',
    (file) => /^(apps|packages)\//.test(file),
    (report) => ({
      AssignmentExpression(node) {
        if (
          node.left.type === "MemberExpression" &&
          isProcessEnv(node.left.object) &&
          node.right.type === "Identifier" &&
          /^(previous|original|prior|old|saved)/i.test(node.right.name) &&
          !ancestor(
            node,
            (parent) => parent.type === "IfStatement" || isFunction(parent)
          )?.type.startsWith("If")
        ) {
          report(node);
        }
      },
    })
  ),
  "pale-text-needs-dark": guard(
    "Pale text is unreadable in light mode. Pair it: `text-amber-800 dark:text-amber-200`.",
    isWeb,
    (report) => ({
      Literal(node) {
        if (PALE_TEXT.test(String(node.value))) {
          report(node);
        }
      },
    })
  ),
  "required-org-id": guard(
    "Make the org id required. An optional or empty one reads across orgs when a caller forgets it.",
    (file) =>
      isServer(file) ||
      isDb(file) ||
      (/^apps\/platform\//.test(file) && !isTest(file)),
    (report, context) => ({
      Identifier(node) {
        if (
          /^(orgId|organizationId)$/.test(node.name) &&
          "optional" in node &&
          node.optional
        ) {
          report(node);
        }
      },
      LogicalExpression(node) {
        if (
          node.right.type === "Literal" &&
          node.right.value === "" &&
          /org(anization)?Id$/i.test(context.sourceCode.getText(node.left))
        ) {
          report(node);
        }
      },
    })
  ),
  "scoped-lookup": guard(
    "This finds rows of any org. Pass the org id to the lookup, or check the owner at once.",
    (file) => isServer(file),
    (report) => ({
      CallExpression(node) {
        if (
          /^get(Tool|Skill|McpServer|Profile|Session|Automation|Workflow|Provider|Plugin)\w*By(Name|Id)$/.test(
            calledName(node)
          ) &&
          node.arguments.length === 1
        ) {
          report(node);
        }
      },
    })
  ),
  "select-value-label": guard(
    "An empty `SelectValue` shows the raw id. Give it the label as children.",
    isWeb,
    (report) => ({
      JSXOpeningElement(node) {
        if (
          node.name.type === "JSXIdentifier" &&
          node.name.name === "SelectValue" &&
          node.selfClosing
        ) {
          report(node);
        }
      },
    })
  ),
  "spawn-needs-deadline": guard(
    "Give this child a timeout or an abort signal, and stop it when that ends.",
    isRuntime,
    (report, context) => ({
      CallExpression(node) {
        if (
          !/^(spawn|execFile|spawnSync)$/.test(calledName(node)) ||
          (node.callee.type === "MemberExpression" &&
            node.callee.object.type === "ThisExpression")
        ) {
          return;
        }

        const owner = ancestor(node, isFunction);

        if (
          !(
            owner &&
            /timeout|deadline|signal/i.test(context.sourceCode.getText(owner))
          )
        ) {
          report(node);
        }
      },
    })
  ),
  "stat-ino-bigint": guard(
    "Windows file ids pass 2^53, so two files can share a rounded `ino`. Pass `{ bigint: true }`.",
    isBackend,
    (report, context) => ({
      CallExpression(node) {
        if (
          /^[fl]?stat(Sync)?$/.test(calledName(node)) &&
          /\bino\b/.test(
            context.sourceCode.getText(ancestor(node, isFunction) ?? node)
          ) &&
          !/bigint: true/.test(context.sourceCode.getText(node))
        ) {
          report(node);
        }
      },
    })
  ),
  "unique-temp-path": guard(
    "Two writers share this temp file. Put `randomUUID()` in its name.",
    isBackend,
    (report, context) => ({
      TemplateLiteral(node) {
        if (
          node.quasis.at(-1)?.value.raw.endsWith(".tmp") &&
          !/uuid|random/i.test(context.sourceCode.getText(node))
        ) {
          report(node);
        }
      },
    })
  ),
};

export default eslintCompatPlugin({ meta: { name: "guardrails" }, rules });
