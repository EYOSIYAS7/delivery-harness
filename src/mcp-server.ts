import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { describeAnswer, describeAnswerSchema, type HarnessIdentity } from "./identity.js";
import type { OrderPipeline } from "./orders/order-pipeline.js";
import { ORDER_STATES, submitOrderInputSchema } from "./orders/order-store.js";

const submitOrderAnswerSchema = z.object({ accepted: z.boolean(), product_id: z.string(), message: z.string() });
const orderStatusAnswerSchema = z.object({
  order_id: z.string(),
  state: z.enum(ORDER_STATES),
  stage: z.string().nullable(),
  note: z.string(),
  release: z.unknown(),
});

/** The front door's MCP tools. A fresh server is built per request (stateless transport). */
export function buildMcpServer(identity: HarnessIdentity, orders: OrderPipeline): McpServer {
  const server = new McpServer({ name: identity.name, version: identity.version });

  server.registerTool(
    "describe",
    {
      description: "Describe this delivery harness (Factory contract v1).",
      inputSchema: z.object({}).strict(),
      outputSchema: describeAnswerSchema,
    },
    async () => {
      const answer = describeAnswer(identity);
      return toolAnswer(answer);
    },
  );

  server.registerTool(
    "submit_order",
    {
      description: "Accept a new-product or change order; the work runs in the background.",
      inputSchema: submitOrderInputSchema,
      outputSchema: submitOrderAnswerSchema,
    },
    async (input) => {
      if (input.kind === "change" && !input.product_id) return toolError("a change order needs the product_id it changes");
      const answer = orders.submit(input);
      return toolAnswer(answer);
    },
  );

  server.registerTool(
    "order_status",
    {
      description: "Where an order stands: state, stage, note and release.",
      inputSchema: z.object({ order_id: z.string() }),
      outputSchema: orderStatusAnswerSchema,
    },
    async ({ order_id }) => {
      const answer = orders.status(order_id);
      if (!answer) return toolError(`no order ${order_id}`);
      return toolAnswer(answer);
    },
  );

  return server;
}

function toolAnswer<T extends Record<string, unknown>>(answer: T) {
  return { content: [{ type: "text" as const, text: JSON.stringify(answer) }], structuredContent: answer };
}

function toolError(message: string) {
  return { isError: true, content: [{ type: "text" as const, text: message }] };
}
