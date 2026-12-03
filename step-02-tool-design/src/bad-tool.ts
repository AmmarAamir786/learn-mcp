import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// A BAD example, kept only to compare with create_note in index.ts (see COMPARISON.md).
// index.ts never imports this file, so the tool is never online.
export function registerBadTool(server: McpServer) {
  server.registerTool(
    "process", // Vague: process what?
    {
      // No description, so the model has to guess when to use it.
      // Loose: any text is accepted, even none.
      inputSchema: z.object({ data: z.string().optional() }),
    },
    async ({ data }) => {
      // An error that doesn't say what to fix.
      if (!data) throw new Error("Failed");
      // No ID and no details, so the model can't find the note again.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
