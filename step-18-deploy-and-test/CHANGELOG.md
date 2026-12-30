# Changelog

What changed for the people who use the server, newest first. One entry for each release to production. The version is the one in `package.json`.

**Which number goes up:** the first, when a connected app or a person must do something (a tool or an input is removed or renamed, or everybody must sign in again). The second, for a new tool, widget or setting. The third, for a fix.

## 1.0.0 (30 December 2026)

The first release for customers. Live since 10:50 UTC as version `0290e1ec-61eb-4bbf-822c-62fb67fe2d75`, built from commit `55af037`, which has the same code as the release commit `badc53f`.

**For users**

- The 29 tools and 4 widgets of step 17, unchanged: sales, orders, imports, reports, policies and company administration.
- A new address, `learn-mcp-step-18`, so everybody signs in and connects once.

**Behind the scenes**

- Separate development, staging and production, each with its own databases, queues and secrets.
- Every push is tested. A release goes to staging first, and to production only after approval.

**Database migrations:** none new since step 17 (21 in all).

**Fixed since step 17**

- A new connection may only read, and the order form couldn't ask for more, so **Create order** was refused. The app now asks for the permission when the form opens.
- The product list in the order form opens in Claude Desktop too. It is now a normal drop-down with the prices.
- The order form can save in ChatGPT. It showed a line of code there instead of the question that comes before saving.
- After a release, apps load the new version of a form or chart. Claude Desktop could go on showing its saved copy of the old one until it was quit.
- The orders table no longer cuts off its Total column. In a narrow window it leaves out other columns instead.
- One order is now "1 matching order".

**Known problems:** in ChatGPT, a change sometimes has to be confirmed a second time. The app can copy the confirmation code wrongly, and the server then refuses it and asks again. Nothing is changed before a valid confirmation. Also in ChatGPT, "Prepare the full sales report" may give a report that the app writes itself, which isn't saved and can't be approved. It happened twice on staging, and not in the first try on production.
