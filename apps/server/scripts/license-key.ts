import {
  createPrivateKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
} from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { License } from "../src/ee/license-key";

const PRIVATE_KEY_PATH = join(
  process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"),
  "nakama",
  "license-signing-key.pem"
);

const PUBLIC_KEY_PATH = join(
  import.meta.dir,
  "../src/ee/license-public-key.ts"
);

const USAGE = `Usage:
  bun run license keygen
  bun run license sign --customer "Acme" --expires 2027-12-31`;

export function signLicense(license: License, privateKey: KeyObject): string {
  const payload = Buffer.from(JSON.stringify(license)).toString("base64url");
  const signature = sign(null, Buffer.from(payload), privateKey);

  return `${payload}.${signature.toString("base64url")}`;
}

function keygen(): void {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");

  mkdirSync(dirname(PRIVATE_KEY_PATH), { mode: 0o700, recursive: true });
  // `wx` refuses to replace a key: every license it signed would stop working.
  writeFileSync(
    PRIVATE_KEY_PATH,
    privateKey.export({ format: "pem", type: "pkcs8" }),
    { flag: "wx", mode: 0o600 }
  );

  const encoded = publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");

  const source = readFileSync(PUBLIC_KEY_PATH, "utf8");
  writeFileSync(
    PUBLIC_KEY_PATH,
    source.replace(
      /(LICENSE_PUBLIC_KEY[^=]*=\s*)"[^"]*"/,
      (_match, start: string) => `${start}"${encoded}"`
    )
  );
  console.log(
    `Private key: ${PRIVATE_KEY_PATH}\nKeep a backup and never commit it.\nPublic key: written to ${PUBLIC_KEY_PATH}. Commit that file.`
  );
}

function main(): void {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { customer: { type: "string" }, expires: { type: "string" } },
  });

  const [command] = positionals;

  if (command === "keygen") {
    keygen();

    return;
  }

  const customer = values.customer?.trim();
  const expiresAt = `${values.expires}T23:59:59.999Z`;

  if (
    command !== "sign" ||
    !customer ||
    !/^\d{4}-\d{2}-\d{2}T/.test(expiresAt) ||
    !(Date.parse(expiresAt) > Date.now())
  ) {
    console.error(USAGE);
    process.exit(1);
  }

  console.log(
    signLicense(
      { customer, expiresAt },
      createPrivateKey(readFileSync(PRIVATE_KEY_PATH))
    )
  );
}

if (import.meta.main) {
  main();
}
