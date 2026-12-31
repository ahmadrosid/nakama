import { expect, test } from "bun:test";
import { join } from "node:path";
import { validatePluginManifest } from "../../plugins";

const script = join(
  import.meta.dir,
  "create-plugin",
  "scripts",
  "add-fonts.mjs"
);

type Get = (url: string) => Promise<Response>;

// SAFETY: The script exports inlineFonts; this test pins its shape.
const { inlineFonts } = (await import(script)) as {
  inlineFonts: (link: string, get: Get) => Promise<string>;
};

const LINK = "https://fonts.googleapis.com/css2?family=A&amp;display=swap";

const face = (subset: string, weight: number, file: string) =>
  `/* ${subset} */
@font-face {
  font-family: 'A';
  font-style: normal;
  font-weight: ${weight};
  src: url(${file}) format('woff2');
}
`;

const serve =
  (sheet: string, asked: string[] = []): Get =>
  async (url) => {
    asked.push(url);

    return new Response(url.includes("googleapis") ? sheet : "font");
  };

test("add-fonts puts each Latin font file in the CSS once", async () => {
  const asked: string[] = [];
  const file = "https://fonts.gstatic.com/a.woff2";

  const css = await inlineFonts(
    LINK,
    serve(
      face("cyrillic", 400, "https://fonts.gstatic.com/c.woff2") +
        face("latin", 400, file) +
        face("latin", 700, file),
      asked
    )
  );

  expect(asked).toEqual([LINK.replace("&amp;", "&"), file]);
  expect(css.match(/@font-face/g)).toHaveLength(1);
  expect(css).toContain("font-weight: 400 700;");
  expect(css).toContain(Buffer.from("font").toString("base64"));
  expect(css).not.toContain("https:");
});

test("add-fonts refuses other hosts and failed downloads", async () => {
  const sheet = face("latin", 400, "https://evil.test/a.woff2");

  await expect(
    inlineFonts("https://evil.test/css2", serve(sheet))
  ).rejects.toThrow();
  await expect(inlineFonts(LINK, serve(sheet))).rejects.toThrow();
  await expect(
    inlineFonts(LINK, async () => new Response("", { status: 404 }))
  ).rejects.toThrow();
});

test("build-plugin accepts and rejects the same manifests as the host", async () => {
  const scriptPath = join(
    import.meta.dir,
    "create-plugin",
    "scripts",
    "build-plugin.mjs"
  );

  const schemas = [
    { properties: {}, required: [], type: "object" },
    {
      properties: { q: { type: "string" } },
      required: ["q"],
      type: "object",
    },
    { properties: { q: { default: "", type: "string" } }, type: "object" },
    { enum: [], type: "string" },
    { type: "date" },
  ];

  const manifests = schemas.map((inputSchema) => ({
    actions: [
      {
        access: "member",
        description: "List tasks.",
        effect: "read",
        entry: "actions/list.js",
        inputSchema,
        key: "list",
      },
    ],
    apiVersion: 1,
    author: "Team",
    description: "Track tasks.",
    id: "task-hub",
    license: "MIT",
    minNakamaVersion: "0.4.47",
    name: "Task Hub",
    version: "1.0.0",
  }));

  // SAFETY: The script exports checkManifest; this test pins its shape.
  const { checkManifest } = (await import(scriptPath)) as {
    checkManifest: (
      manifest: (typeof manifests)[number],
      packageJson: { type: string; version: string },
      draftId: string
    ) => string[];
  };

  for (const value of manifests) {
    const host = validatePluginManifest(value).ok;

    const script =
      checkManifest(value, { type: "module", version: "1.0.0" }, "task-hub")
        .length === 0;

    expect({ schema: value.actions[0]?.inputSchema, script }).toEqual({
      schema: value.actions[0]?.inputSchema,
      script: host,
    });
  }
});

test("build-plugin accepts and rejects the same icons as the host", async () => {
  // SAFETY: The script exports checkManifest; this test pins its shape.
  const { checkManifest } = (await import(
    join(import.meta.dir, "create-plugin", "scripts", "build-plugin.mjs")
  )) as {
    checkManifest: (
      manifest: { icon: number | string },
      packageJson: { type: string; version: string },
      draftId: string
    ) => string[];
  };

  for (const icon of [
    "logo.png",
    "assets/logo.svg",
    "https://example.com/logo.png",
    "https://",
    "http://example.com/logo.png",
    "../logo.png",
    "logo.gif",
    "",
    7,
  ]) {
    const manifest = {
      apiVersion: 1,
      author: "Team",
      description: "Track tasks.",
      icon,
      id: "task-hub",
      license: "MIT",
      minNakamaVersion: "0.4.90",
      name: "Task Hub",
      version: "1.0.0",
    };

    const problems = checkManifest(
      manifest,
      { type: "module", version: "1.0.0" },
      "task-hub"
    );

    expect({ icon, ok: problems.length === 0 }).toEqual({
      icon,
      ok: validatePluginManifest(manifest).ok,
    });
  }
});
