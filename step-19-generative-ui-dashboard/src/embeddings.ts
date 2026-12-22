// Turning text into embeddings: lists of 1,024 numbers that stand for the text's meaning.
//
// The question and the passages MUST be embedded by the same model. Each model places meanings
// in its own "map", so a question embedded by one model and passages by another are on different
// maps, and the distance between them means nothing.

export const DIMENSIONS = 1024;
export const MODEL = "@cf/baai/bge-m3";

export type Embedder = "workers-ai" | "test";

// Fails loudly if the model gave back anything but one 1,024-number vector per text.
export function checkVectors(vectors: unknown, count: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== count) {
    throw new Error(`Expected ${count} embeddings, got ${Array.isArray(vectors) ? vectors.length : "none"}.`);
  }
  for (const vector of vectors) {
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS || !vector.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new Error(`Every embedding must have exactly ${DIMENSIONS} numbers.`);
    }
  }
  return vectors as number[][];
}

// A deterministic stand-in for the real model, for unit tests and CI: no network, same answer every time.
// It hashes each word (and each pair of neighbouring words) into one of 1,024 slots, so texts that
// share words point the same way. It knows nothing of meaning, only of shared words.
export function testEmbed(texts: string[]): number[][] {
  return texts.map((text) => {
    const vector = new Array<number>(DIMENSIONS).fill(0);
    const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
    const stems = words.filter((word) => !STOP_WORDS.has(word)).map((word) => word.replace(/(ing|es|s)$/, ""));
    const features = [...stems, ...stems.slice(1).map((word, i) => `${stems[i]} ${word}`)];
    for (const feature of features) {
      let hash = 2166136261;
      for (const character of feature) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
      vector[(hash >>> 0) % DIMENSIONS] += 1;
    }
    const length = Math.hypot(...vector) || 1;
    return vector.map((n) => n / length);
  });
}

const STOP_WORDS = new Set("a an the of to for and or in on at by is are be can do does what how much many our we i my me it if any with from this that as".split(" "));

// The real model, through the Worker's AI binding. Sends up to 100 texts at a time.
export async function workersAiEmbed(ai: Ai, texts: string[]): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += 100) {
    const batch = texts.slice(start, start + 100);
    const result = (await ai.run(MODEL, { text: batch })) as { data?: unknown };
    vectors.push(...checkVectors(result.data, batch.length));
  }
  return vectors;
}

// pgvector reads a vector written as "[0.1,0.2,...]".
export function asVector(vector: number[]) {
  return `[${vector.join(",")}]`;
}

// Below these similarities a search abstains: the best match is too far from the question to trust.
// Each embedder has its own scale, so each has its own threshold, tuned with npm run eval:retrieval.
export const POLICY_THRESHOLD: Record<Embedder, number> = { "workers-ai": 0.55, test: 0.2 };
export const PRODUCT_THRESHOLD: Record<Embedder, number> = { "workers-ai": 0.45, test: 0.1 };
