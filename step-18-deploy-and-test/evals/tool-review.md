# Review of the whole tool set

Written on 28 December 2026 by reading all 29 tools' names, descriptions and schemas side by side, while writing the 30 prompts. **It is a reading, not a measurement:** no model has been tested yet. The manual pass ([manual-pass.md](manual-pass.md)) tests each overlap with the prompts named here.

## Proposed changes

Each one is decided by the owner of this server, not by the agent.

| # | Overlap | Proposal | Prompts that test it | Decision |
| --- | --- | --- | --- | --- |
| A | `start_sales_report` and `generate_sales_report` both build the yearly report. They are for different apps: the second returns an MCP task, and the first is the fallback for apps without Tasks. But every app saw both, and the model can't know which kind of app it is in. | First proposal: remove `start_sales_report`. **Instead: keep both, and show each app only the one that fits it.** | 17 | Keep both and fix it. Done on 28 December 2026 (`src/tools/one-report-tool.ts`). |
| B | `answer_business_question` has three questions that `get_sales_summary` also answers, with the same SQL: `monthly_revenue`, `top_products` and `best_customers`. "Who are our top customers?" fits both, and only one draws the chart. | **Remove** those three questions, so each question has one home. The other seven stay. | 1, 2, 3 | Yes. Done on 28 December 2026. |
| C | `whoami` and `list_my_companies` both say who you are and which company this is. `whoami` answers with IDs only, so "which account am I in?" gets no name. | **Merge** into `whoami`: the user's name, the company's name, the role, and the other companies with how to reach them. | 28, 29 | No: keep both tools. |
| D | `describe_schema` and `compare_designs` explain the database. No sales manager or rep asks for that, and `describe_schema` is one more tool that seems to fit "what data do you have?". | **Remove** both from the tool list. The same facts stay in the schema resource, and step 5's server keeps the tools. | none of the 30 needs them | Not done: both tools stay. |

The server still has 29 tools, and each app is shown 28 of them.

## Overlaps to keep, with clearer words

| # | Overlap | Proposal | Prompts that test it | Decision |
| --- | --- | --- | --- | --- |
| E | "What's new?" fits `list_recent_events`, but also `list_orders` (the newest orders), `get_report_status` and `get_import_status` (their latest run). | **Keep** all four. Start `list_recent_events` with the words people use: "WHAT'S NEW". Its description also opens with a condition about MCP events that the model can't check: move it to the end. | 4, 6, 7, 18, 21 | Open: not changed. |
| F | Four ways to enter an order: `open_order_form`, `create_order`, `add_to_draft`, `submit_draft`. | **Keep.** Each description already says when to use the others. Change words only if a prompt fails. | 11 to 16 | |
| G | `find_products`, `list_orders` with a product filter, and `search_sales_policy` all search by words. | **Keep.** Products, orders and rules are different things. | 5, 9, 10 | |
