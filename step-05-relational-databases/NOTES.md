**Live MCP URL:** https://learn-mcp-step-05.ammaraamir609.workers.dev/mcp

Route: FDE Hackathon
Hours: in class 0 · at home 4 · total 4   (my own hours building, testing and writing up this step, estimated from my project's timeline)

# Step 05 notes

The server now answers questions about a company's sales. The sales live in Neon, a Postgres database. Sign-in still uses Cloudflare D1, as in Step 04.

## The tools

| Tool | What it does |
| --- | --- |
| `describe_schema` | Shows the tables, columns and keys |
| `answer_business_question` | Answers one of ten set questions, such as `top_products` |
| `compare_designs` | Compares the messy spreadsheet with the tidy tables |
| `list_company_members` | Lists the people in the company (from Step 04) |

The model can only choose a question. It never writes SQL. Every query is limited to the signed-in person's company, which comes from their token.

## Four words to know

- **Table:** a list of one kind of thing, such as customers.
- **Row:** one of those things, such as Zain Store.
- **Primary key:** the columns that identify one row, such as the company and the order number.
- **Foreign key:** columns that point to a row in another table. An order points to its customer.

## What was wrong with the spreadsheet

It is kept in `staging.flat_sales`, with one row per order line. These queries show the problems:

```sql
-- Update problem: Zain Store moved, and some rows kept the old city.
SELECT DISTINCT customer_name, customer_city FROM staging.flat_sales
WHERE org_id = 'demo' AND customer_name = 'Zain Store';

-- Insert problem: a new customer with no order can't be added. This fails.
INSERT INTO staging.flat_sales (org_id, line_id, customer_name, customer_email, customer_city)
VALUES ('demo', 9999, 'New Shop', 'new.shop@example.com', 'Karachi');

-- Delete problem: deleting Murree Tea House's only order erases the customer too.
BEGIN;
DELETE FROM staging.flat_sales WHERE org_id = 'demo' AND order_id = 1147;
SELECT count(*) FROM staging.flat_sales WHERE org_id = 'demo' AND customer_name = 'Murree Tea House';
ROLLBACK;
```

## Tidying it, one rule at a time

Each rule is one file in `db/migrations/`.

| Rule | In simple words | Columns that broke it | Fix |
| --- | --- | --- | --- |
| First normal form (1NF) | One value in each cell | `product_name`, `category`, `unit_price` and `quantity` could hold lists, such as `15; 7` | Each product in an order gets its own row |
| Second normal form (2NF) | Each fact depends on the whole key (order and product) | `order_date` and the customer columns depend only on the order. `category` depends only on the product | Orders and products get their own tables |
| Third normal form (3NF) | No fact depends on a column that isn't the key | `customer_name` and `customer_city` depend on the customer, not the order | Customers get their own table |

Categories also get a table, so each name is written once.

**A copy on purpose:** `order_items.unit_price` keeps the price on the day of the sale. If we only had `products.price`, raising a price would change old sales.

## The final design

Every key starts with `org_id`, the company. So a row can't point at another company's row.

```mermaid
erDiagram
  customers ||--o{ orders : places
  orders ||--|{ order_items : contains
  products ||--o{ order_items : "is sold in"
  categories ||--o{ products : groups
  customers {
    text org_id PK
    int customer_id PK
    text name
    text email
    text city
  }
  categories {
    text org_id PK
    int category_id PK
    text name
  }
  products {
    text org_id PK
    int product_id PK
    int category_id FK
    text name
    numeric price
  }
  orders {
    text org_id PK
    int order_id PK
    int customer_id FK
    date order_date
  }
  order_items {
    text org_id PK
    int order_id PK
    int product_id PK
    int quantity
    numeric unit_price
  }
```

## Run it on your computer

1. Copy `.dev.vars.example` to `.dev.vars` and fill in the secrets, including the Neon dev branch's connection string.
2. `npm install`, then `npm run db:migrate` to build the tables.
3. `npm run dev`, then sign in once so your company exists.
4. `npm run db:seed -- <your company's ID>` copies the demo sales into your company.

`npm test` starts its own temporary Postgres, so it never touches Neon.

## In simple terms

- The messy spreadsheet repeats customer details on every row. Change a city in one row and the others still show the old one.
- Normalizing means each fact is stored once, in its own table, and tables link by keys.
- No SQL from the model: it can only choose from ten safe questions. That blocks the model, or an attacker, from asking for anything else.

## Notes for the checker

- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after this step was built. The live step was left on Wrangler on purpose, so a working, graded server isn't changed.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.

## Reflection

- **What I learned:** I learned why one big spreadsheet of sales causes problems when I update, add or delete data, and how to fix it by splitting it into customers, orders, products and categories tables (1NF, 2NF and 3NF). I also learned that the model only picks from a fixed list of questions and never writes SQL, and that every query is limited to the signed-in company.
- **What was hard, and how I got past it:** Normal forms (1NF, 2NF, 3NF) were hard to follow. I got past it by finding which columns broke each rule in the spreadsheet, and checking the update, insert and delete problems with the queries.
- **What I will learn next on my own:** I will learn how to make database tools safe and fast with pagination, transactions and row-level security, so one company can never read another's rows.
