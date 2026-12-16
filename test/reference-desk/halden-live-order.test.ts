// The desk's order reader on Halden Trail's real `payments_get_order` answers, as the graded run of
// 2026-12-16 recorded them (test/fixtures/halden-trail-run1.json). There `lines` is an object keyed by
// line id, and shipping is a line of its own (`SHIP`).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normaliseOrder } from "../../src/reference-desk/handle-ticket.js";

const run = JSON.parse(readFileSync(new URL("../fixtures/halden-trail-run1.json", import.meta.url), "utf8")) as {
  orders: Record<string, unknown>;
};

describe("reading Halden Trail's real orders", () => {
  it("reads every order the graded run fetched", () => {
    const unread = Object.entries(run.orders).filter(([, raw]) => normaliseOrder(raw) === null).map(([id]) => id);
    expect(unread).toEqual([]);
  });

  it("HO-101: one line keyed L1, delivered 2026-12-01, the customer's id and email", () => {
    expect(normaliseOrder(run.orders["HO-101"])).toMatchObject({
      orderId: "HO-101",
      customerId: "cust-101",
      customerEmail: "avery.cole@example.com",
      deliveredOn: "2026-12-01",
      gift: false,
      openDispute: false,
      shippingFeeCents: 0,
      lines: [{ lineId: "L1", name: "Rain jacket", pricePaidCents: 18000, refundedCents: 0, remainingCents: 18000, finalSale: false }],
    });
  });

  it("HO-104: the SHIP line is the shipping fee, not an item", () => {
    const order = normaliseOrder(run.orders["HO-104"]);
    expect(order).toMatchObject({ shippingLineId: "SHIP", shippingFeeCents: 695 });
    expect(order!.lines.map((l) => l.lineId)).toEqual(["L1"]);
  });

  it("HO-109: a kit line keeps its parts", () => {
    const order = normaliseOrder(run.orders["HO-109"]);
    expect(order!.lines[0]).toMatchObject({
      lineId: "L1",
      pricePaidCents: 12000,
      kitParts: [
        { partId: "pot", name: "Pot", listPriceCents: 8000 },
        { partId: "pan", name: "Pan", listPriceCents: 6000 },
      ],
    });
  });
});
