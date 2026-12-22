// Loads one folder of policy documents (policies/company-a or company-b) into one company,
// one passage per rule, with embeddings. Replaces documents with the same ID. Also embeds the
// company's product descriptions. Used by npm run embed and by the retrieval eval.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Client } from "pg";
import { asVector, type Embedder } from "../src/embeddings.ts";
import { splitIntoPassages } from "../src/policies.ts";
import { embedWith } from "./ai.ts";

export async function loadPolicies(client: Client, orgId: string, folder: string, embedder: Embedder) {
  const documents = readdirSync(folder)
    .filter((file) => file.endsWith(".md"))
    .map((file) => ({ id: basename(file, ".md"), ...splitIntoPassages(readFileSync(join(folder, file), "utf8")) }));
  const passages = documents.flatMap((document) => document.passages.map((passage) => ({ document: document.id, ...passage })));
  // Embed before opening the transaction, because it is a network call.
  const vectors = await embedWith(embedder, passages.map((passage) => passage.content));

  await client.query("BEGIN");
  try {
    // Row-level security is forced, so even this owner script says which company it means.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const document of documents) {
      await client.query(
        `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)
         ON CONFLICT (org_id, document_id) DO UPDATE SET title = $3, version = policy_documents.version + 1, updated_at = now()`,
        [orgId, document.id, document.title ?? document.id],
      );
      await client.query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, document.id]);
    }
    for (const [i, passage] of passages.entries()) {
      await client.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)", [
        orgId,
        passage.document,
        passage.line,
        passage.content,
        asVector(vectors[i]),
      ]);
    }
    // Product descriptions: embed each one the company has.
    const { rows } = await client.query<{ product_id: number; description: string }>(
      "SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
      [orgId],
    );
    const productVectors = await embedWith(embedder, rows.map((row) => row.description));
    for (const [i, row] of rows.entries()) {
      await client.query("UPDATE products SET description_embedding = $3::vector WHERE org_id = $1 AND product_id = $2", [orgId, row.product_id, asVector(productVectors[i])]);
    }
    await client.query("COMMIT");
    return { documents: documents.length, passages: passages.length, products: rows.length };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
