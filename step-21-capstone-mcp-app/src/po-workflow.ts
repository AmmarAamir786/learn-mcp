// The purchase-order approval Workflow (an extra we chose: "multi-step job with waiting").
//
//   created ─► wait for a manager's approval (7 days) ─► re-check ─► sent to the supplier
//          ─► wait for the delivery (supplier's lead time + 1 day), up to 3 times, recording a reminder each time
//          ─► received (receive_purchase_order sends the "delivery" event)
//
// Each step is safe to repeat: status changes are UPDATEs keyed by (company, PO) that only move forward.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { getRole } from "./auth";
import { forTenant } from "./db";
import type { TenantEnvelope } from "./tenant";

export type PoParams = { envelope: TenantEnvelope; poId: number };
export const APPROVAL_TIMEOUT = "7 days";
export const MAX_REMINDERS = 3;

export class PurchaseOrderApproval extends WorkflowEntrypoint<Env, PoParams> {
  async run(event: WorkflowEvent<PoParams>, step: WorkflowStep) {
    const { envelope, poId } = event.payload;
    const ctx = { orgId: envelope.orgId, database: "HYPERDRIVE" as const };
    // Only ever moves an order forward: "onlyIf" names the status it must still have.
    const update = (set: string, values: unknown[] = [], onlyIf = "") =>
      forTenant(ctx, (client) =>
        client.query(`UPDATE purchase_orders SET ${set} WHERE org_id = $1 AND po_id = $2${onlyIf ? ` AND ${onlyIf}` : ""}`, [envelope.orgId, poId, ...values]),
      ).then(() => null);
    const status = () =>
      forTenant(ctx, (client) => client.query<{ status: string }>("SELECT status FROM purchase_orders WHERE org_id = $1 AND po_id = $2", [envelope.orgId, poId])).then((r) => r.rows[0]?.status ?? "missing");

    // 1. Wait for a manager's approval. The run sleeps here, using no CPU.
    let approverId: string;
    try {
      approverId = (await step.waitForEvent<{ approverId: string }>("wait for approval", { type: "approval", timeout: APPROVAL_TIMEOUT })).payload.approverId;
    } catch {
      await step.do("cancel: not approved in time", () => update("status = 'cancelled', cancelled_reason = $3", [`No manager approved it within ${APPROVAL_TIMEOUT}.`], "status = 'pending_approval'"));
      return { status: "cancelled" };
    }

    // 2. Authority at run time: right before approving, the approver must still be a manager and the
    //    creator still a member, and the order must still be waiting (it may have been cancelled).
    const refusal = await step.do("re-check before approving", async () => {
      if ((await getRole(this.env.DB, approverId, envelope.orgId)) !== "admin") return "The approver is no longer a manager of the company.";
      if (!(await getRole(this.env.DB, envelope.userId, envelope.orgId))) return "The person who created the order is no longer a member of the company.";
      const now = await status();
      if (now !== "pending_approval") return `stop:${now}`;
      return null;
    });
    if (refusal?.startsWith("stop:")) return { status: refusal.slice(5) };
    if (refusal) {
      await step.do("cancel: refused", () => update("status = 'cancelled', cancelled_reason = $3", [refusal], "status = 'pending_approval'"));
      return { status: "cancelled" };
    }
    await step.do("approve", () => update("status = 'approved', approved_by = $3, approved_at = now()", [approverId], "status = 'pending_approval'"));

    // 3. Send it. (This version records it as sent and shows the supplier's email on the PO card;
    //    emailing the supplier is listed under known limits in NOTES.md.)
    const leadDays = await step.do("send to the supplier", async () => {
      await update("status = 'sent', sent_at = now()", [], "status = 'approved'");
      const { rows } = await forTenant(ctx, (client) =>
        client.query<{ lead_days: number }>(
          "SELECT s.lead_days FROM purchase_orders AS po JOIN suppliers AS s ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id WHERE po.org_id = $1 AND po.po_id = $2",
          [envelope.orgId, poId],
        ),
      );
      return rows[0]?.lead_days ?? 7;
    });

    // 4. Wait for the delivery, with a reminder each time the supplier's lead time passes.
    for (let reminder = 1; reminder <= MAX_REMINDERS; reminder++) {
      try {
        await step.waitForEvent(`wait for delivery ${reminder}`, { type: "delivery", timeout: `${leadDays + 1} days` });
        return { status: "received" };
      } catch {
        await step.do(`reminder ${reminder}`, () => update("reminders = $3", [reminder], "status = 'sent'"));
      }
    }
    return { status: "sent", note: "no delivery after the reminders" };
  }
}
