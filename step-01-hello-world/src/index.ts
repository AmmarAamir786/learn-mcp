import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Builds a new MCP server. The handler below calls this for every request,
// so one person's request can never mix with another's.
function createServer() {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description: "Return a friendly greeting for a person. Use it when the user asks to greet or say hello to someone by name.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe("The name of the person to greet, for example Ali"),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description: "Return the current date and time in a timezone. Use it when the user asks what time or date it is somewhere.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .default("UTC")
          .describe("IANA timezone name, for example Asia/Karachi or Europe/London. Defaults to UTC."),
      }),
      outputSchema: z.object({ timezone: z.string(), time: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      try {
        const time = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(new Date());
        return {
          content: [{ type: "text", text: `The time in ${timezone} is ${time}.` }],
          structuredContent: { timezone, time },
        };
      } catch {
        // An unknown timezone makes Intl throw. Explain the fix, so the model can try again.
        return {
          isError: true,
          content: [{ type: "text", text: `"${timezone}" is not a known timezone. Use an IANA name such as Asia/Karachi.` }],
        };
      }
    },
  );

  return server;
}

// Created once, when the Worker starts. It holds no request data.
const handler = createMcpHandler(createServer);

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
