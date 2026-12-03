// Brand fonts for Reel Studio cards (SIL Open Font License, from Google Fonts; reel-assets/fonts with their OFL texts).
// The graphics browser loads nothing from the network, so a card's fonts are embedded in its page as data URLs; the
// order form's previews load the same files from the frontend (/reel-fonts/...).
import { readFileSync } from "node:fs";

export const FONT_FACES: { family: string; file: string; weight: string }[] = [
  { family: "Montserrat", file: "Montserrat.ttf", weight: "100 900" },
  { family: "Playfair Display", file: "PlayfairDisplay.ttf", weight: "400 900" },
  { family: "Bebas Neue", file: "BebasNeue.ttf", weight: "400" },
  { family: "Poppins", file: "Poppins-Bold.ttf", weight: "600 700" },
  { family: "Poppins", file: "Poppins-ExtraBold.ttf", weight: "800 900" },
  { family: "Oswald", file: "Oswald.ttf", weight: "200 700" },
];

const cache = new Map<string, string>();
const dataUrl = (file: string) => {
  let url = cache.get(file);
  if (!url) {
    url = `data:font/ttf;base64,${readFileSync(new URL(`../../../reel-assets/fonts/${file}`, import.meta.url)).toString("base64")}`;
    cache.set(file, url);
  }
  return url;
};

/** @font-face rules for the brand fonts this HTML mentions (empty when it uses none). */
export function fontFaceCss(html: string): string {
  return FONT_FACES.filter(f => html.includes(`'${f.family}'`))
    .map(f => `@font-face{font-family:'${f.family}';src:url(${dataUrl(f.file)}) format('truetype');font-weight:${f.weight};font-display:block}`)
    .join("\n");
}
