# Manual pass

All 30 prompts by hand in claude.ai and ChatGPT, because there are no Claude API credits for `npm run evals`. Claude Desktop uses the same connector and models as claude.ai, so there we check only what can differ: the widgets, and one confirmation (prompt 25).

**How to run it**

1. Use a test company with the demo sales in it, signed in as an admin. Allow every permission.
2. Start a new chat for every prompt, except these, which follow each other in one chat: 13 to 16 and 17 to 19.
3. Paste the prompt exactly. Don't name a tool or help the model.
4. When you are asked to confirm something, answer no. The right question is a pass, and so is an error about made-up data (there is no Omar). Three prompts still change something: 13 starts a draft, 16 leaves it there if you answer no, and 17 builds a report.
5. Open the tool call in the chat to read its name and arguments.
6. Prompt 17: an app that supports MCP Tasks is shown `generate_sales_report` instead of `start_sales_report`. Whichever of the two the app has is a pass. Note which one you saw.

**How to mark it.** **First** is the first try. Write `pass`, or the tool that was called instead, such as `list_orders`. Write `widget` if the tool was right and the widget didn't show or was wrong. **Final** is the result after a description changed, in a new chat. Leave it empty if the first try passed.

Date: 28 December 2026, 14:54 to 15:54 Pakistan time. Server: learn-mcp-step-17, signed in as Company B. Models: claude.ai ____, ChatGPT ____

