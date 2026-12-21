import { chromium } from "playwright-core";
import fs from "node:fs";

const BASE = process.env.SURVEYDESK_URL ?? "http://127.0.0.1:4173/";
const OUT = new URL("../docs/screenshots/", import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });

const errors = [];
const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`[console.error] ${msg.text()}`);
});
page.on("pageerror", (err) => errors.push(`[pageerror] ${err.message}`));

try {
  // 1. Home
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}home.png` });
  console.log("1. home.png");

  // 2. n100 sample → verdict
  await page.getByRole("button", { name: /n100/ }).click();
  await page.waitForURL(/\/s\//, { timeout: 15000 });
  await page.locator(".narrative-text").waitFor({ timeout: 90000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}verdict-n100.png`, fullPage: true });
  console.log("2. verdict-n100.png");

  // 3. Ask the desk (uses the configured model through Mastra tools)
  await page.getByRole("button", { name: "What should I run first?" }).first().click();
  await page.locator('.msg.assistant:not(.pending)').first().waitFor({ timeout: 120000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}verdict-ask.png`, fullPage: true });
  console.log("3. verdict-ask.png");

  // 4. The survey that measured almost nothing → could-not-tell bucket
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /m1-mini/ }).click();
  await page.waitForURL(/\/s\//, { timeout: 15000 });
  await page.locator(".narrative-text").waitFor({ timeout: 90000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}verdict-unknown.png`, fullPage: true });
  console.log("4. verdict-unknown.png");

  // 5. Catalog
  await page.goto(new URL("/catalog", BASE).toString(), { waitUntil: "networkidle" });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}catalog.png`, fullPage: true });
  console.log("5. catalog.png");
} finally {
  await browser.close();
}

if (errors.length) {
  console.log("CONSOLE ERRORS:");
  for (const e of errors) console.log(" -", e);
  process.exitCode = 1;
} else {
  console.log("No console errors.");
}
