import { expect, test } from "bun:test";
import { isSecretEnvKey } from "./secret-mask";

test("child processes never get the OIDC client secret", () => {
  expect(isSecretEnvKey("NAKAMA_OIDC_CLIENT_SECRET")).toBe(true);
  expect(isSecretEnvKey("NAKAMA_OIDC_CLIENT_ID")).toBe(false);
});
