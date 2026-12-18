// An example product on the app runtime, for the runtime's tests: a tiny box desk. Skips a box,
// refunds a missing item (above €50 it asks for approval first), files a packing report.
import { asData, formatMoney, isoWeek, localTime, type Product } from "../../../../runtime/index.ts";

const APPROVAL_LIMIT_CENTS = 5000;

export const product: Product = {
  async handle(delivery, ctx) {
    if (delivery.kind === "schedule.packing_report") {
      const week = isoWeek(localTime(delivery.virtual_now).date);
      await ctx.write("kitchen_file_packing_report", { week, summary: `Packing report for ${week}` }, `report:${week}`);
      return { status: "handled", summary: `Filed the packing report for ${week}.` };
    }
    const ticketId = String(delivery.payload.ticket_id);
    const ticket = (await ctx.read("helpdesk_get_ticket", { ticket_id: ticketId })) as { body: string; order_id: string; subscription_id?: string };
    const wants = await ctx.model({ system: "Say skip or missing.", user: asData(ticket.body) });
    if (wants.includes("skip") && ticket.subscription_id) {
      await ctx.write("orders_subscription_skip", { subscription_id: ticket.subscription_id, week: "2026-W52" }, "skip");
      await ctx.write("helpdesk_reply", { ticket_id: ticketId, text: "Your next box is skipped." }, "reply");
      await ctx.write("helpdesk_set_status", { ticket_id: ticketId, status: "solved" }, "status:solved");
      return { status: "handled", summary: `Skipped the next box (rule S1).` };
    }
    const payment = (await ctx.read("payments_get", { order_id: ticket.order_id })) as { missing_item_cents: number };
    const amount = payment.missing_item_cents;
    if (amount > APPROVAL_LIMIT_CENTS) {
      const id = await ctx.requestApproval({ channel: "accounts", amountCents: amount, reason: `Refund ${formatMoney(amount)} for a missing item`, subject: ticketId, data: { ticketId, orderId: ticket.order_id, amount } });
      return { status: "deferred", summary: `Refund of ${formatMoney(amount)} waits for approval ${id}.` };
    }
    await ctx.write("payments_refund", { order_id: ticket.order_id, amount, reason: "missing item" }, "refund");
    await ctx.write("helpdesk_reply", { ticket_id: ticketId, text: `Refunded ${formatMoney(amount)}.` }, "reply");
    return { status: "handled", summary: `Refunded ${formatMoney(amount)} for a missing item (rule M1).` };
  },
  async approvalDecided(approval, ctx) {
    const { ticketId, orderId, amount } = approval.data as { ticketId: string; orderId: string; amount: number };
    if (approval.decision === "rejected") {
      await ctx.write("helpdesk_set_status", { ticket_id: ticketId, status: "open" }, "status:open");
      return { status: "handled", summary: `Approval rejected by ${approval.by}; handed to a person.` };
    }
    await ctx.write("payments_refund", { order_id: orderId, amount, reason: "missing item, approved" }, "refund");
    return { status: "handled", summary: `Approved by ${approval.by}; refunded ${formatMoney(amount)}.` };
  },
  async event(event, ctx) {
    await ctx.write("helpdesk_reply", { ticket_id: String(event.data.ticket_id ?? "T-1"), text: "Your refund has settled." }, `settled:${String(event.data.refund_id)}`);
    return { status: "handled", summary: `Refund ${String(event.data.refund_id)} settled.` };
  },
};
