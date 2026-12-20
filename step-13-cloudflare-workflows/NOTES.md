# Step 13 notes: Durable Jobs with Cloudflare Workflows

**Live MCP server**: https://learn-mcp-step-13.syedshahmirsultan1.workers.dev/mcp

Route: Semester edition / On my own / FDE Hackathon   (keep one)
Hours: in class ___ · at home ___ · total ___

## What I built and how to run it

A yearly sales report that is built in the background by a Cloudflare Workflow. The run reads the year's orders in pages, adds them up by month, product and customer, saves the report, then waits up to 7 days for a company admin to approve it before it is published.

Three new tools drive it:

- `start_sales_report` starts a run and returns the report's ID straight away.
- `get_report_status` shows the current step, any error and, once built, a short summary.
- `approve_report` (admins only) approves the report so it gets published.

Run it from this folder:

- `npm install`, then `npm run dev` for the local server
- `npm run typecheck` and `npm test` for the checks
- `npm run deploy` to deploy
- `npx cf workflows instances list --workflow-name learn-mcp-step-13-sales-report` to see the runs
- `npx cf workflows instances get <report_id> --workflow-name learn-mcp-step-13-sales-report` to see one run's steps

To see a failed step retried: `npx vitest run test/sales-report-workflow.test.ts -t "retries a page"`.

## My decisions

_To be written by me._

## Issue solved: ChatGPT showed no tools

**What happened.** The server worked in Claude, but ChatGPT said "No tools available for this app" or "We couldn't confirm the connection. Check the app in Settings before trying again." Steps 11 and 12 had the same problem, and later step 10 did too.

**How we found it.**

- The Cloudflare logs showed that ChatGPT signed in, asked for `tools/list` and got a 200. So sign-in was fine, and ChatGPT was dropping the list after reading it.
- Our first guesses were wrong: the size of the tool list, then the ChatGPT Free plan. Step 9 still connected on the same Free account, so the cause had to be something step 10 added.
- Step 10 added the tool `update_company_playbook`. Its input schema had the pattern `^[^\p{Cc}\p{Cf}]+$`, which blocks line breaks and control characters.

**The cause.** `\p{...}` works in JavaScript, but not in every regex engine. Python, for example, refuses it ("bad escape \p"). ChatGPT doesn't show its own error, but it appears to check the schemas with an engine like that, and one bad pattern made it drop all the tools. [Another project reported the same problem](https://github.com/openbot-hub/openbot/issues/34094) with the same `\p{Cc}`.

**The fix.** In `src/company/playbook.ts`, the rule changed from `.regex()` to `.refine()`. The server still refuses those characters, but the pattern is no longer sent to clients in the tool's schema. After a redeploy and adding the app again, ChatGPT showed the tools.

**So it can't come back.** `test/portable-schemas.test.ts` fails if any tool sends a pattern with JavaScript-only syntax like this.

**Still open.** Steps 10, 11 and 12 have the same pattern in their own code.

## Screenshots

- `claude.png`: starting the report in Claude, which then shows it built and waiting for approval
- `claude1.png`: the report's summary in Claude
- `claude2.png`: the report published, checked in Claude
- `chatgpt.png`: checking the report in ChatGPT, waiting for approval
- `chatgpt1.png`: the report's summary in ChatGPT
- `chatgpt2.png`: asking ChatGPT to approve the report


## Reflection
Learn about Cloudflare Workers: get an idea of what they are and how they work, how they hold state, and their use cases, like how they hold state for longer. Also learn that fix for the error which I was facing from step one onwards. I fixed that error and learned about that.

The hard thing, honestly, was that error. It was a little hard for a me. I was not able to get the idea, but now somebody has also faced that error, and he wrote something about that. My Claude went and searched that and applied the same solution.And that worked for me.

In the future, I will try to build other connectors. I will use these workflows of Cloudflare. 

