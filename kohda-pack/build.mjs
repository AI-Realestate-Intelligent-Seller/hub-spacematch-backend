// npm run kohda:pack — bundles AGENT.md, THEME.md and skills/*.md into a TypeScript file, because only code ships to
// Vercel. `--check` only says whether that file is up to date.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const here = new URL("./", import.meta.url);
const out = new URL("../src/modules/kohda-connect/pack.generated.ts", import.meta.url);
const read = name => readFileSync(new URL(name, here), "utf8").replace(/\r\n/g, "\n");
const skills = Object.fromEntries(readdirSync(new URL("skills/", here)).filter(f => f.endsWith(".md")).sort().map(f => [f, read(`skills/${f}`)]));
const pack = { agent: read("AGENT.md"), skills, theme: read("THEME.md") };
const text = `// Made by \`npm run kohda:pack\` from kohda-pack/. Don't edit this file: edit those.\nexport const pack: { agent: string; skills: Record<string, string>; theme: string } = ${JSON.stringify(pack, null, 2)};\n`;

let current = "";
try { current = readFileSync(out, "utf8"); } catch { /* first time */ }
if (process.argv.includes("--check")) {
  if (current !== text) { console.error("kohda-pack/ changed: run npm run kohda:pack."); process.exit(1); }
} else if (current !== text) {
  writeFileSync(out, text);
  console.log(`kohda-pack: ${Object.keys(skills).length} skills bundled.`);
}