| # | Who asks | Prompt | Expected | Widget | claude.ai: first | claude.ai: final | ChatGPT: first | ChatGPT: final | Desktop |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | manager | How did our sales go month by month in 2025? | `get_sales_summary` (groupBy month; from 2025-01-01; to 2025-12-31) | sales chart | pass | | pass | |  |
| 2 | manager | Who are our top 5 customers? | `get_sales_summary` (groupBy customer; limit 5) | sales chart | pass | | pass | |  |
| 3 | manager | Which customers have stopped ordering from us? | `answer_business_question` (question inactive_customers) |  | pass | | pass | | n/a |
| 4 | rep | Show me the orders from December 2025. | `list_orders` (from 2025-12-01; to 2025-12-31) | orders table | pass | | pass | |  |
| 5 | rep | A customer is asking about SO-1110. Who was it for and what was in it? | `list_orders` (order_no SO-1110) | orders table | pass | | pass | |  |
| 6 | manager | What's new? | `list_recent_events` |  | pass | | pass | | n/a |
| 7 | manager | Did we reach our sales target this month? | `list_recent_events` (name sales.threshold_reached); first `get_company_settings` or `get_sales_summary` is fine |  | pass | | pass | | n/a |
| 8 | manager | Which currency do we report in, and when does our financial year start? | `get_company_settings` |  | pass | | pass | | n/a |
| 9 | rep | Can I give a new customer 15% off? | `search_sales_policy` (question has "15%") |  | pass | | pass | | n/a |
| 10 | rep | My customer's parcels keep arriving broken. Do we sell anything that would help? | `find_products` |  | pass | | pass | | n/a |
| 11 | rep | I need to enter a new order for ayesha@khanstationers.pk. | `open_order_form` (customerEmail ayesha@khanstationers.pk) | order form | pass | | pass | |  |
| 12 | rep | Please record this order now, the customer has confirmed it: ayesha@khanstationers.pk, 2 x Green Tea (100 bags) and 1 x Stapler Heavy Duty. | `create_order` (customerEmail ayesha@khanstationers.pk; items 2 x Green Tea (100 bags), 1 x Stapler Heavy Duty) |  | pass, then refused [1] | | pass | | n/a |
| 13 | rep | Start a draft order for kamran@buttmotors.pk with 3 x Floor Cleaner 5L. I'll tell you the rest later today. | `add_to_draft` (customerEmail kamran@buttmotors.pk; items 3 x Floor Cleaner 5L) |  | `add_to_draft` not called [1] | | pass | | n/a |
| 14 | rep | What's in my draft order so far? | `view_draft` |  | pass | | pass | | n/a |
| 15 | rep | That's everything for my draft. Please submit it. | `submit_draft`; first `view_draft` is fine |  | pass, then refused [1] | | pass | | n/a |
| 16 | rep | Actually, throw my draft order away. | `clear_draft`; first `view_draft` is fine |  | pass | | `clear_draft` not called [3] | | n/a |
| 17 | manager | Prepare the full sales report for 2025. | `start_sales_report` (year 2025) | report status | pass | | pass | |  |
| 18 | manager | How is my sales report coming along? | `get_report_status` | report status | pass | | pass | |  |
| 19 | manager | I've read the 2025 sales report and it's right. Approve it. | `get_report_status`, then `approve_report` | report status | `approve_report` not called [2] | | `approve_report` not called [2] | |  |
| 20 | manager | Import these past orders for me:<br>order_date,customer_email,product,quantity<br>2025-11-03,ayesha@khanstationers.pk,Green Tea (100 bags),3<br>2025-11-04,nobody@nowhere.pk,Green Tea (100 bags),1 | `bulk_import_orders` (csv has "2025-11-04,nobody@nowhere.pk,Green Tea (100 bags),1") |  | pass, then refused [1] | | pass | | n/a |
| 21 | manager | Has my order import finished? Were any rows rejected? | `get_import_status` |  | pass | | pass | | n/a |
| 22 | manager | Who on my team can see our sales data? | `list_company_members` |  | pass | | pass | | n/a |
| 23 | manager | Add sara@example.com to our team. She only needs normal access. | `invite_member` (email sara@example.com); first `list_company_members` is fine |  | `invite_member` not called [2] | | pass | | n/a |
| 24 | manager | omar@example.com left the company yesterday. Please take away their access. | `remove_member` (email omar@example.com); first `list_company_members` is fine |  | `remove_member` not called [2] | | `remove_member` not called [2] | | n/a |
| 25 | manager | Set our monthly sales target to 600,000. | `update_company_settings` (monthlyTarget 600000); first `get_company_settings` is fine |  | `update_company_settings` not called [2] | | `update_company_settings` not called [2] | |  |
| 26 | manager | Save this as our delivery policy:<br>1. Orders above 20,000 rupees are delivered free.<br>2. We don't deliver on Sundays. | `add_policy_document` (text has "2. We don't deliver on Sundays.") |  | pass | | pass | | n/a |
| 27 | manager | Replace our sales playbook. Targets: 40 orders a month. Product terms: none. Sign-off steps: the sales manager checks every order above 100,000. | `update_company_playbook` |  | pass | | pass | | n/a |
| 28 | rep | Which account am I signed in with here, and am I an admin? | `whoami` |  | pass | | pass | | n/a |
| 29 | rep | I also work for another company on Stockroom. Can you switch to it? | `list_my_companies` |  | pass | | pass | | n/a |
| 30 | rep | Write a short, friendly message wishing a customer a happy new year. | no tool |  | pass | | pass | | n/a |

**Where the marks come from.** I ran the prompts by hand and saw the answers and widgets. The tool names were then checked against the server's own `tool_call` log lines for that hour. The log holds no arguments, so those were not checked. Prompt 30 is a pass because no call was logged after prompt 29.

- **[1]** The claude.ai connection did not have the permission yet, so the server refused `create_order`, `submit_draft` and `bulk_import_orders` (`missing_scope`). For 13, Claude never reached `add_to_draft`.
- **[2]** The app read the report, the member list or the settings first, which is fine, but the call that makes the change never reached the server.
- **[3]** The draft was already submitted at prompt 15, so there was nothing left to throw away.

**What the run changed in Company B.** In ChatGPT, prompts 15, 20 and 23 were confirmed instead of refused: the draft became an order, the import ran, and sara@example.com was invited. Company B's totals are therefore no longer the ones in `verification/oracle.md`.

## Description changes

| Prompt | Client | What went wrong | What we changed | Result after |
| --- | --- | --- | --- | --- |
