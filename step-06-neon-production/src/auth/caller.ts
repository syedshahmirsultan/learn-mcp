import type { AuthInfo } from "@modelcontextprotocol/server";
import type { CompanyRole } from "./create-auth";

/**
 * Who is calling, as every tool, resource and prompt handler sees it.
 *
 * Built in src/index.ts for each /mcp request, AFTER the access token has been
 * verified, and never from anything the client sends in a tool call:
 * - userId: the token's `sub`
 * - orgId:  the token's `org_id`, the company chosen when the user connected
 * - role:   looked up in D1's member table on THIS request, so a removal or
 *           demotion counts on the very next call, not when the token expires
 */
export interface Caller {
  userId: string;
  orgId: string;
  role: CompanyRole;
}

/** The SDK passes our AuthInfo through untouched; the caller rides in `extra`. */
export function callerFromAuthInfo(authInfo: AuthInfo | undefined): Caller {
  const caller = authInfo?.extra?.caller as Caller | undefined;
  // index.ts never calls the MCP handler without a caller, so this only fires
  // if that wiring is broken. Fail closed rather than run as nobody.
  if (!caller) throw new Error("MCP request reached the server without a verified caller");
  return caller;
}
