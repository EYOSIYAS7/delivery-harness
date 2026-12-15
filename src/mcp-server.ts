import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { describeAnswer, describeAnswerSchema, type HarnessIdentity } from "./identity.js";
import { deliverAnswerSchema, deliverInputSchema, type Deliveries } from "./deliveries/deliveries.js";
import { errorMessage } from "./errors.js";
import type { OrderPipeline } from "./orders/order-pipeline.js";
import { ORDER_STATES, submitOrderInputSchema } from "./orders/order-store.js";

const submitOrderAnswerSchema = z.object({ accepted: z.boolean(), product_id: z.string(), message: z.string() });
const orderStatusAnswerSchema = z.object({
  order_id: z.string(),
  state: z.enum(ORDER_STATES),
  stage: z.string().optional(),
  note: z.string(),
  release: z.string().optional(),
});
const describeInputSchema = z.object({}).strict();
const orderStatusInputSchema = z.object({ order_id: z.string() });

/** What one front-door tool call comes to, whichever transport carried it. */
export type ToolOutcome = { ok: true; answer: Record<string, unknown> } | { ok: false; code: string; message: string };

export const FRONT_DOOR_TOOLS = ["describe", "submit_order", "order_status", "deliver"] as const;
export type FrontDoorToolName = (typeof FRONT_DOOR_TOOLS)[number];

/**
 * The front door's four tools as plain handlers, shared by the HTTPS transport (the MCP server below)
 * and the relay transport, so both answer exactly the same way.
 */
export class FrontDoorTools {
  constructor(
    readonly identity: HarnessIdentity,
    private readonly orders: OrderPipeline,
    private readonly deliveries: Deliveries,
  ) {}

  describe(): ToolOutcome {
    return { ok: true, answer: describeAnswer(this.identity) };
  }

  submitOrder(input: z.infer<typeof submitOrderInputSchema>): ToolOutcome {
    if (input.kind === "change" && !input.product_id) return invalid("a change order needs the product_id it changes");
    return { ok: true, answer: this.orders.submit(input) };
  }

  orderStatus({ order_id }: { order_id: string }): ToolOutcome {
    const answer = this.orders.status(order_id);
    if (!answer) return { ok: false, code: "not_found", message: `no order ${order_id}` };
    return { ok: true, answer };
  }

  async deliver(input: z.infer<typeof deliverInputSchema>): Promise<ToolOutcome> {
    try {
      return { ok: true, answer: await this.deliveries.deliver(input) };
    } catch (err) {
      return { ok: false, code: "not_handled", message: `delivery ${input.request_id} was not handled: ${errorMessage(err)}` };
    }
  }

  /** Call a tool by name with unchecked arguments (the relay transport): validate, then run it. */
  async call(name: string, args: unknown): Promise<ToolOutcome> {
    switch (name) {
      case "describe": {
        const parsed = describeInputSchema.safeParse(args ?? {});
        return parsed.success ? this.describe() : invalid(parsed.error.message);
      }
      case "submit_order": {
        const parsed = submitOrderInputSchema.safeParse(args);
        return parsed.success ? this.submitOrder(parsed.data) : invalid(parsed.error.message);
      }
      case "order_status": {
        const parsed = orderStatusInputSchema.safeParse(args);
        return parsed.success ? this.orderStatus(parsed.data) : invalid(parsed.error.message);
      }
      case "deliver": {
        const parsed = deliverInputSchema.safeParse(args);
        return parsed.success ? this.deliver(parsed.data) : invalid(parsed.error.message);
      }
      default:
        return { ok: false, code: "unknown_tool", message: `the front door has no tool ${name}` };
    }
  }
}

const invalid = (message: string): ToolOutcome => ({ ok: false, code: "invalid_input", message });

/** The front door's MCP tools. A fresh server is built per request (stateless transport). */
export function buildMcpServer(tools: FrontDoorTools): McpServer {
  const server = new McpServer({ name: tools.identity.name, version: tools.identity.version });

  server.registerTool(
    "describe",
    {
      description: "Describe this delivery harness (Factory contract v1).",
      inputSchema: describeInputSchema,
      outputSchema: describeAnswerSchema,
    },
    async () => toolResult(tools.describe()),
  );

  server.registerTool(
    "submit_order",
    {
      description: "Accept a new-product or change order; the work runs in the background.",
      inputSchema: submitOrderInputSchema,
      outputSchema: submitOrderAnswerSchema,
    },
    async (input) => toolResult(tools.submitOrder(input)),
  );

  server.registerTool(
    "order_status",
    {
      description: "Where an order stands: state, stage, note and release.",
      inputSchema: orderStatusInputSchema,
      outputSchema: orderStatusAnswerSchema,
    },
    async (input) => toolResult(tools.orderStatus(input)),
  );

  server.registerTool(
    "deliver",
    {
      description: "Route one piece of live traffic (a ticket, an event, a scheduled job) to the product's live version.",
      inputSchema: deliverInputSchema,
      outputSchema: deliverAnswerSchema,
    },
    async (input) => toolResult(await tools.deliver(input)),
  );

  return server;
}

function toolResult(outcome: ToolOutcome) {
  if (!outcome.ok) return { isError: true, content: [{ type: "text" as const, text: outcome.message }] };
  return { content: [{ type: "text" as const, text: JSON.stringify(outcome.answer) }], structuredContent: outcome.answer };
}
