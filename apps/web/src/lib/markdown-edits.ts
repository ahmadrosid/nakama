export type Edit = (input: HTMLTextAreaElement) => void;

interface Style {
  fence?: boolean;
  link?: boolean;
  prefix: string;
  spaced?: boolean;
  suffix?: string;
  trim?: boolean;
}

const URL_HINT = "url";

const LIST_ITEM = /^(\s*)([*-]|(\d+)\.)\s(?:(\[[ x]\])\s)?(.*)$/i;

const NUMBERED_ITEM = /^(\s*)(\d+)(\.\s.*)$/;

export function replaceText(
  input: HTMLTextAreaElement,
  start: number,
  end: number,
  text: string
) {
  input.focus();
  input.setSelectionRange(start, end);

  if (start !== end || text) {
    document.execCommand(text ? "insertText" : "delete", false, text);
  }
}

function lineStart(value: string, at: number) {
  return value.slice(0, at).lastIndexOf("\n") + 1;
}

function lineEnd(value: string, at: number) {
  const next = value.indexOf("\n", at);

  return next === -1 ? value.length : next;
}

export function wordStart(value: string, at: number) {
  let start = at;

  while (start > 0 && start < value.length && /\S/.test(value[start - 1])) {
    start -= 1;
  }

  return start;
}

function wordEnd(value: string, at: number, stop: RegExp) {
  const length = value.slice(at).search(stop);

  return length === -1 ? value.length : at + length;
}

function hasLines(text: string) {
  return text.trim().includes("\n");
}

function blankLines(value: string, start: number, end: number) {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const above = before.length - before.replace(/(?<!\n)\n+$/, "").length;
  const below = after.length - after.replace(/^\n+/, "").length;

  return {
    above: before.trim() ? "\n".repeat(Math.max(0, 2 - above)) : "",
    below: after.trim() ? "\n".repeat(Math.max(0, 2 - below)) : "",
  };
}

export function wrap({
  fence = false,
  link = false,
  prefix,
  spaced = false,
  suffix = "",
  trim = false,
}: Style): Edit {
  return (input) => {
    const { selectionEnd: to, selectionStart: from, value } = input;
    const block = fence && hasLines(value.slice(from, to));
    let before = block ? "```\n" : prefix;
    let after = block ? "\n```" : suffix;
    let start = from;
    let end = to;

    if (from === to) {
      start = wordStart(value, from);
      end = wordEnd(value, to, spaced ? /\n/ : /\s/);
    } else if (
      value.slice(0, from).endsWith(before) &&
      value.slice(to).startsWith(after)
    ) {
      start -= before.length;
      end += after.length;
    }

    const text = value.slice(start, end);

    if (spaced) {
      const { above, below } = blankLines(value, start, end);

      before = above + before;
      after += below;
    }

    if (text.startsWith(before) && text.endsWith(after)) {
      const inner = text.slice(before.length, text.length - after.length);

      const caret = Math.min(
        Math.max(from - before.length, start),
        start + inner.length
      );

      replaceText(input, start, end, inner);

      if (from === to) {
        input.setSelectionRange(caret, caret);
      } else {
        input.setSelectionRange(start, start + inner.length);
      }
    } else if (link && text) {
      const url = /https?:\/\//.test(text);
      const caret = start + 1 + (url ? 0 : text.length + 2);

      replaceText(input, start, end, url ? `[](${text})` : `[${text}](url)`);
      input.setSelectionRange(caret, url ? caret : caret + URL_HINT.length);
    } else {
      const lead = trim ? text.length - text.trimStart().length : 0;
      const core = trim ? text.trim() : text;
      const tail = text.slice(lead + core.length);

      replaceText(
        input,
        start,
        end,
        `${text.slice(0, lead)}${before}${core}${after}${tail}`
      );
      input.setSelectionRange(
        from + before.length + lead,
        to + before.length - tail.length
      );
    }
  };
}

