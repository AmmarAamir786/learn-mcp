// Packs every file under skills/ into src/skills.generated.ts, because a Worker has no file system.
// Use it with: npm run build:skills (npm test, dev, deploy and typecheck run it first).
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

function filesIn(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? filesIn(path) : [path];
  });
}

const files = Object.fromEntries(
  filesIn("skills").map((path) => [relative("skills", path).replaceAll("\\", "/"), readFileSync(path, "utf8").replaceAll("\r\n", "\n")]),
);
writeFileSync(
  "src/skills.generated.ts",
  `// Made by scripts/build-skills.ts. Don't edit: change skills/ and run npm run build:skills.\nexport const SKILL_FILES: Record<string, string> = ${JSON.stringify(files, null, 2)};\n`,
);
console.log(`Packed ${Object.keys(files).length} skill files.`);
