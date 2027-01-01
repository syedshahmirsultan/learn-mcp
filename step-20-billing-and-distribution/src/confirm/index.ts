import { acceptedContent, inputRequired, inputResponse, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { userState } from "../state";
import { supportsForms, supportsUrls } from "../tasks";
import { errorText } from "../redact";
import type { TenantContext } from "../tenant";
import { toolError } from "../tools/errors";
import { CONFIRM_SECONDS, sealFor, type Sealed } from "./seal";

/**
 * ASK BEFORE HARM. A tool that destroys something, or does something no tool
 * can undo, calls confirmFirst right before it acts:
 *
 *   const stop = await confirmFirst(ctx, call, { tool, args, message, word });
 *   if (stop) return stop; // not confirmed (yet)
 *   ...act...
 *
 * With a client that can show forms (elicitation):
 *   1. The tool answers input_required: a form with `message`, where the user
 *      types `word`, and a sealed requestState.
 *   2. The client sends the SAME call again with the user's answer and the
 *      state. We check the state, the word, and that nothing has changed.
 * The model never sees the form or the state, so it can't answer for the user.
 *
 * With any other client, two calls:
 *   1. The tool does nothing and returns the summary and a sealed token.
 *   2. The model calls again with the token, after asking the user.
 * This is weaker: it proves that the summary was made for exactly this call,
 * not that a person agreed. The model could make the second call on its own.
 *
 * The server keeps nothing between the two calls except, for five minutes, the
 * IDs of used confirmations. And the whole tool runs again on the second call,
 * so the token, scope, role and data are all checked again.
 */

/** The form's key in inputRequests. */
export const CONFIRM_KEY = "confirm";

/** The extra input that every tool with a confirmation takes, for the two-call fallback. */
export const confirmationInput = {
  confirmation_token: z
    .string()
    .max(1000, { error: "confirmation_token is too long. Send it exactly as the tool returned it." })
    .regex(/^[A-Za-z0-9._-]*$/, { error: "confirmation_token isn't one this server gave out. Send it exactly as the tool returned it." })
    .optional()
    .describe(
      "Leave this out. Only if this tool answered that it needs a confirmation and gave you a token: show the user its summary, wait for their yes, then call again with the same arguments and that token.",
    ),
};

// The answer comes from outside: check it.
const Answer = z.object({ typed: z.string().max(300) });

interface Confirmation {
  tool: string;
  /** The tool's arguments. confirmation_token may be among them. */
  args: { confirmation_token?: string };
  /** Exactly what will happen, for the user to read. */
  message: string;
  /** What the user types to confirm: the thing's own name if it has one, otherwise the action. */
  word: string;
  /**
   * For a tool a widget calls: the two-call question is a normal answer, not an
   * error. ChatGPT hands a widget an error as a thrown exception, so the order
   * form never got the question. The tool's output schema must allow it: add
   * confirmationOutput.
   */
  questionIsAnswer?: boolean;
}

/** The two-call question's fields, for the output schema of a tool with questionIsAnswer. */
export const confirmationOutput = {
  confirmation_required: z.literal(true).optional().describe("Present when NOTHING was done yet, because the user must confirm first."),
  summary: z.string().optional().describe("With confirmation_required: what will happen. Show it to the user."),
  word: z.string().optional().describe("With confirmation_required: what the user replies to go ahead."),
  confirmation_token: z.string().optional().describe("With confirmation_required: send it with the same arguments, only after the user's yes."),
};

/** Null when the user has confirmed exactly this. Otherwise what the tool must return, having done nothing. */
export async function confirmFirst(ctx: TenantContext, call: ServerContext, { tool, args: input, message, word, questionIsAnswer }: Confirmation) {
  const { confirmation_token, ...args } = input;
  const via = supportsForms(call) ? "form" : "token";
  const { seal, open } = sealFor({ via, caller: ctx, tool, args });
  const shown = await sha256(message);

  /** Asks (again), with a new state each time. */
  const ask = async (note = "") => {
    const state = await seal({ id: crypto.randomUUID(), shown }, call);
    const text = note ? `${note}\n\n${message}` : message;
    if (via === "form") return form(text, word, state);
    const { isError, ...question } = twoCalls(tool, text, word, state);
    return questionIsAnswer ? question : { isError, ...question };
  };
  const refuse = (why: string) =>
    toolError(`${tool} did nothing: ${why} Call ${tool} again without a confirmation to start over, and only if the user still wants this.`);

  const answer = inputResponse(call.mcpReq.inputResponses, CONFIRM_KEY);
  // The SDK hands the state over unchecked, because it was given no check of its own.
  const state: unknown = via === "form" ? call.mcpReq.requestState() : confirmation_token;
  if (state === undefined) {
    // An answer without the state could be to any question, or to none.
    if (via === "form" && answer.kind !== "missing") return refuse("the answer came without the confirmation it belongs to.");
    return ask();
  }

  let sealed: Sealed;
  try {
    if (typeof state !== "string") throw new Error("malformed");
    sealed = await open(state, call);
  } catch (err) {
    const reason = err instanceof Error ? err.message : "unknown";
    console.warn("confirmation refused", { orgId: ctx.orgId, tool, reason, requestId: ctx.requestId });
    return refuse(
      reason === "expired"
        ? `the confirmation is more than ${CONFIRM_SECONDS / 60} minutes old.`
        : "the confirmation isn't valid for this user, company, tool and arguments.",
    );
  }

  // The state is real, but the prices, the draft or the document may have
  // changed since. The user agreed to what they saw, not to this.
  if (sealed.shown !== shown) return ask("This has changed since you were asked. Please check it again.");

  if (via === "form") {
    if (answer.kind !== "elicit") return ask();
    if (answer.action !== "accept") {
      // Used up as well, so that a no can't be turned into a yes later.
      await userState(ctx).useConfirmation(sealed.id, CONFIRM_SECONDS);
      return toolError(`The user did not confirm, so ${tool} did nothing. Don't call it again unless they ask you to.`);
    }
    const typed = acceptedContent(call.mcpReq.inputResponses, CONFIRM_KEY, Answer)?.typed;
    // What they typed is not repeated: it may be something private.
    if (typed === undefined || !sameWord(typed, word)) return ask(`That didn't match. Type ${word} to go ahead, or cancel.`);
  }

  // Last, so that only a confirmation about to be acted on is used up.
  if (!(await userState(ctx).useConfirmation(sealed.id, CONFIRM_SECONDS))) {
    return refuse("this confirmation was already used, and each one works once. Check first whether the change was already made.");
  }
  return null;
}

/** The link's key in inputRequests. */
export const OPEN_KEY = "open-page";

interface Outside {
  tool: string;
  args: object;
  /** What the page is for, shown by the app beside the address. */
  message: string;
  /** Makes the address. Only called for an app that can open it, and never on the second call. */
  makeUrl: () => Promise<string>;
}

/**
 * Sends the user to a page outside the chat, such as a payment page
 * (elicitation in URL mode), with the same sealed requestState as confirmFirst:
 *
 *   1. The tool answers input_required with the address. The app shows it and
 *      asks the user whether to open it.
 *   2. The app sends the same call again with their answer and the state.
 *
 * "opened" means only that the user agreed to open the page. What they did there
 * the app doesn't know, and neither do we: the tool must look it up itself. That
 * is also why this state may be used twice: it changes nothing.
 */
export async function openOutside(
  ctx: TenantContext,
  call: ServerContext,
  { tool, args, message, makeUrl }: Outside,
): Promise<{ status: "unsupported" } | { status: "opened" } | { status: "stop"; answer: ReturnType<typeof inputRequired> | ReturnType<typeof toolError> }> {
  if (!supportsUrls(call)) return { status: "unsupported" };
  const { seal, open } = sealFor({ via: "url", caller: ctx, tool, args });
  const stop = (why: string) => ({ status: "stop" as const, answer: toolError(why) });

  const answer = inputResponse(call.mcpReq.inputResponses, OPEN_KEY);
  const state: unknown = call.mcpReq.requestState();
  if (state === undefined && answer.kind === "missing") {
    const url = await makeUrl();
    const requestState = await seal({ id: crypto.randomUUID(), shown: await sha256(message) }, call);
    return { status: "stop", answer: inputRequired({ inputRequests: { [OPEN_KEY]: inputRequired.elicitUrl({ message, url }) }, requestState }) };
  }
  try {
    if (typeof state !== "string") throw new Error("malformed");
    await open(state, call);
  } catch (err) {
    console.warn("answer about a page refused", { orgId: ctx.orgId, tool, reason: errorText(err), requestId: ctx.requestId });
    return stop(`${tool} did nothing: this answer is too old, or isn't for this user, company, tool and arguments. Call ${tool} again for a new link, and only if the user still wants this.`);
  }
  if (answer.kind === "elicit" && answer.action === "accept") return { status: "opened" };
  return stop(`The user did not open the page, so nothing was changed. Don't call ${tool} again unless they ask you to.`);
}

function form(message: string, word: string, requestState: string) {
  return inputRequired({
    inputRequests: {
      [CONFIRM_KEY]: inputRequired.elicit({
        message,
        requestedSchema: {
          type: "object",
          properties: { typed: { type: "string", title: `Type ${word} to confirm`, maxLength: 300 } },
          required: ["typed"],
        },
      }),
    },
    requestState,
  });
}

/**
 * isError, because the tool did NOT do what it was asked, and because a normal
 * result would have to look like the finished action (its output schema).
 * Except with questionIsAnswer, for a tool that a widget calls.
 */
function twoCalls(tool: string, summary: string, word: string, confirmation_token: string) {
  return {
    ...toolError(
      `NOT DONE YET: ${tool} needs the user's confirmation, and nothing has changed.\n\n${summary}\n\n` +
        `Show the user this and ask them to reply "${word}" to go ahead. Never confirm for them. ` +
        `Only after they do, call ${tool} again with exactly the same arguments plus this confirmation_token, which works once, for ${CONFIRM_SECONDS / 60} minutes:\n${confirmation_token}`,
    ),
    // The same for programs, such as the order form widget.
    structuredContent: { confirmation_required: true, summary, word, confirmation_token },
  };
}

const sameWord = (typed: string, word: string) => typed.trim().toLowerCase() === word.trim().toLowerCase();

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
