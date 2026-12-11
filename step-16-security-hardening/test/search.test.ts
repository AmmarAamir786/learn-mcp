import { beforeAll, expect, test } from "vitest";
import { copyDemoData } from "../scripts/copy-demo-data";
import { MAX_RULES } from "../src/policies";
import { makeDedicated } from "./database";
import { callTool, companyOf, connect, giveDemoSales, userIdOf } from "./helpers";
import { embedProducts, givePolicies, POLICIES } from "./policies";
import { env } from "cloudflare:workers";

// Company A (shared tier) has the "a" policies, with a 10% discount limit.
// Company B (dedicated tier) has the "b" policies, with a 5% limit.
let tokenA: string;
let tokenB: string;
let orgA: string;

// Every rule text of one company, to check that a search only ever returns its own company's rules.
function rulesOf(label: "a" | "b") {
  return Object.values(POLICIES[label]).flatMap((text) => text.split("\n").filter((line) => /^\d+\./.test(line)).map((line) => line.replace(/^\d+\.\s+/, "").trim()));
}

beforeAll(async () => {
  tokenA = (await connect("search-a@example.com")).token;
  orgA = await companyOf("search-a@example.com");
  await giveDemoSales(orgA);
  await embedProducts(orgA);
  await givePolicies(tokenA, "a");

  tokenB = (await connect("search-b@example.com")).token;
  const orgB = await companyOf("search-b@example.com");
  await makeDedicated(orgB, copyDemoData);
  await embedProducts(orgB, "enterprise");
  await givePolicies(tokenB, "b");
});

async function search(token: string, question: string) {
  const reply = await callTool(token, "search_sales_policy", { question });
  if (!reply.result?.structuredContent) throw new Error(`search failed: ${JSON.stringify(reply)}`);
  return reply.result.structuredContent;
}

test("a policy question gets the company's own rule, with document and rule number", async () => {
  const a = await search(tokenA, "How big a discount can I give without asking my manager?");
  expect(a.abstained).toBe(false);
  expect(a.passages[0]).toMatchObject({ document: "discounts", line: 1 });
  expect(a.passages[0].content).toContain("10%");
  // The same question, asked by company B, gets B's own (lower) limit.
  const b = await search(tokenB, "How big a discount can I give without asking my manager?");
  expect(b.passages[0]).toMatchObject({ document: "discounts", line: 1 });
  expect(b.passages[0].content).toContain("5%");
});

test("a question the policies don't cover abstains", async () => {
  for (const token of [tokenA, tokenB]) {
    const result = await search(token, "What laptop should I buy for the office?");
    expect(result).toMatchObject({ abstained: true, passages: [] });
    expect(result.message).toContain("don't cover");
  }
});

test("one company's search never returns another company's passage", async () => {
  const mine = { a: new Set(rulesOf("a")), b: new Set(rulesOf("b")) };
  const questions = ["discount limit", "returning opened goods", "late invoice fee", "credit for new customers", "Ramadan sale", "Olive Oil discount"];
  for (const question of questions) {
    for (const [label, token] of [["a", tokenA], ["b", tokenB]] as const) {
      for (const passage of (await search(token, question)).passages) {
        expect(mine[label].has(passage.content), `${label}: ${passage.content}`).toBe(true);
      }
    }
  }
});

test("find_products finds a product by what it is for", async () => {
  const { products } = (await callTool(tokenA, "find_products", { need: "something for cleaning plates and pans" })).result.structuredContent;
  expect(products[0].name).toBe("Dish Soap 1L");
  const dedicated = (await callTool(tokenB, "find_products", { need: "hot spice to make food spicy" })).result.structuredContent;
  expect(dedicated.products[0].name).toBe("Red Chilli Powder 200g");
});

test("add_policy_document replaces the previous version", async () => {
  const first = (await callTool(tokenA, "add_policy_document", { document_id: "delivery", text: "# Delivery\n1. We deliver in Lahore every Tuesday.\n2. Orders before noon ship the same day." })).result;
  expect(first.structuredContent).toMatchObject({ version: 1, rules: 2, title: "Delivery" });
  // Replacing a document is destructive, so (step 16) it asks first; this client has no forms, so it
  // gets a sealed confirmation token and sends it back.
  const asked = (await callTool(tokenA, "add_policy_document", { document_id: "delivery", text: "1. We deliver in Lahore every Friday." })).result;
  expect(asked.structuredContent.needs_confirmation).toBe(true);
  const second = (await callTool(tokenA, "add_policy_document", { document_id: "delivery", text: "1. We deliver in Lahore every Friday.", confirmation_token: asked.structuredContent.confirmation_token })).result;
  expect(second.structuredContent).toMatchObject({ version: 2, rules: 1 });
  const { documents } = (await callTool(tokenA, "list_policy_documents")).result.structuredContent;
  expect(documents.find((d: { document: string }) => d.document === "delivery")).toMatchObject({ rules: 1, version: 2 });
  const found = await search(tokenA, "Which day do you deliver in Lahore?");
  expect(found.passages[0].content).toContain("Friday");
  expect(JSON.stringify(found)).not.toContain("Tuesday");
});

test("add_policy_document refuses members, documents that are too large, and text without rules", async () => {
  const member = await connect("search-member@example.com");
  await env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)")
    .bind(crypto.randomUUID(), orgA, await userIdOf("search-member@example.com"), new Date().toISOString())
    .run();
  const tokenM = (await connect("search-member@example.com", orgA)).token;
  expect(member.token).toBeTruthy();
  const refused = (await callTool(tokenM, "add_policy_document", { document_id: "x", text: "1. A rule." })).result;
  expect(refused.content[0].text).toContain("403");

  const tooMany = Array.from({ length: MAX_RULES + 1 }, (_, i) => `${i + 1}. Rule number ${i + 1}.`).join("\n");
  expect((await callTool(tokenA, "add_policy_document", { document_id: "big", text: tooMany })).result.content[0].text).toContain("most is");
  expect((await callTool(tokenA, "add_policy_document", { document_id: "plain", text: "Just a sentence." })).result.content[0].text).toContain("No numbered rules");
  const tooLong = await callTool(tokenA, "add_policy_document", { document_id: "long", text: "1. ".padEnd(9000, "x") });
  expect(tooLong.error ?? tooLong.result.isError).toBeTruthy();
  const badId = await callTool(tokenA, "add_policy_document", { document_id: "Bad ID!", text: "1. A rule." });
  expect(badId.error ?? badId.result.isError).toBeTruthy();
});
