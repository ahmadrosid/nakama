import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "..", "..", "..");

const WORKFLOWS_DIR = join(REPO_ROOT, ".github/workflows");

// Scopes that publish or sign artifacts, as opposed to reporting status.
const PUBLICATION_SCOPES = ["contents", "packages", "pages", "id-token"];

type Env = Record<string, string | undefined>;

type Step = { name?: string; run?: string; uses?: string; env?: Env };

type Job = {
  "timeout-minutes"?: number;
  permissions?: Record<string, string>;
  env?: Env;
  steps?: Step[];
};

type Workflow = {
  on?: {
    pull_request?: { paths?: string[]; "paths-ignore"?: string[] } | null;
  };
  permissions?: Record<string, string>;
  jobs?: Record<string, Job>;
};

async function workflows(): Promise<[string, Workflow][]> {
  const files = (await readdir(WORKFLOWS_DIR)).filter((file) =>
    file.endsWith(".yml")
  );

  return await Promise.all(
    files.map(async (file) => [
      file,
      // SAFETY: The workflow contract is asserted by this test's named shape and checked by fixtures.
      Bun.YAML.parse(
        await Bun.file(join(WORKFLOWS_DIR, file)).text()
      ) as Workflow,
    ])
  );
}

const installCommands = (script: string) =>
  [...script.matchAll(/bun\s+install\b[^\n;&|]*/g)].map(([command]) =>
    command.trim()
  );

// A dependency install may not run lifecycle scripts, and it may not resolve a
// lockfile it is free to rewrite.
const unsafeInstalls = (label: string, script: string) =>
  installCommands(script)
    .filter(
      (command) =>
        !(
          command.includes("--ignore-scripts") &&
          command.includes("--frozen-lockfile")
        )
    )
    .map((command) => `${label}: ${command}`);

const publishPermissions = (workflow: Workflow, job: Job) =>
  PUBLICATION_SCOPES.filter(
    (scope) => (job.permissions ?? workflow.permissions)?.[scope] === "write"
  );

describe("dependency installs in CI", () => {
  test("never run lifecycle scripts and stay lockfile pinned", async () => {
    const unsafe = (await workflows()).flatMap(([file, workflow]) =>
      Object.entries(workflow.jobs ?? {}).flatMap(([name, job]) =>
        (job.steps ?? []).flatMap((step) =>
          unsafeInstalls(
            `${file} ${name} (${step.name ?? "run"})`,
            step.run ?? ""
          )
        )
      )
    );

    expect(unsafe).toEqual([]);
  });

  test("run in jobs that stop on their own, with actions pinned by hash", async () => {
    const jobs = (await workflows()).flatMap(([file, workflow]) =>
      Object.entries(workflow.jobs ?? {}).map(
        ([name, job]) => [`${file} ${name}`, job] as const
      )
    );

    const endless = jobs
      .filter(([, job]) => !job["timeout-minutes"])
      .map(([label]) => label);

    const unpinned = jobs.flatMap(([label, job]) =>
      (job.steps ?? [])
        .filter(({ uses }) => uses && !/@[0-9a-f]{40}$/.test(uses))
        .map(({ uses }) => `${label}: ${uses}`)
    );

    expect({ endless, unpinned }).toEqual({ endless: [], unpinned: [] });
  });

  test("never share a job with artifact publication permissions", async () => {
    const privileged = (await workflows()).flatMap(([file, workflow]) =>
      Object.entries(workflow.jobs ?? {})
        .filter(([, job]) =>
          (job.steps ?? []).some(
            (step) => installCommands(step.run ?? "").length > 0
          )
        )
        .flatMap(([name, job]) =>
          publishPermissions(workflow, job).map(
            (scope) => `${file} ${name} installs with ${scope}: write`
          )
        )
    );

    expect(privileged).toEqual([]);
  });

  test("never run in a job that exposes credentials to every step", async () => {
    const exposed = (await workflows()).flatMap(([file, workflow]) =>
      Object.entries(workflow.jobs ?? {})
        .filter(
          ([, job]) =>
            (job.steps ?? []).some(
              (step) => installCommands(step.run ?? "").length > 0
            ) &&
            Object.values(job.env ?? {}).some((value) =>
              value?.includes("secrets.")
            )
        )
        .map(([name]) => `${file} ${name} exports secrets to its install step`)
    );

    expect(exposed).toEqual([]);
  });
});

describe("checks that main requires", () => {
  test("start on every PR, so none waits forever for a result", async () => {
    const required = ["quality.yml", "knip.yml", "unit-tests.yml"];

    const filtered = (await workflows())
      .filter(([file]) => required.includes(file))
      .map(([file, { on }]) => ({
        file,
        filter: on?.pull_request?.paths ?? on?.pull_request?.["paths-ignore"],
        runsOnPrs: on !== undefined && "pull_request" in on,
      }));

    expect(filtered.toSorted((a, b) => a.file.localeCompare(b.file))).toEqual([
      { file: "knip.yml", filter: undefined, runsOnPrs: true },
      { file: "quality.yml", filter: undefined, runsOnPrs: true },
      { file: "unit-tests.yml", filter: undefined, runsOnPrs: true },
    ]);
  });
});

describe("pinned binaries", () => {
  test("every image starts from a digest, and every Bun canary is the same one", async () => {
    const dockerfile = await Bun.file(join(REPO_ROOT, "Dockerfile")).text();

    const mutable = Array.from(
      dockerfile.matchAll(/^FROM (?:--\S+ )?(\S+)/gm),
      ([, image = ""]) => image
    ).filter((image) => image !== "scratch" && !image.includes("@sha256:"));

    expect(mutable).toEqual([]);

    // SAFETY: the root manifest declares its dev dependencies as strings.
    const { devDependencies } = (await Bun.file(
      join(REPO_ROOT, "package.json")
    ).json()) as { devDependencies: Record<string, string> };

    const canaries = Object.entries(devDependencies)
      .filter(([name]) => name.startsWith("@oven/bun-"))
      .map(([, version]) => version);

    expect(new Set(canaries).size).toBe(1);
  });
});

describe("repository defaults", () => {
  test("text files keep LF, and Compose publishes on loopback only", async () => {
    const attributes = await Bun.file(join(REPO_ROOT, ".gitattributes")).text();

    expect(attributes).toMatch(/^\* text=auto eol=lf$/m);

    // SAFETY: Compose defines services and their ports with this shape.
    const compose = Bun.YAML.parse(
      await Bun.file(join(REPO_ROOT, "docker-compose.yaml")).text()
    ) as { services: Record<string, { ports?: (object | string)[] }> };

    const ports = Object.values(compose.services).flatMap(
      (service) => service.ports ?? []
    );

    expect(
      ports.filter((port) => !String(port).startsWith("127.0.0.1:"))
    ).toEqual([]);
  });
});

describe("nested installs declared by the repository", () => {
  test("install the docs workspace frozen and without scripts", async () => {
    // SAFETY: This test reads the repository package manifest and checks its scripts contract.
    const manifest = (await Bun.file(
      join(REPO_ROOT, "package.json")
    ).json()) as {
      scripts: Record<string, string>;
    };

    const unsafe = Object.entries(manifest.scripts).flatMap(([name, script]) =>
      unsafeInstalls(`package.json ${name}`, script)
    );

    expect(unsafe).toEqual([]);
  });
});
