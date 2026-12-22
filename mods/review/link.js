// A cmd-clicked file in a terminal (a path, or a link Claude Code wrote) opens in the Files view at its line.
// Folders, other machines' files and kinds it can't show keep their usual app.
import { exec, run } from "herdr";
import { placeOf } from "./place.js";

export async function handleLink({ link, source }) {
  if (source.machine) return "pass";
  const at = placeOf(link, source.cwd);
  if (!at || /\.(pdf|zip|t?gz|dmg|app|mp4|mov|mp3|wav|docx?|xlsx?|pptx?|html?)$/i.test(at.path)) return "pass";
  if ((await exec("test", ["-f", at.path])).code !== 0) return "pass";
  run(`review.open:${JSON.stringify(at)}`);
  return "handled";
}
