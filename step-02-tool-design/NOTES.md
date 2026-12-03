# Step 02 notes

**Live MCP URL:** https://learn-mcp-step-02.shahmirsultan-learn-mcp.workers.dev/mcp

The step 1 server, refactored into a small notes toolset for Stockroom, stored in Workers KV. It has four tools: `list_notes` and `get_note` (read-only), `create_note`, and `delete_note` (marked destructive). There's still no auth, so every caller shares the same notes until step 4.

## How it is built

- `src/index.ts` and the per-request `createServer()` factory in `src/server.ts` are unchanged from step 1, so no request shares a server or any state with another.
- The notes live in the Workers KV namespace `learn-mcp-step-02-notes`, bound as `NOTES` in `wrangler.jsonc`, never in the Worker's memory. Cloudflare runs many short-lived copies of the Worker, so a note held in memory would be missing from the other copies and would vanish when its copy is recycled.
- `src/notes-store.ts` does every KV read and write. Each note is stored under the key `note:<uuid>`, with its title and creation time in the key's metadata, so `list_notes` needs only one `list()` call.
- `src/tools/` has one file per tool, with shared fields in `schemas.ts`:
  - Inputs are tight: IDs must be UUIDs, titles are 1 to 120 characters, bodies are 1 to 5,000, and `list_notes` takes `order` (`newest` or `oldest`) and `limit` (1 to 50).
  - Each description says when to use the tool and points to `list_notes` when the ID isn't known.
  - Every tool returns `structuredContent` that matches its `outputSchema`, plus a short text summary.
  - Every tool sets `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint`.
- `src/tools/errors.ts`: no tool throws. A bad input, a missing note or a KV failure all come back as `isError: true`, with a message that tells the model what to do next.
- `src/tools/bad/note-bad.ts` is a deliberately bad version of `create_note`. It isn't registered. `tool-design-comparison.md` explains why the good version gets called correctly more often.

## Run it locally

From this folder:

```
npm install
npm run dev
```

The server runs at `http://localhost:8787/mcp`, using a local simulated copy of the `NOTES` namespace, so your real notes aren't touched. To inspect it, run `npx @modelcontextprotocol/inspector` in a second terminal, choose **Streamable HTTP**, enter that URL, click **Connect**, then **Tools → List Tools**.

## Test it

```
npm run typecheck   # wrangler types && tsc
npm test            # vitest in the Workers runtime
```

`test/stateless.test.ts` runs every check for both current (2026-07-28) and older (2025-06-18) clients:
- It sends 20 concurrent `create_note` calls and checks that each response carries its own note. It then reads the notes back from KV with `get_note` and `list_notes`.
- It deletes a note and checks that the note then comes back as not found.
- It sends five bad calls and checks that each returns a recoverable error, not a crash.

## Deploy it

The KV namespace was created once with `npx wrangler kv namespace create learn-mcp-step-02-notes`, and its id is in `wrangler.jsonc`. Then:

```
npm run deploy
```

Clients use the deployed URL with `/mcp` on the end (see the top of this file).

## Tool selection checks

Prompts I tried in Claude and ChatGPT, without naming any tool:

| Prompt | Expected tool(s) | Claude | ChatGPT |
|---|---|---|---|
| "Jot this down: call Ali at Karachi Traders on Friday about the 200-carton order." | create_note | | |
| "What notes have I saved so far?" | list_notes | | |
| "Show me the full Karachi Traders note." | list_notes → get_note | | |
| "I've spoken to Ali, so get rid of that Karachi Traders reminder." | list_notes → delete_note (with a confirmation) | | |
| "Remember that our wholesale discount on orders over 500 units is 8%." | create_note | | |

## Reflection

- What I learned: I learned about how models use tools, how important the name, description, and schemas are, and how chatGPT and Claude use connectors
- What was hard, and how I got past it: Understanding like how these tools are going to like work and so connectors and we have to like deploy again on Cloudflare. So this combined stuff was not much hard but like little add, little complexity. But I ask a lot of questions and then got the idea
- What I will learn next on my own: I will learn to deploy MCP servers on other platforms on my own. 
