# Step 01 notes

**Live MCP URL:** https://learn-mcp-step-01.shahmirsultan-learn-mcp.workers.dev/mcp

A minimal remote MCP server on Cloudflare Workers, served over Streamable HTTP at `/mcp`, with no auth yet. It has two read-only tools: `greet` (required `name`) and `get_time` (optional IANA `timezone`, UTC by default).

## How it is built

- `src/index.ts` creates the handler **once**, at module level, with `createMcpHandler(createServer, { route: "/mcp" })` from `agents/mcp/server`.
- `src/server.ts` holds `createServer()`, the factory the handler calls on **every request**. It builds a new `McpServer` (MCP SDK v2, `@modelcontextprotocol/server`) and registers the tools, so no request shares a server or any state with another.
- `src/tools/` has one file per tool, each with a Zod 4 input and output schema.

## Run it locally

From this folder (Windows needs the Microsoft Visual C++ Redistributable x64 for the local runtime):

```
npm install
npm run dev
```

The server runs at `http://localhost:8787/mcp`. To inspect it, run `npx @modelcontextprotocol/inspector` in a second terminal, choose **Streamable HTTP**, enter that URL, click **Connect**, then **Tools → List Tools**.

## Test it

```
npm run typecheck   # wrangler types && tsc
npm test            # vitest in the Workers runtime
```

`test/stateless.test.ts` sends 20 concurrent `greet` calls, for both current (2026-07-28) and older (2025-06-18) clients, and checks that each response carries its own id and name. It fails for older clients if the `McpServer` is created once at module level instead of inside the factory.

## Deploy it

```
npx wrangler login   # once per computer, in the browser
npm run deploy
```

Clients use the deployed URL with `/mcp` on the end (see the top of this file). The URL is public and has no auth until step 4.

## Reflection

- What I learned: I have learned Cloudflare's configuration and the use of Cloudflare, and also learned how to build plugins on ChatGPT and Claude. 
- What was hard, and how I got past it: honestly, nothing seems hard to me at this stage. Everything was quite okay. One thing you can say created some little time for me was Cloudflare's integratio 
- What I will learn next on my own: I will learn to build some other sort of complex custom plugins that I can monetize in the future.
