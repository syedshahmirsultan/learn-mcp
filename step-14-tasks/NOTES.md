# Step 14 notes: Long-Running Work with Tasks

Live server: https://learn-mcp-step-14.syedshahmirsultan1.workers.dev/mcp

## What I built and how to run it

The step 13 sales report is now an MCP task (the Tasks extension, `io.modelcontextprotocol/tasks`). `generate_sales_report` starts the report's Workflow run. In an app that supports Tasks it returns a task right away, and the app follows it with `tasks/get` until the report is built. The task's ID is the report's ID and the Workflow instance's ID.

- **Progress** comes from the Workflow's steps: counting the orders, then pages read, then saving.
- **Cancelling** (`tasks/cancel`) marks the report cancelled and terminates its Workflow run.
- **A report over more than one year** first asks the user to confirm its size with a form (`input_required`). The Workflow waits for the answer with `step.waitForEvent`. When the answer comes through `tasks/update`, the run checks that it came from the person who started the report, in the same company, and that they are still a member.
- **The TaskStatus widget** shows the stages while the report is built, then the finished report.
- **Apps without Tasks** get a report ID, and use `start_sales_report` and `get_report_status`, as in step 13.

Run it from this folder:

- `npm install`, then `npm run dev` for the local server
- `npm run typecheck` and `npm test` for the checks
- `npm run deploy` to deploy
- `npx cf workflows instances get <report_id> --workflow-name learn-mcp-step-14-sales-report` to see one run

## My decisions

_To be written by me._

## Client support for Tasks

The [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) lists Tasks for Claude on the web, Claude Code and the MCP Inspector, but not for Claude Desktop or ChatGPT.

**What I saw on 2026-12-21:**

- **Claude on the web** (`claude.png`, `claude1.png`, `claude2.png`): "Generate my 2025 sales report" started the report with `generate_sales_report`. Claude got a report ID, not a task, so it followed the report itself with `get_report_status` (about 40 seconds). The TaskStatus widget then showed the finished report: revenue 1,127,970.00, 119 orders and 893 units, every month, and "Waiting for approval". When I asked for one report covering 2024 and 2025, Claude didn't tell my server that it supports Tasks and the confirmation form. So the server started nothing, and Claude offered one report per year instead. Support may not have reached custom connectors yet.
- **ChatGPT** (`chatgpt.png`, `chatgpt1.png`): the same fallback. "How is my Stockroom 2025 report doing?" opened the widget and said the report was built and awaiting approval. After "Approve the report, then tell me its status", the widget showed the report as Published, with the same numbers.
- **Claude Desktop:** _not tested yet._
- **Claude Code:** _not tested yet._ It is the one app the matrix lists where my server could still return a real task.

The server only returns a task, or asks the confirmation question, when the app says on that request that it supports them. An app that doesn't still gets the report through `get_report_status`, and the TaskStatus widget shows it.

**Something to fix:** in `chatgpt.png`, the widget still shows "Add them up and save the report" as the current stage, while ChatGPT's text says the report is already built. The widget had the report's status but not the report itself yet, and it waits 5 seconds before fetching it. Until then, it shows the stages for a report that is already built.

## Reflection
 
I learned about task extension of MCP and what's the use of it inside Claude and stuff.I I learned the life cycle of Tasks. The hard part: honestly, nothing was hard. It was easy to grasp because, in previous steps, I got this concept, and in the future, I will try to use task when I make my future connectors. 