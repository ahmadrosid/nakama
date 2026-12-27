// The guardrails for apps/web. index.ts says what a guardrail is.
import { calledName, guard, isWeb, PALE_TEXT, propertyName } from "./helpers";

export const webRules = {
  "link-button-not-native": guard(
    "Add `nativeButton={false}`, or this link acts as a button.",
    isWeb,
    (report, context) => ({
      JSXOpeningElement(node) {
        const text = context.sourceCode.getText(node);

        if (
          node.name.type === "JSXIdentifier" &&
          node.name.name === "Button" &&
          /\brender=\{\s*<(Link|NavLink|a)\b/.test(text) &&
          !/nativeButton=\{false\}/.test(text)
        ) {
          report(node);
        }
      },
    })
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
  "no-uncontrolled-value": guard(
    "`undefined` makes this field uncontrolled. Pass `null` or an empty string.",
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
};
