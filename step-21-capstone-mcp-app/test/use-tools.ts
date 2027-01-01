import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { callConfirmed, callTool } from "./rpc";

// Shared by the tests of the stock, order and product tools.

/** A new person, as staff of this manager's company. */
export async function joinAsStaff(name: string, manager: TestUser): Promise<TestUser> {
  const { userId } = await signUpTestUser(name);
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'staff', ?4)")
    .bind(crypto.randomUUID(), manager.orgId, userId, new Date().toISOString())
    .run();
  return { userId, orgId: manager.orgId, token: await accessTokenFor(userId, manager.orgId) };
}

const worked = (tool: string, { result }: any) => {
  expect(result?.isError, `${tool}: ${JSON.stringify(result)}`).toBeFalsy();
  return result.structuredContent;
};
/** Calls a tool that must work, and returns its structured answer. */
export const use = async (who: TestUser, tool: string, args: object = {}) => worked(tool, await callTool(tool, args, who.token));
/** The same, saying yes to the tool's question. */
export const useConfirmed = async (who: TestUser, tool: string, args: object) => worked(tool, await callConfirmed(tool, args, who.token));
/** Calls a tool that must refuse, even after a yes, and returns what it says. */
export async function refusal(who: TestUser, tool: string, args: object): Promise<string> {
  const { result } = await callConfirmed(tool, args, who.token);
  expect(result.isError, `${tool}: ${JSON.stringify(result)}`).toBe(true);
  return result.content[0].text;
}
