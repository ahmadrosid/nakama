// Page and CSS checks of build-plugin.mjs.
// At-rules whose blocks hold style rules; those rules need the plugin scope.
const GROUP_AT_RULE = /^@(media|container|supports|layer|scope)\b/;

export function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

function matchRules(file, text, rules) {
  return rules.flatMap(([pattern, message]) =>
    [...text.matchAll(pattern)].map(
      ({ index }) => `${file}:${lineOf(text, index)}: ${message}`
    )
  );
}

function stripCssComments(css) {
  // Keep line breaks so reported line numbers stay right.
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\n]/g, " ")
  );
}

const JSX_STYLE_RULES = [
  [/<h[1-6][\s>]/g, "use Section; the host shows the page title"],
  [
    /<(button|input|select|textarea|table)[\s>]/g,
    "use the ctx.ui component, not a plain HTML control",
  ],
];

const JSX_RULES = [
  [
    /from\s+["'](react|react-dom|@nakama\/[^"']*)["']/g,
    "do not import React or Nakama packages; use ctx.React and ctx.ui",
  ],
  [
    /\b(const|let|var)\s+React\s*=/g,
    "do not shadow React; keep the template's module-level `let React` set in apply",
  ],
  [/\b(toast|cn)\(/g, "not available in plugins; see src/nakama-plugin.d.ts"],
  [
    /className="(?:[^"]*\s)?(?:flex|grid|gap|p[xytblr]?|m[xytblr]?|w|h|text|bg|border|rounded)-[a-z0-9]/g,
    "Tailwind classes do not work in plugins; use src/ui.css",
  ],
];

/** Page code that breaks the rules in SKILL.md. */
export function lintPage(file, source, design) {
  const problems = matchRules(
    file,
    source,
    design ? JSX_RULES : [...JSX_STYLE_RULES, ...JSX_RULES]
  );

  for (const match of source.matchAll(/<DialogContent\b/g)) {
    const tag = source
      .slice(match.index, match.index + 400)
      .split(/<(?!DialogContent)/)[0];

    if (!tag.includes("data-plugin-id")) {
      problems.push(
        `${file}:${lineOf(source, match.index)}: add data-plugin-id={ctx.pluginId} to DialogContent so plugin CSS reaches the dialog`
      );
    }
  }

  for (const match of source.matchAll(/<TableCell\b[\s\S]*?<\/TableCell>/g)) {
    const cell = match[0];

    if (!design && /<Button\b/.test(cell) && !/variant="link"/.test(cell)) {
      problems.push(
        `${file}:${lineOf(source, match.index)}: no button columns; make the name cell a link Button that opens a dialog with the actions`
      );
    }
  }

  return problems;
}

/** CSS that breaks the scoping and token rules in SKILL.md. */
export function lintCss(file, source, pluginId, design) {
  const css = stripCssComments(source);

  const rules = [
    [
      /#[0-9a-fA-F]{3,8}\b/g,
      "use a host color variable such as var(--primary), not a hex color",
    ],
    [/\b(rgba?|hsla?)\(/g, "use a host color variable, not a raw color"],
    [/gradient\(/g, "no gradients"],
    [/box-shadow\s*:(?!\s*none)/g, "no shadows; Nakama pages use borders"],
    [/\b9{3,}px/g, "no pill shapes; use Badge or var(--n-radius)"],
    [/text-transform\s*:\s*uppercase/g, "no all-caps labels"],
    [/letter-spacing\s*:/g, "no letter-spaced labels"],
  ];

  const problems = matchRules(file, css, [
    [/@import|url\(\s*["']?(https?:)?\/\//g, "loads from the network"],
    ...(design ? [] : rules),
  ]);

  // Every style rule needs the plugin scope, also inside @media and @container.
  const scope = `[data-plugin-id="${pluginId}"]`;
  const open = [];
  let start = 0;

  for (let index = 0; index < css.length; index += 1) {
    const char = css[index];

    if (char === "{") {
      const selector = css.slice(start, index).trim();
      let done = open.at(-1) ?? false;

      if (!(done || GROUP_AT_RULE.test(selector))) {
        // @keyframes, @font-face, and the like hold no style rules.
        if (!(selector.startsWith("@") || selector.includes(scope))) {
          problems.push(
            `${file}:${lineOf(css, index)}: nest "${selector}" under ${scope}`
          );
        }

        done = true;
      }

      open.push(done);
      start = index + 1;
    } else if (char === "}") {
      open.pop();
      start = index + 1;
    } else if (char === ";") {
      start = index + 1;
    }
  }

  return problems;
}

/**
 * Classes that ui.css styles and no page file uses, such as a misspelled one.
 * The scaffold brings spare `plugin-` classes and
 * the host sets `dark`, so those do not count.
 */
export function lintClasses(file, source, page) {
  const css = stripCssComments(source).replace(/url\([^)]*\)/g, "");
  const words = new Set(page.match(/[\w-]+/g));
  // `shade-${level}` uses every class that starts with "shade-".
  const prefixes = [...page.matchAll(/([\w-]+)\$\{/g)].map(([, name]) => name);
  const unused = new Set();

  for (const [, selector] of css.matchAll(/([^{};]*)\{/g)) {
    for (const [, name] of selector.matchAll(
      /\.(?!plugin-|dark\b)([a-zA-Z][\w-]*)/g
    )) {
      if (
        !(words.has(name) || prefixes.some((start) => name.startsWith(start)))
      ) {
        unused.add(name);
      }
    }
  }

  return [...unused].map(
    (name) =>
      `${file}: no element has the class "${name}"; fix the name in the page or remove the rule`
  );
}
