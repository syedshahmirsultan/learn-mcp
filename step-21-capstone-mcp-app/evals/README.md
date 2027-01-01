# Running the 25 prompts

[prompts.json](prompts.json) has 25 prompts: 1 to 15 from a stockroom worker, 16 to 25 from a manager. Each one names the tool and the screen that should follow, and what makes the answer right. You run them on **staging** in claude.ai, Claude Desktop and ChatGPT, and the results go into [NOTES.md](../NOTES.md). Allow about an hour for each app.

## 1. Once, before the first run

1. **Sign up three test managers** on staging, one for each app, with the names `Eval Claude`, `Eval Desktop` and `Eval ChatGPT`. Each new account gets a company of its own (`Eval Claude's company`), and nobody can make a second one. Three, because the prompts change the stock, and because the Free plan allows 100 calls a month for each company. You sign up on the page that opens when you connect the app.
2. **Sign up one test worker,** `Eval Worker`. Every account needs its own email address, and a password that you use nowhere else. You type the passwords yourself. Nobody else needs them, Claude included.
3. **Invite the worker** to all three companies as staff: as each manager, ask the app to invite the worker's address, and open the link it gives you as the worker. The server sends no email, so the address has to be confirmed first: `npm run auth:verify-email:staging -- <the worker's address>`.
4. **Load the sample** into each company, **on the day you run it**, because the sample's dates count from that day. Ask `whoami` in the app for the company's ID, then:

   ```
   npm run db:seed:staging -- --org <company id> --sample grocery
   ```

Keep the oracle's two companies (`verification/oracle.md`) apart from these three, or its answers are wrong afterwards.

## 2. The run

1. Connect the app to `https://learn-mcp-step-21-staging.syedshahmirsultan2.workers.dev/mcp`, as the test **worker**, and choose this app's company. Switch off every other Stockroom connector: they have tools with the same names.
2. In your own terminal: `npm run eval:apps -- claude` (or `desktop`, or `chatgpt`). It shows a prompt and copies it.
3. Paste it into a **new chat**. Don't name a tool and don't help the model. When the app asks for another permission, allow it. Only `right` in the script's text says what to answer when the app asks you to confirm.
4. Go back to the terminal. It reads the tools from the server's log, and asks which screen appeared and whether the answer was right.
5. After prompt 15, stop with Ctrl+C. Connect again as this app's test **manager** and start the script again: it goes on with 16.

**Run them in order.** Some prompts change the stock, and later answers count on that. If you repeat a single prompt, its figures may differ: judge by what changed.

Claude Desktop uses the same connector as claude.ai. Before its run, disconnect, and connect again to `Eval Desktop's company`.

## 3. Afterwards

- Don't change a prompt to make it pass. Fix the tool's description, deploy to staging, and run that prompt again in a new chat: `npm run eval:apps -- claude 7`.
- A fail that only says "showed ..." means that an extra screen appeared. Decide whether it bothered you, and write that in the note.

## The same prompts without an app

`npm run evals` sends them to the model through the Claude API and checks only the tools. It needs paid API credits (see the top of `scripts/evals.ts`). Without them, CI says that the evals did not run, and your results in NOTES.md are what you approve a release with.
