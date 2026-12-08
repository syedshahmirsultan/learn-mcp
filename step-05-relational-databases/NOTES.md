# Step 05 notes

**Live MCP URL:** https://learn-mcp-step-05.shahmirsultan-learn-mcp.workers.dev/mcp

## From a spreadsheet to 3NF

Stockroom's demo company sent a year of sales (2025) as one flat spreadsheet. Migration `0001` loads it, untouched, into `staging.flat_sales`. Migrations `0002` to `0004` take it through first, second and third normal form, one form per migration, and `0005` adds the seed function. Run them with `npm run db:migrate` (dev branch) or `npm run db:migrate:step-05`.

### The flat table and its anomalies (0001)

`staging.flat_sales` has 243 rows, one per order line (119 orders, 16 customers, 21 products in 5 categories). Every row repeats the customer's name, email and city and the product's category and price. Every column is text, there is no key, and 4 rows pack several products into one cell (`'Stapler Heavy Duty, Packing Tape (6 rolls)'` with quantity `'1, 10'`).

`npm run db:anomalies` (or `db/demos/flat-sales-anomalies.sql`) shows the three anomalies and rolls back:

| Anomaly | What happens here |
|---|---|
| **Update** | A customer's city is stored on every one of their rows. Ayesha Khan moved to Islamabad and only her newest order was changed, so she has two cities. Updating only Bilal Ahmed's latest order gives him two as well. |
| **Insert** | A product nobody has bought yet (Barcode Scanner) can't be stored: `order_no` is required. The only way in is a fake sale, which then counts as a real customer and order. |
| **Delete** | Imran Shah's order SO-1107 is the only sale of the Thermal Label Printer. Deleting the cancelled order also deletes the printer's price and category, and Imran's email and city. |

All three have one cause: a fact is stored in many rows, or only inside another fact's row.

### First normal form (0002)

**Rule.** One value of one type in every cell, no repeating groups, and a key that tells rows apart.

**What breaks it.** `product_name`, `product_category`, `unit_price` and `quantity` hold lists in 4 rows, so "how many staplers did we sell?" can't be a plain `SUM`. `order_date`, `unit_price` and `quantity` are text, so `'2025-13-01'` or `'1,250'` would be accepted. There is no key.

**The migration.** `staging.sales_1nf`: one row per product per order (249 rows from 243, because the 4 list rows split into 10), typed columns (`date`, `numeric(10,2)`, `integer`) with `CHECK (quantity > 0)` and `CHECK (unit_price >= 0)`, and `PRIMARY KEY (org_id, order_no, product_name)`. `unnest()` over the four lists walks them side by side, so the second product gets the second price and the second quantity.

### Second normal form (0003)

**Rule.** In 1NF, and every non-key column depends on the *whole* key, not part of it.

**What breaks it.** The key is `(org_id, order_no, product_name)`. Knowing only the order already tells you `order_date`, `customer_name`, `customer_email` and `customer_city`, and knowing only the product tells you `product_category`. Those are partial dependencies. `quantity` needs both, and so does `unit_price`: Green Tea sold for 680 in March and 730 in August, so the price paid is a fact about the line, not the product.

**The migration.** Each partial dependency moves to a table keyed by just that part:
- `staging.orders_2nf (org_id, order_no)`: date and customer details
- `staging.products_2nf (org_id, product_name)`: category and a `list_price` (the latest price it sold for)
- `staging.order_lines_2nf (org_id, order_no, product_name)`: quantity and unit price, with foreign keys to the two tables above

### Third normal form (0004)

**Rule.** In 2NF, and no non-key column depends on another non-key column (no transitive dependencies).

**What breaks it.** In `orders_2nf`, `order_no → customer_email → customer_name, customer_city`. The name and city describe the customer, not the order. This is exactly Ayesha's two cities: her city is copied onto all 10 of her orders. `product_category` in `products_2nf` is not strictly a 3NF break, since it depends on the product, but we still give categories their own table so each name is stored once: renaming "Packaging" is one `UPDATE`, and a typo can't create a new category.

