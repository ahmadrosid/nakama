interface Properties {
  href?: string;
  kind?: string;
  login?: string;
  name?: string;
  number?: string;
  repository?: string;
}

interface MarkdownNode {
  children?: MarkdownNode[];
  properties?: Properties;
  tagName?: string;
  type: string;
  value?: string;
}

const LITERAL = new Set(["a", "code", "pre"]);

const TOKEN =
  /(?<![\w./-])(?<repository>[\w-]+\/[\w.-]+)#(?<there>[1-9]\d*)(?!\w)|(?<!\w)(?:#|GH-)(?<here>[1-9]\d*)(?!\w)|(?<![\w@])@(?<login>[a-z\d](?:-?[a-z\d]){0,38})(?![\w/-])|:(?=[\w+-]{1,64}:)(?<emoji>[+-]1|[\w+-]*[a-z][\w+-]*|100|1234):/gi;

const REFERENCE_URL =
  /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/(?:issues|pull)\/([1-9]\d*)$/;

const ALERT = /^\[!(note|tip|important|warning|caution)\]$/i;

function element(
  tagName: string,
  properties: Properties,
  children: MarkdownNode[]
): MarkdownNode {
  return { children, properties, tagName, type: "element" };
}

function text(value: string): MarkdownNode {
  return { type: "text", value };
}

function splitText(value: string) {
  const parts: MarkdownNode[] = [];
  let from = 0;

  for (const match of value.matchAll(TOKEN)) {
    const { emoji, here, login, repository, there } = match.groups ?? {};
    const label = [text(match[0])];

    if (match.index > from) {
      parts.push(text(value.slice(from, match.index)));
    }

    if (emoji) {
      parts.push(element("gh-emoji", { name: emoji.toLowerCase() }, label));
    } else if (login) {
      parts.push(element("gh-mention", { login }, label));
    } else {
      parts.push(
        element("gh-reference", { number: here ?? there, repository }, label)
      );
    }

    from = match.index + match[0].length;
  }

  if (from < value.length) {
    parts.push(text(value.slice(from)));
  }

  return parts;
}

function linkTokens(node: MarkdownNode) {
  node.children = node.children?.flatMap((child) => {
    if (child.type === "text") {
      return splitText(child.value ?? "");
    }

    const label = child.children?.at(0)?.value;

    const [, repository, number] =
      child.tagName === "a" && child.properties?.href === label
        ? (REFERENCE_URL.exec(label ?? "") ?? [])
        : [];

    if (repository) {
      return element("gh-reference", { number, repository }, [
        text(`${repository}#${number}`),
      ]);
    }

    if (!LITERAL.has(child.tagName ?? "")) {
      linkTokens(child);
    }

    return child;
  });
}

function toAlert(quote: MarkdownNode) {
  const [paragraph, ...blocks] = (quote.children ?? []).filter(
    ({ type }) => type === "element"
  );

  const [first, second, ...rest] = paragraph?.children ?? [];
  const [, kind] = ALERT.exec(first?.value?.trim() ?? "") ?? [];

  if (
    paragraph?.tagName !== "p" ||
    !kind ||
    (second ? second.tagName !== "br" : blocks.length === 0)
  ) {
    return quote;
  }

  return element("gh-alert", { kind: kind.toLowerCase() }, [
    ...(second ? [element("p", {}, rest)] : []),
    ...blocks,
  ]);
}

export function githubTokens() {
  return (root: MarkdownNode) => {
    root.children = root.children?.map((child) =>
      child.tagName === "blockquote" ? toAlert(child) : child
    );
    linkTokens(root);
  };
}

function splitLines(node: MarkdownNode) {
  node.children = node.children?.flatMap((child) => {
    if (child.type !== "text") {
      splitLines(child);

      return child;
    }

    return (child.value ?? "")
      .split(/\r?\n/)
      .flatMap((line, index) => [
        ...(index > 0 ? [{ type: "break" }] : []),
        ...(line ? [text(line)] : []),
      ]);
  });
}

export function githubLines() {
  return splitLines;
}
