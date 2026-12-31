import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import type {
  InstallPluginPackageRequest,
  PluginPackageRequest,
} from "@nakama/core/contract";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
// Loaded here, because the first install imports it inside a test: about 1 s of
// that test's 5 s on Windows.
import "pacote";
import { Header } from "tar";

type JsonValue =
  | boolean
  | null
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export function pluginTarball(
  entries: Array<{
    name: string;
    data?: Uint8Array;
    type?: "File" | "SymbolicLink" | "Link";
  }>
): Buffer {
  const chunks: Buffer[] = [];

  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? []);
    const header = Buffer.alloc(512);
    new Header({
      linkpath: entry.type ? "../../outside" : undefined,
      mode: 0o644,
      path: entry.name,
      size: data.length,
      type: entry.type ?? "File",
    }).encode(header);
    chunks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }

  return gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
}

const packages = new Map<
  string,
  {
    source: PluginPackageRequest;
    archive: Buffer;
    integrity: string;
    tarball?: string;
    token?: string;
  }
>();

const registry = setupServer(
  http.get(/^https:\/\/registry\.npmjs\.org(?::80)?\//, ({ request }) => {
    const path = decodeURIComponent(new URL(request.url).pathname.slice(1));
    const fixture = packages.get(path.replace(/\/fixture\.tgz$/, ""));

    // npm answers 404, not 401, for a restricted package the caller cannot read.
    if (
      !fixture ||
      (fixture.token &&
        request.headers.get("authorization") !== `Bearer ${fixture.token}`)
    ) {
      return new HttpResponse(null, { status: 404 });
    }

    if (path.endsWith("/fixture.tgz")) {
      return new HttpResponse(new Uint8Array(fixture.archive));
    }

    const { packageName: name, version } = fixture.source;

    return HttpResponse.json({
      "dist-tags": { latest: version },
      name,
      versions: {
        [version]: {
          dist: {
            integrity: fixture.integrity,
            tarball:
              fixture.tarball ??
              `https://registry.npmjs.org/${name}/fixture.tgz`,
          },
          name,
          version,
        },
      },
    });
  })
);

export function closePluginPackageRegistry() {
  registry.close();
}

export function pluginPackage(
  files: Record<string, string | Uint8Array>,
  options: {
    archive?: Buffer;
    packageJson?: Record<string, JsonValue>;
    integrity?: string;
    tarball?: string;
    token?: string;
  } = {}
): PluginPackageRequest {
  // Other MSW servers can dispose the shared interceptors between test files.
  registry.close();
  registry.listen({ onUnhandledRequest: "bypass" });
  const hash = createHash("sha256");

  for (const [name, data] of Object.entries(files)) {
    hash.update(name).update(data);
  }

  if (options.archive) {
    hash.update(options.archive);
  }

  hash.update(JSON.stringify(options.packageJson ?? {}));
  hash.update(options.integrity ?? "");
  hash.update(options.tarball ?? "").update(options.token ?? "");
  const packageName = `@nakama-test/fixture-${hash.digest("hex").slice(0, 24)}`;
  let version = "1.0.0";

  try {
    version =
      JSON.parse(Buffer.from(files["nakama.plugin.json"] ?? "{}").toString())
        .version ?? version;
  } catch {
    /* Invalid manifest fixtures still need registry metadata. */
  }

  const source = { packageName, version };

  const archive =
    options.archive ??
    pluginTarball(
      Object.entries({
        "package.json": JSON.stringify({
          name: packageName,
          version,
          ...options.packageJson,
        }),
        ...files,
      }).map(([name, data]) => ({
        data: Buffer.from(data),
        name: `package/${name}`,
      }))
    );

  const integrity =
    options.integrity ??
    `sha512-${createHash("sha512").update(archive).digest("base64")}`;

  packages.set(packageName, {
    archive,
    integrity,
    source,
    tarball: options.tarball,
    token: options.token,
  });

  return source;
}

/** Puts a finished archive in the registry under the name it already carries. */
export function publishPluginArchive(
  packageName: string,
  version: string,
  archive: Buffer
): PluginPackageRequest {
  registry.close();
  registry.listen({ onUnhandledRequest: "bypass" });
  const source = { packageName, version };

  packages.set(packageName, {
    archive,
    integrity: `sha512-${createHash("sha512").update(archive).digest("base64")}`,
    source,
  });

  return source;
}

/** Makes the registry answer with a newer latest version of a fixture package. */
export function publishPluginPackageVersion(
  packageName: string,
  version: string
) {
  const fixture = packages.get(packageName);

  if (!fixture) {
    throw new Error("Unknown fixture");
  }

  packages.set(packageName, {
    ...fixture,
    source: { packageName, version },
  });
}

export function approvedPluginPackage(
  source: PluginPackageRequest
): InstallPluginPackageRequest {
  const fixture = packages.get(source.packageName);

  if (!fixture) {
    throw new Error("Unknown fixture");
  }

  return {
    ...source,
    expectedDigest: createHash("sha256").update(fixture.archive).digest("hex"),
    expectedIntegrity: fixture.integrity,
  };
}
