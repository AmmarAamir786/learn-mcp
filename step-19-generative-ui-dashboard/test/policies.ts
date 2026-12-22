// Gives a company the sample policies (through the real add_policy_document tool) and embeds its
// product descriptions, both with the stand-in test embedder.
import { asVector, testEmbed } from "../src/embeddings";
import aCredit from "../policies/company-a/credit-terms.md?raw";
import aDiscounts from "../policies/company-a/discounts.md?raw";
import aReturns from "../policies/company-a/returns.md?raw";
import bCredit from "../policies/company-b/credit-terms.md?raw";
import bDiscounts from "../policies/company-b/discounts.md?raw";
import bReturns from "../policies/company-b/returns.md?raw";
import { asOwner, type Database } from "./database";
import { callTool } from "./helpers";

export const POLICIES = {
  a: { discounts: aDiscounts, returns: aReturns, "credit-terms": aCredit },
  b: { discounts: bDiscounts, returns: bReturns, "credit-terms": bCredit },
};

export async function givePolicies(adminToken: string, label: "a" | "b") {
  for (const [document_id, text] of Object.entries(POLICIES[label])) {
    const reply = await callTool(adminToken, "add_policy_document", { document_id, text });
    if (reply.result?.isError || reply.error) throw new Error(`Loading ${document_id} failed: ${JSON.stringify(reply)}`);
  }
}

export async function embedProducts(orgId: string, database: Database = "shared") {
  await asOwner(async (client) => {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const { rows } = await client.query("SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL", [orgId]);
    const vectors = testEmbed(rows.map((row) => row.description));
    for (const [i, row] of rows.entries()) {
      await client.query("UPDATE products SET description_embedding = $3::vector WHERE org_id = $1 AND product_id = $2", [orgId, row.product_id, asVector(vectors[i])]);
    }
    await client.query("COMMIT");
  }, database);
}
