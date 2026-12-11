import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeAll, expect, test } from "vitest";
import { userState } from "../src/draft";
import { DRAFT_IDLE_MS, type UserState, WRITE_LIMIT } from "../src/user-state";
import { callTool, companyOf, connect, giveDemoSales } from "./helpers";

let token: string;
beforeAll(async () => {
  token = (await connect("draft@example.com")).token;
  await giveDemoSales(await companyOf("draft@example.com"));
});

const run = async (name: string, args: Record<string, unknown> = {}, as = token) => (await callTool(as, name, args)).result;

test("a draft order is built over several calls, then submitted and cleared", async () => {
  expect((await run("add_to_draft", { product: "cooking oil 1l", quantity: 3 })).structuredContent.lines).toEqual([{ product: "Cooking Oil 1L", quantity: 3 }]);
  await run("add_to_draft", { product: "Basmati Rice 5kg", quantity: 1, customer: "Zain Store" });
  await run("add_to_draft", { product: "Cooking Oil 1L", quantity: 2 });
  const draft = (await run("view_draft")).structuredContent;
  expect(draft).toEqual({ customer: "Zain Store", lines: [{ product: "Cooking Oil 1L", quantity: 5 }, { product: "Basmati Rice 5kg", quantity: 1 }] });

  const order = await run("submit_draft");
  expect(order.isError).toBeFalsy();
  expect(order.structuredContent.lines).toContainEqual({ product: "Cooking Oil 1L", quantity: 5, unit_price: 640, line_total: 3200 });
  expect((await run("view_draft")).structuredContent.lines).toEqual([]);
  expect((await run("get_order", { order_id: order.structuredContent.order_id })).structuredContent.total).toBe(order.structuredContent.total);
});

test("submit_draft refuses an empty draft or one without a customer, and keeps the draft on failure", async () => {
  expect((await run("submit_draft")).content[0].text).toContain("empty");
  await run("add_to_draft", { product: "Turmeric 200g", quantity: 1 });
  expect((await run("submit_draft")).content[0].text).toContain("no customer");
  await run("add_to_draft", { product: "Turmeric 200g", quantity: 1, customer: "Nobody Traders" });
  expect((await run("submit_draft")).content[0].text).toContain("No customer named");
  expect((await run("view_draft")).structuredContent.lines).toEqual([{ product: "Turmeric 200g", quantity: 2 }]);
  await run("clear_draft");
  expect((await run("add_to_draft", { product: "Gold Bar", quantity: 1 })).content[0].text).toContain("No product named");
});

// Found testing in ChatGPT: a draft started without a customer could not get one without adding a product again.
test("add_to_draft can set only the customer, so a draft without one can still be submitted", async () => {
  // Its own user, so a draft left by an earlier test (clear_draft needs a typed confirmation here) can't interfere.
  const own = (await connect("draft-customer@example.com")).token;
  await giveDemoSales(await companyOf("draft-customer@example.com"));
  const run = async (name: string, args: Record<string, unknown> = {}) => (await callTool(own, name, args)).result;
  expect((await run("add_to_draft", {})).content[0].text).toContain("or a customer to set");
  expect((await run("add_to_draft", { product: "Cooking Oil 1L" })).content[0].text).toContain("how many");
  await run("add_to_draft", { product: "Cooking Oil 1L", quantity: 2 });
  expect((await run("submit_draft")).content[0].text).toContain("customer only, no product needed");
  const draft = (await run("add_to_draft", { customer: "Zain Store" })).structuredContent;
  expect(draft).toEqual({ customer: "Zain Store", lines: [{ product: "Cooking Oil 1L", quantity: 2 }] });
  const order = await run("submit_draft");
  expect(order.isError).toBeFalsy();
  expect(order.structuredContent.customer).toBe("Zain Store");
});

test("the same user ID in two companies gets two separate objects", async () => {
  const inA = userState({ orgId: "company-a", userId: "same-user" });
  const inB = userState({ orgId: "company-b", userId: "same-user" });
  await inA.addToDraft({ product: "Cooking Oil 1L", quantity: 7 }, "Zain Store");
  expect((await inB.draft()).lines).toEqual([]);
  expect((await inA.draft()).lines).toEqual([{ product: "Cooking Oil 1L", quantity: 7 }]);
});

test(`at most ${WRITE_LIMIT} write calls a minute, even when they arrive at the same moment`, async () => {
  const limited = (await connect("draft-limit@example.com")).token;
  const replies = await Promise.all(Array.from({ length: WRITE_LIMIT + 5 }, () => run("clear_draft", {}, limited)));
  const refused = replies.filter((reply) => reply.isError);
  expect(replies.length - refused.length).toBe(WRITE_LIMIT);
  expect(refused).toHaveLength(5);
  expect(refused[0].content[0].text).toMatch(/429 .*Wait \d+ seconds/);
  // Reading is never limited.
  expect((await run("view_draft", {}, limited)).isError).toBeFalsy();
});

test("the alarm clears a draft left untouched for a day, and only then", async () => {
  const stub = userState({ orgId: "company-alarm", userId: "user-1" });
  await stub.addToDraft({ product: "Cooking Oil 1L", quantity: 1 }, "Zain Store");
  // Not idle yet: the alarm keeps the draft.
  await runDurableObjectAlarm(stub);
  expect((await stub.draft()).lines).toHaveLength(1);
  // Pretend the last change was a day ago, then let the alarm run.
  await runInDurableObject(stub, (instance: UserState, state) => {
    const draft = instance.draft();
    state.storage.kv.put("draft", { ...draft, updatedAt: Date.now() - DRAFT_IDLE_MS - 1000 });
    return state.storage.setAlarm(Date.now() + 60_000);
  });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect((await stub.draft()).lines).toEqual([]);
});
