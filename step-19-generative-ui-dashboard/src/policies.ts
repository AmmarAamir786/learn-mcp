// Splitting a policy document into passages: one per numbered rule.
//
// A document looks like:
//   # Discounts
//   1. Sales staff may give up to 10% off without approval.
//   2. ...
// Each numbered rule becomes one passage, and its number becomes the passage's "line",
// so an answer can cite "discounts, rule 2". A rule may run over several lines.

export type Passage = { line: number; content: string };

export const MAX_DOCUMENT_CHARACTERS = 8000;
export const MAX_RULES = 40;

export function splitIntoPassages(text: string): { title: string | null; passages: Passage[] } {
  const title = text.match(/^\s*#\s+(.+)$/m)?.[1].trim() ?? null;
  const passages: Passage[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const rule = line.match(/^(\d+)[.)]\s+(.*)$/);
    if (rule) passages.push({ line: Number(rule[1]), content: rule[2].trim() });
    // A line that isn't a heading or a new rule continues the rule above it.
    else if (line && !line.startsWith("#") && passages.length) passages[passages.length - 1].content += ` ${line}`;
  }
  return { title, passages };
}
