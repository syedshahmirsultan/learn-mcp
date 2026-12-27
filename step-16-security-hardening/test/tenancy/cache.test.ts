import { beforeAll, expect, it } from "vitest";
import { signUpTestUser, type TestUser } from "../auth";
import { rpc } from "../rpc";

// SECURITY.md, R11: no answer may be kept in a cache that another company's
// client could read. Everything here depends on who is asking.

let ana: TestUser;
beforeAll(async () => void (ana = await signUpTestUser("Ana (cache)")), 60_000);

it.each([
  ["server/discover", {}, undefined],
  ["tools/list", {}, undefined],
  ["prompts/list", {}, undefined],
  ["resources/list", {}, undefined],
  ["resources/templates/list", {}, undefined],
  ["resources/read", { uri: "sales://schema" }, "sales://schema"],
  ["skills/list", {}, undefined],
])("%s is never for a shared cache", async (method, params, name) => {
  const { result, error } = await rpc(1, method, params, name, ana.token);
  expect(error, JSON.stringify(error)).toBeUndefined();
  expect(result.cacheScope).toBe("private");
}, 60_000);
