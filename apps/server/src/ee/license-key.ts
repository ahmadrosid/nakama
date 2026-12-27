// SPDX-License-Identifier: Elastic-2.0
import { createPublicKey, verify } from "node:crypto";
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

/** Checked on each use, so a key that ends stops working without a restart. */
export function hasEnterpriseLicense(): boolean {
  return readLicense().status === "valid";
}

/** What to tell the operator at startup, or null when there is nothing wrong. */
export function licenseWarning(state = readLicense()): string | null {
  if (state.status === "expired") {
    return `NAKAMA_LICENSE_KEY ended on ${state.license.expiresAt.split("T")[0]}. Enterprise features are off.`;
  }

  return state.status === "invalid"
    ? "NAKAMA_LICENSE_KEY is not valid. Enterprise features are off."
    : null;
}
