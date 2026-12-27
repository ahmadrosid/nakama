import { relative, resolve } from "node:path";
import {
  type Context,
  defineRule,
  type ESTree,
  type Visitor,
} from "@oxlint/plugins";

export type Node = ESTree.Node;

export type Report = (node: Node) => void;

const ROOT = resolve(import.meta.dirname, "../../..");

export const isTest = (file: string) =>
  /\.test\.|(^|\/)test-|test-helpers|test-fixtures|\/testing\/|\/tests\//.test(
    file
  );

export const isSource = (file: string) =>
  /^(apps|packages)\//.test(file) && !isTest(file);

export const isWeb = (file: string) =>
  file.startsWith("apps/web/src/") && !isTest(file);

export const isBackend = (file: string) =>
  isSource(file) && !file.startsWith("apps/web/");

/** Build and dev scripts run while a person watches them. */
export const isRuntime = (file: string) =>
  isBackend(file) && !/(^|\/)scripts\/|\/dev\.ts$/.test(file);

export const isServer = (file: string) =>
  file.startsWith("apps/server/src/") && !isTest(file);

export const isDb = (file: string) =>
  file.startsWith("packages/db/src/") && !isTest(file);

export function guard(
  message: string,
  appliesTo: (file: string) => boolean,
  visit: (report: Report, context: Context) => Visitor
) {
  return defineRule({
    createOnce(context) {
      const report: Report = (node) => {
        const file = relative(ROOT, context.filename).replaceAll("\\", "/");

        if (appliesTo(file)) {
          context.report({ messageId: "found", node });
        }
      };

      return visit(report, context);
    },
    meta: {
      docs: { description: message },
      messages: { found: message },
      type: "problem",
    },
  });
}

export function propertyName(
  node: Node | null | undefined
): string | undefined {
  if (node?.type !== "MemberExpression") {
    return;
  }

  if (node.property.type === "Identifier" && !node.computed) {
    return node.property.name;
  }

  return node.property.type === "Literal"
    ? String(node.property.value)
    : undefined;
}

/** `foo` for both `foo()` and `x.foo()`. */
export function calledName(node: ESTree.CallExpression): string {
  return node.callee.type === "Identifier"
    ? node.callee.name
    : (propertyName(node.callee) ?? "");
}

export function keyName(node: { key: Node }): string {
  if (node.key.type === "Identifier") {
    return node.key.name;
  }

  return node.key.type === "Literal" ? String(node.key.value) : "";
}

export function isFunction(node: Node): boolean {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  );
}

export function ancestor(
  node: Node,
  matches: (parent: Node) => boolean
): Node | null {
  let parent = node.parent;

  while (parent && !matches(parent)) {
    parent = parent.parent;
  }

  return parent;
}

export const isProcessEnv = (node: Node) =>
  node.type === "MemberExpression" &&
  node.object.type === "Identifier" &&
  node.object.name === "process" &&
  propertyName(node) === "env";

/** `null`, `undefined`, `false`, `""`, `[]`, `{}` or an empty body. */
export function isNothing(node: Node): boolean {
  switch (node.type) {
    case "Literal":
      return node.value === null || node.value === false || node.value === "";
    case "Identifier":
      return node.name === "undefined";
    case "ArrayExpression":
      return node.elements.length === 0;
    case "ObjectExpression":
      return node.properties.length === 0;
    case "BlockStatement":
      return node.body.length === 0;
    default:
      return false;
  }
}

/** The callback of `.on("data", ...)` that holds this node, if any. */
export function isInDataListener(node: Node): boolean {
  const callback = ancestor(node, isFunction);
  const call = callback?.parent;

  return (
    call?.type === "CallExpression" &&
    calledName(call) === "on" &&
    call.arguments[0]?.type === "Literal" &&
    call.arguments[0].value === "data"
  );
}

export const CONFIG_WRITERS =
  /^(writeParsedConfigIni|writeUserConfig|writeConfigIni|write\w+ConfigIni)$/;

export const PALE_TEXT =
  /(^|\s)text-(amber|yellow|red|green|orange|blue|emerald|sky|rose)-(50|100|200|300)(\/\d+)?(\s|$)/;

/** Repeated groups and lazy any-character runs scan again from each start. */
export const QUADRATIC =
  /\((\?:)?[^()]*[+*][^()]*\)[+*{]|\((\?:)?[^()]*\{\d+\}\)\*|\[\\s\\S\]\*\?/;
