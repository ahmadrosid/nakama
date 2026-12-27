// SPDX-License-Identifier: Elastic-2.0
import { createPublicKey, verify } from "node:crypto";
import {
  getUserConfigPath,
  NakamaApiError,
  parseIniWithSections,
  readTextOrNull,
  withUserConfigSaveLock,
  writeParsedConfigIni,
} from "@nakama/core";
import { z } from "zod";
import { LICENSE_PUBLIC_KEY } from "./license-public-key";

const licenseSchema = z.object({
  customer: z.string().min(1),
  expiresAt: z.iso.datetime(),
});

export type License = z.infer<typeof licenseSchema>;

type LicenseState =
  | { license: License; status: "expired" | "valid" }
  | { status: "invalid" | "missing" };

/** Reads `<payload>.<signature>`, both base64url. Works offline. */
export function readLicense(
  key = process.env.NAKAMA_LICENSE_KEY,
  publicKey = LICENSE_PUBLIC_KEY,
  now = Date.now()
): LicenseState {
  const [payload, signature, ...rest] = key?.trim().split(".") ?? [];

  if (!payload) {
    return { status: "missing" };
  }

  if (!(signature && publicKey) || rest.length > 0) {
    return { status: "invalid" };
  }

  try {
    const signed = verify(
      null,
      Buffer.from(payload),
      createPublicKey({
        format: "der",
        key: Buffer.from(publicKey, "base64"),
        type: "spki",
      }),
      Buffer.from(signature, "base64url")
    );

    if (!signed) {
      return { status: "invalid" };
    }

    const license = licenseSchema.parse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))
    );

    return {
      license,
      status: Date.parse(license.expiresAt) > now ? "valid" : "expired",
    };
  } catch {
    return { status: "invalid" };
  }
}

const LICENSE_SECTION = "license";

async function readConfig() {
  return parseIniWithSections(
    (await readTextOrNull(getUserConfigPath())) ?? ""
  );
}

async function readSavedKey(): Promise<string> {
  return (await readConfig()).sections[LICENSE_SECTION]?.key ?? "";
}

/** Read on each use, so a new or ended key counts without a restart. */
export async function hasEnterpriseLicense(
  publicKey = LICENSE_PUBLIC_KEY
): Promise<boolean> {
  return (
    readLicense(process.env.NAKAMA_LICENSE_KEY, publicKey).status === "valid" ||
    readLicense(await readSavedKey(), publicKey).status === "valid"
  );
}

/** Saves a key from the Roles tab for the whole install. */
export async function saveLicenseKey(
  key: string,
  publicKey = LICENSE_PUBLIC_KEY
): Promise<License> {
  const state = readLicense(key, publicKey);

  if (state.status !== "valid") {
    throw new NakamaApiError(
      state.status === "expired"
        ? "This license key has ended."
        : "This license key is not valid.",
      400
    );
  }

  await withUserConfigSaveLock(async () => {
    const parsed = await readConfig();

    await writeParsedConfigIni(parsed.global, {
      ...parsed.sections,
      [LICENSE_SECTION]: { key: key.trim() },
    });
  });

  return state.license;
}

/** What to tell the operator at startup, or null when there is nothing wrong. */
export async function licenseWarning(): Promise<string | null> {
  if (await hasEnterpriseLicense()) {
    return null;
  }

  const state = readLicense(
    process.env.NAKAMA_LICENSE_KEY || (await readSavedKey())
  );

  if (state.status === "expired") {
    return `The Nakama license key ended on ${state.license.expiresAt.split("T")[0]}. Enterprise features are off.`;
  }

  return state.status === "invalid"
    ? "The Nakama license key is not valid. Enterprise features are off."
    : null;
}