export function prefixLines(prefix: string): Edit {
  const single = wrap({ prefix, spaced: true });

  return (input) => {
    const { selectionEnd: end, selectionStart: start, value } = input;
    const text = value.slice(start, end);

    if (!hasLines(text)) {
      single(input);

      return;
    }

    const lines = text.split("\n");

    if (lines.every((line) => line.startsWith(prefix))) {
      const plain = lines.map((line) => line.slice(prefix.length)).join("\n");

      replaceText(input, start, end, plain);
      input.setSelectionRange(start, start + plain.length);

      return;
    }

    const { above, below } = blankLines(value, start, end);
    const marked = lines.map((line) => prefix + line).join("\n");

    replaceText(input, start, end, above + marked + below);
    input.setSelectionRange(
      start + above.length,
      start + above.length + marked.length
    );
  };
}

function withoutMarks(text: string, numbered: boolean) {
  const mark = numbered ? /^\d+\.\s+/ : /^- /;
  const lines = text.split("\n");

  return lines.every((line) => mark.test(line))
    ? lines.map((line) => line.replace(mark, "")).join("\n")
    : null;
}

export function toggleList(numbered: boolean): Edit {
  return (input) => {
    const { selectionEnd: to, selectionStart: from, value } = input;
    const start = lineStart(value, from);
    const end = lineEnd(value, to);
    const text = value.slice(start, end);
    const unmarked = withoutMarks(text, numbered);
    const rest = unmarked ?? text;
    const plain = withoutMarks(rest, !numbered) ?? rest;

    const { above, below } =
      unmarked === null
        ? blankLines(value, start, end)
        : { above: "", below: "" };

    const next =
      unmarked === null
        ? plain
            .split("\n")
            .map((line, index) => `${numbered ? `${index + 1}.` : "-"} ${line}`)
            .join("\n")
        : plain;

    const first = start + above.length;

    replaceText(input, start, end, above + next + below);

    if (from === to) {
      const caret = Math.max(first, first + next.length - (end - to));

      input.setSelectionRange(caret, caret);
    } else {
      input.setSelectionRange(first, first + next.length);
    }
  };
}

export function continueList(input: HTMLTextAreaElement) {
  const { selectionEnd: to, selectionStart: from, value } = input;
  const start = lineStart(value, from);
  const end = lineEnd(value, from);
  const item = LIST_ITEM.exec(value.slice(start, end));

  if (!item || to > end) {
    return false;
  }

  const [, indent = "", mark = "", digits, task, text = ""] = item;

  if (!text.trim()) {
    replaceText(input, start, end, "");

    return true;
  }

  let number = Number(digits) + 1;
  const next = `${indent}${digits ? `${number}.` : mark} ${task ? "[ ] " : ""}`;

  if (from === start && to === start) {
    replaceText(input, start, start, `${next}\n`);

    return true;
  }

  let after = value.slice(to, end);
  let last = end;

  while (digits && last < value.length) {
    const lineAt = last + 1;
    const lineTo = lineEnd(value, lineAt);

    const [, space, count, rest] =
      NUMBERED_ITEM.exec(value.slice(lineAt, lineTo)) ?? [];

    if (space !== indent || Number(count) !== number) {
      break;
    }

    number += 1;
    after += `\n${space}${number}${rest}`;
    last = lineTo;
  }

  const added = `\n${next}`;

  if (last === end) {
    replaceText(input, from, to, added);
  } else {
    replaceText(input, from, last, added + after);
    input.setSelectionRange(from + added.length, from + added.length);
  }

  return true;
}

export function indentLines(input: HTMLTextAreaElement, outdent: boolean) {
  const { selectionEnd, selectionStart, value } = input;

  if (selectionStart === selectionEnd) {
    return false;
  }

  const start = lineStart(value, selectionStart);
  const end = lineEnd(value, selectionEnd);
  const text = value.slice(start, end);

  const next = text
    .split("\n")
    .map((line) => (outdent ? line.replace(/^(\t| {1,2})/, "") : `  ${line}`))
    .join("\n");

  if (next !== text) {
    replaceText(input, start, end, next);
  }

  input.setSelectionRange(start, start + next.length);

  return true;
}

