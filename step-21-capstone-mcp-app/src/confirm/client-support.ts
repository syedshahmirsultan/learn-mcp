import type { ServerContext } from "@modelcontextprotocol/server";

/**
 * Can the client show the user a form? A question may only be put to a client
 * that says so, and it says so on EVERY request. An empty elicitation object
 * means forms, as the spec defines.
 */
export function supportsForms(call: ServerContext): boolean {
  const elicitation = elicitationOf(call);
  return elicitation !== undefined && (elicitation.form !== undefined || Object.keys(elicitation).length === 0);
}

/** Can the client ask the user to open a web page? Unlike forms, it must name this one. */
export function supportsUrls(call: ServerContext): boolean {
  return elicitationOf(call)?.url !== undefined;
}

function elicitationOf(call: ServerContext): Record<string, unknown> | undefined {
  // The SDK's type for the envelope is empty, so say what we read from it.
  const envelope = call.mcpReq.envelope as { "io.modelcontextprotocol/clientCapabilities"?: { elicitation?: Record<string, unknown> } } | undefined;
  return envelope?.["io.modelcontextprotocol/clientCapabilities"]?.elicitation;
}
