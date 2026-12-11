// Unit tests for the tenant helpers.
import { expect, test } from "vitest";
import { envelopeOf, type TenantContext, tenantKey, tenantObjectName } from "../src/tenant";

const ctx: TenantContext = { orgId: "org-a", userId: "user-1", role: "member", tier: "shared", database: "HYPERDRIVE", requestId: "req-1" };

test("tenantKey starts every key with the company", () => {
  expect(tenantKey(ctx, "settings")).toBe("org:org-a:settings");
  expect(tenantKey(ctx, "report", "2026-11")).toBe("org:org-a:report:2026-11");
});

test("tenantKey refuses parts that could pose as another key", () => {
  expect(() => tenantKey(ctx)).toThrow();
  expect(() => tenantKey(ctx, "")).toThrow();
  // "org-b:settings" would otherwise turn org:org-a:org-b:settings into something that looks like org-b's.
  expect(() => tenantKey(ctx, "x:org-b")).toThrow();
  expect(() => tenantKey({ orgId: "org-a:org-b" }, "settings")).toThrow();
});

test("tenantObjectName names one person in one company", () => {
  expect(tenantObjectName(ctx)).toBe("org:org-a:user:user-1");
  expect(tenantObjectName({ ...ctx, orgId: "org-b" })).not.toBe(tenantObjectName(ctx));
});

test("the envelope carries only the company, the person and the request", () => {
  expect(envelopeOf(ctx)).toEqual({ orgId: "org-a", userId: "user-1", requestId: "req-1" });
});