function withoutSlash(url: string) {
  return url.trim().replace(/\/$/, "");
}

function isUrl(text: string) {
  return (
    URL.canParse(text) &&
    withoutSlash(new URL(text).href) === withoutSlash(text)
  );
}

function tableText(table: HTMLTableElement) {
  const [header = [], ...rows] = [...table.rows].map((row) =>
    [...row.cells].map(
      (cell) =>
        (cell.textContent ?? "")
          .trim()
          .replaceAll("|", String.raw`\|`)
          .replaceAll("\n", " ") || "\u00A0"
    )
  );

  return `\n${[header, header.map(() => "--"), ...rows]
    .map((cells) => cells.join(" | "))
    .join("\n")}\n\n`;
}

function linkText(link: HTMLAnchorElement, label: string) {
  const card = link.dataset.hovercardType;

  if (label.startsWith("@") && (card === "user" || card === "team")) {
    return label;
  }

  if (
    link.className.includes("commit-link") ||
    (card && card !== "user") ||
    withoutSlash(link.href).toLowerCase() === withoutSlash(label).toLowerCase()
  ) {
    return link.href;
  }

  return `[${label}](${link.href})`;
}

function withLinks(page: Document, plain: string) {
  const walker = page.createTreeWalker(
    page.body,
    NodeFilter.SHOW_ELEMENT + NodeFilter.SHOW_TEXT,
    (node) =>
      node.parentElement?.closest("a[href]")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
  );

  let text = plain;
  let from = 0;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const label = (node.textContent ?? "").replaceAll(/[\t\n\r ]+/g, " ");

    if (node instanceof Text) {
      from += label.trimStart().length;
    } else if (
      node instanceof HTMLAnchorElement &&
      node.hasAttribute("href") &&
      label.trim()
    ) {
      const at = text.indexOf(label, from);

      if (at !== -1) {
        const link = linkText(node, label);

        text = text.slice(0, at) + link + text.slice(at + label.length);
        from = at + link.length;
      }
    }
  }

  return text;
}

function pastedText(input: HTMLTextAreaElement, data: DataTransfer) {
  const { selectionEnd, selectionStart, value } = input;
  const plain = data.getData("text/plain");
  const selected = value.slice(selectionStart, selectionEnd);
  const before = value.slice(0, selectionStart);
  const markdown = data.getData("text/x-gfm");
  const html = data.getData("text/html");

  if (
    selected &&
    isUrl(plain) &&
    !isUrl(selected.trim()) &&
    !before.endsWith("](")
  ) {
    return `[${selected}](${plain.trim()})`;
  }

  const links = data.getData("text/uri-list").split("\r\n");
  const isImage = (link: string) => /\.(gif|png|jpe?g)$/i.test(link);

  if (links.some(isImage)) {
    return links
      .map((link) => (isImage(link) ? `\n![](${link})\n` : link))
      .join("");
  }

  if (markdown) {
    return markdown;
  }

  if (!html) {
    return null;
  }

  const page = new DOMParser().parseFromString(
    html.replaceAll("\u00A0", " "),
    "text/html"
  );

  const table = page.querySelector("table");

  if (
    table &&
    page.body.textContent?.trim() === table.textContent?.trim() &&
    table.rows.length > 0
  ) {
    return tableText(table);
  }

  return before.endsWith("@") || !plain.trim()
    ? null
    : withLinks(page, plain.trim());
}

export function pasteText(input: HTMLTextAreaElement, data: DataTransfer) {
  const text = pastedText(input, data);

  if (text === null || text === data.getData("text/plain").trim()) {
    return false;
  }

  replaceText(input, input.selectionStart, input.selectionEnd, text);

  return true;
}
