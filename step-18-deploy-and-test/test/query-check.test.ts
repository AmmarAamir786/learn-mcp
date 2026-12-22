// The query check: catches a tool query that forgot "org_id = $1".
// The data matrix can't catch that bug, because row-level security still hides the other company's rows.
// So here every query in src/queries.ts runs twice:
//   1. as the server would: stockroom_app, with company A set, under row-level security;
//   2. as the owner, which in the test Postgres is a superuser and BYPASSES row-level security, with no company set.
// If a query filters by its company itself, both give the same answer. If it forgot, run 2 also
// counts company B's rows, and the answers differ.
import { beforeAll, expect, test } from "vitest";
import { READ_QUERIES } from "../src/queries";
import { asApp, asOwner } from "./database";
import { companyOf, connect, giveDemoSales } from "./helpers";

let orgA: string;
beforeAll(async () => {
  await connect("check-a@example.com");
  await connect("check-b@example.com");
  orgA = await companyOf("check-a@example.com");
  await giveDemoSales(orgA);
  await giveDemoSales(await companyOf("check-b@example.com"));
});

test.each(Object.keys(READ_QUERIES))("query %s filters by its own company", async (name) => {
  const { sql, params } = READ_QUERIES[name];
  const withRls = await asApp(orgA, (client) => client.query(sql, params(orgA)));
  const withoutRls = await asOwner((client) => client.query(sql, params(orgA)));
  expect(withoutRls.rows).toEqual(withRls.rows);
});
