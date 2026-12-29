// The report half of the README demo: the report opens, a table citation is clicked and its rows light up, then a
// document citation highlights the quoted email. Headless, no browser chrome, a file:// page: no URL in frame. The page
// only changes at these moments, so each is one picture with the time it stays; ffmpeg joins them from frames.txt.
//   tsx scripts/readme-assets/report-clip.ts <report.html> <out dir>
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const [report, out] = process.argv.slice(2);
if (!report || !out) throw new Error("usage: report-clip.ts <report.html> <out dir>");
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
// Chromium is closed even when a locator fails, so no browser is left running (AGENTS.md §9), as in pipeline-gif.ts.
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 680 }, reducedMotion: "reduce" });
  const frames: string[] = [];
  const hold = async (seconds: number) => {
    const file = `frame-${frames.length}.png`;
    await page.screenshot({ path: join(out, file) });
    frames.push(`file '${file}'\nduration ${seconds}`);
  };
  await page.goto(`file://${report}`);
  await hold(2.4);
  // The first citation of a table, then of a quoted document.
  for (const kind of ["data-rows", "data-q"]) {
    const cite = page.locator(`.cite[${kind}]`).first();
    await cite.scrollIntoViewIfNeeded();
    await cite.hover();
    await hold(0.8);
    await cite.click();
    await page.waitForTimeout(300);
    await hold(2.6);
  }
  // ffmpeg's concat reader drops the last duration unless the file is named once more.
  writeFileSync(join(out, "frames.txt"), `${frames.join("\n")}\nfile 'frame-${frames.length - 1}.png'\n`);
} finally {
  await browser.close();
}