**The migration.** The final tables, in `public`:

| Table | Primary key | Foreign keys | Other constraints |
|---|---|---|---|
| `categories` | `(org_id, category_id)` | | `UNIQUE (org_id, name)`, name not blank |
| `customers` | `(org_id, customer_id)` | | `UNIQUE (org_id, email)`, email format `CHECK`, name and city not blank |
| `products` | `(org_id, product_id)` | `(org_id, category_id)` → categories | `UNIQUE (org_id, name)`, `list_price >= 0` |
| `orders` | `(org_id, order_id)` | `(org_id, customer_id)` → customers | `UNIQUE (org_id, order_no)`, `order_date >= 2000-01-01` |
| `order_items` | `(org_id, order_id, product_id)` | `(org_id, order_id)` → orders (cascade), `(org_id, product_id)` → products | `quantity > 0`, `unit_price >= 0` |

Every column is `NOT NULL`. Ids are `GENERATED ALWAYS AS IDENTITY`. Indexes cover the referencing side of each foreign key and `(org_id, order_date)`.

**Cleaning decision.** Ayesha's orders disagree about her city, and 3NF stores it once, so we kept the city on her most recent order (Islamabad).

### The copy we keep on purpose

`order_items.unit_price` looks like a copy of `products.list_price`, which 3NF would remove. It isn't the same fact: it's the price *this* customer paid on *this* order. Green Tea's list price is now 730, but its March lines keep 680. If lines read today's list price, last spring's invoices and revenue would silently change. So the price at the time of sale stays on the line, and `list_price` is only the catalog price for new orders.

### The company in every key

Each row is owned by a company: `org_id` is the Better Auth organization id from step 04 (`demo` for the demo company). It is the first column of every primary key and part of every foreign key, for example `FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)`. An order can therefore only point at a customer of the same company. Postgres itself refuses a row that names another company's customer, even if a query has a bug (a test checks this).

### Demo data and my own company

The migrations load the sample data under `org_id = 'demo'`. To see it with my own account, I copy it into my company (the `orgId` the `whoami` tool shows, from step 05's own sign-in):

```
npm run db:seed-my-company -- --org <my org id>           # dev branch
npm run db:seed-my-company:step-05 -- --org <my org id>   # step-05 branch
```

It calls `copy_demo_sales()` (migration 0005), which makes new ids for my company and rebuilds every link by name, email and order number inside my company. Running it again changes nothing.

### Checks

The totals agree: revenue is Rs 1,127,970.00 in both the flat table and `order_items`. The tests (`npm test`, on a database each run owns) cover the row counts, that revenue match, Ayesha's single city, Green Tea's two paid prices, each kind of constraint, the cross-company foreign key and the seed function.

## ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "contains"
    products   ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        integer category_id PK
        text name "UNIQUE per company"
    }
    customers {
        text org_id PK
        integer customer_id PK
        text name
        text email "UNIQUE per company"
        text city
    }
    products {
        text org_id PK, FK
        integer product_id PK
        integer category_id FK
        text name "UNIQUE per company"
        numeric list_price "catalog price now"
    }
    orders {
        text org_id PK, FK
        integer order_id PK
        text order_no "UNIQUE per company"
        integer customer_id FK
        date order_date
    }
    order_items {
        text org_id PK, FK
        integer order_id PK, FK
        integer product_id PK, FK
        integer quantity "CHECK > 0"
        numeric unit_price "price paid, kept on purpose"
    }
```

## Reflection

I learn SQL queries and different commands of SQL. I have learned about PostgreSQL, Neon, and how these three work together. I learn in depth about row-level security and how embeddings are stored in this PostgreSQL database. pgvector is something where embeddings are being stored, and stuff like that.

Hard part: I was already familiar with these things, so nothing was that hard. I will build for the project using PostgreSQL and Neon, and will use these concepts in the future as well. 
