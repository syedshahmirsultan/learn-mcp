# Step 09 notes

**Live MCP server**: https://learn-mcp-step-09.shahmirsultan-learn-mcp.workers.dev/mcp

## What I built

Three React widgets served as MCP Apps `ui://` resources, using only the standard `@modelcontextprotocol/ext-apps` APIs:

| Widget | Tool | What the user sees |
| --- | --- | --- |
| OrdersTable (`ui://stockroom/orders-table.html`) | `list_orders` | A table of orders with a **Load more** button that calls `list_orders` again through the host |
| SalesChart (`ui://stockroom/sales-chart.html`) | `get_sales_summary` | A bar chart: columns by month, ranked bars by product or customer |
| OrderForm (`ui://stockroom/order-form.html`) | `open_order_form` (read-only) | A form that calls `create_order` through the host when the user presses **Create order** |

Widgets are built with Vite into single self-contained HTML files (`npm run build:widgets`), which `npm run deploy` runs before `cf deploy`.

## Screenshots

- Claude: `claude.png`, `claude1.png`, `claude2.png`
- ChatGPT: `chatgpt.png`, `chatgpt1.png`, `chatgpt2.png`

## Differences between clients

- When a prompt gave the customer, product and quantity in one line ("New order for ayesha@khanstationers.pk, 5 Green Tea (100 bags)"), both Claude and ChatGPT called `create_order` directly and saved the order instead of opening the form. Asking for the form ("Open the order form for …") opened the widget.
- ChatGPT formatted the `create_order` result as its own table; that is ChatGPT's formatting, not one of the widgets.

## Reflection
 I learned about MCP extension, like how to add, you can add your interactive pages inside AI apps and how they all will work and their limitations and their use case and like the difference and importance of textual answers with UIs and how to implement and integrate them. And the hard part, like honestly, I haven't found anything hard. It was easy and I grasped it easily. And in future, I am thinking of like building connectors. So, I will try to build more of them using these pages inside AI apps.
