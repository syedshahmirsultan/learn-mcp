import { ProtocolError, ProtocolErrorCode, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { audited } from "../audit";
import type { ReportWorkflow } from "../reports/runs";
import type { TenantContext } from "../tenant";
import { logFailure } from "../tools/errors";
import { answerReportTask, cancelReportTask, getReportTask } from "./report-task";

/**
 * The server side of the MCP Tasks extension: it lets a tool answer with a
 * task (a claim ticket) instead of a result, and answers the client's
 * questions about that task.
 *
 * The SDK has no ready-made server helper for Tasks, so the three methods are
 * registered here by hand, from the extension's specification:
 * https://github.com/modelcontextprotocol/ext-tasks/blob/main/specification/2026-07-28/tasks.md
 */
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

/** The error code for "you must declare this capability first". */
const MISSING_CLIENT_CAPABILITY = -32021;

/**
 * Did the client say, on THIS request, that it understands tasks? It must say
 * so every time, and the SDK doesn't check it for us. A task sent to a client
 * that doesn't know them would look like an empty answer.
 */
export function supportsTasks(call: ServerContext): boolean {
  return clientCapabilities(call)?.extensions?.[TASKS_EXTENSION] !== undefined;
}

/**
 * Can the client show the user a form? A question may only be put to a client
 * that says so. An empty elicitation object means forms, as the spec defines.
 */
export function supportsForms(call: ServerContext): boolean {
  const elicitation = clientCapabilities(call)?.elicitation;
  return elicitation !== undefined && (elicitation.form !== undefined || Object.keys(elicitation).length === 0);
}

/** Can the client ask the user to open a web page? Unlike forms, it must name this one. */
export function supportsUrls(call: ServerContext): boolean {
  return clientCapabilities(call)?.elicitation?.url !== undefined;
}

function clientCapabilities(call: ServerContext) {
  // The SDK's type for the envelope is empty, so say what we read from it.
  const envelope = call.mcpReq.envelope as { "io.modelcontextprotocol/clientCapabilities"?: { extensions?: Record<string, unknown>; elicitation?: Record<string, unknown> } } | undefined;
  return envelope?.["io.modelcontextprotocol/clientCapabilities"];
}

const TaskParams = z.object({ taskId: z.string().min(1).max(200) });

export function attachTasks(server: McpServer, ctx: TenantContext, workflow: ReportWorkflow): void {
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });

  server.server.setRequestHandler("tasks/get", { params: TaskParams }, (params, call) =>
    answer("tasks/get", call, () => getReportTask(ctx, workflow, params.taskId)),
  );

  // Terminates the report's run, unless the report is already built or stopped.
  server.server.setRequestHandler("tasks/cancel", { params: TaskParams }, (params, call) =>
    answer("tasks/cancel", call, async () => {
      await audited(ctx, "tasks/cancel", true, () => cancelReportTask(ctx, workflow, params.taskId));
      return {};
    }),
  );

  // The user's answer to a task's question. The SDK takes inputResponses out
  // of the params and hands them over, unchecked, on call.mcpReq.
  server.server.setRequestHandler("tasks/update", { params: TaskParams }, (params, call) =>
    answer("tasks/update", call, async () => {
      await audited(ctx, "tasks/update", true, () => answerReportTask(ctx, workflow, params.taskId, call.mcpReq.inputResponses));
      return {};
    }),
  );
}

/** What every tasks/ method does around its own work: check the capability, and keep database errors out of the answer. */
async function answer<T>(method: string, call: ServerContext, work: () => Promise<T>): Promise<T> {
  if (!supportsTasks(call)) {
    throw new ProtocolError(MISSING_CLIENT_CAPABILITY, "Missing required client capability", {
      requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } },
    });
  }
  try {
    return await work();
  } catch (err) {
    if (err instanceof ProtocolError) throw err;
    logFailure(method, err);
    throw new ProtocolError(ProtocolErrorCode.InternalError, `${method} could not be finished just now. It is safe to send it again in a few seconds.`);
  }
}
