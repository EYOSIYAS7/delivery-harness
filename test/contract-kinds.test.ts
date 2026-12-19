// Found on contract-check attempt 10: discovery put the harness's own tools (deliver, submit_order, order_status)
// in the mold as delivery kinds with no payload fields; the builder and the examiner invented different payloads and
// all 51 checks failed. The Factory contract fixes the kinds Sim Hours delivers and their payloads.
import { describe, expect, it } from "vitest";
import { deliveryKindFor, withContractKinds } from "../src/discovery/contract-kinds.js";

const kinds = (list: Array<[string, string[]]>) => list.map(([kind, payload_fields]) => ({ kind, payload_fields, description: `${kind} from the model` }));

describe("withContractKinds", () => {
  it("drops the harness's own tools and the webhook events, and adds ticket.created and schedule jobs from the contract", () => {
    const out = withContractKinds(kinds([["deliver", []], ["submit_order", []], ["order_status", []], ["change_order", []], ["scheduled_job", []], ["approval.decided", ["approval_id"]]]));
    expect(out.map((k) => k.kind)).toEqual(["ticket.created", "schedule.<job>"]);
    expect(out[0]!.payload_fields).toEqual(["ticket_id", "order_id"]);
    expect(out[0]!.description).toMatch(/helpdesk_get_ticket/);
    expect(out[1]!.payload_fields).toEqual(["job"]);
  });

  it("keeps kinds the brief or the people named, with the contract's fields first and the model's description", () => {
    const out = withContractKinds(kinds([["ticket.created", ["order_id", "ticket_id", "customer_id"]], ["schedule.packing_report", ["week"]]]));
    expect(out).toEqual([
      { kind: "ticket.created", payload_fields: ["ticket_id", "order_id", "customer_id"], description: "ticket.created from the model" },
      { kind: "schedule.packing_report", payload_fields: ["job", "week"], description: "schedule.packing_report from the model" },
    ]);
  });
});

describe("deliveryKindFor", () => {
  const mold = { delivery_kinds: withContractKinds(kinds([["schedule.packing_report", ["week"]]])) };
  it("finds a named kind, and any schedule.* job only when the mold has no named job", () => {
    expect(deliveryKindFor(mold, "ticket.created")?.payload_fields).toEqual(["ticket_id", "order_id"]);
    expect(deliveryKindFor(mold, "schedule.packing_report")?.payload_fields).toEqual(["job", "week"]);
    expect(deliveryKindFor(mold, "schedule.other")).toBeUndefined();
    expect(deliveryKindFor(mold, "deliver")).toBeUndefined();
    const generic = { delivery_kinds: withContractKinds([]) };
    expect(deliveryKindFor(generic, "schedule.daily_summary")?.payload_fields).toEqual(["job"]);
  });
});
