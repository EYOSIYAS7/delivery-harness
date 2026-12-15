import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { describeAnswer, describeAnswerSchema, type HarnessIdentity } from "./identity.js";

/** The front door's MCP tools. A fresh server is built per request (stateless transport). */
export function buildMcpServer(identity: HarnessIdentity): McpServer {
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
      return { content: [{ type: "text", text: JSON.stringify(answer) }], structuredContent: answer };
    },
  );

  return server;
}
