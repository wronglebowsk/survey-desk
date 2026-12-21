import { chromium } from "playwright-core";
import fs from "node:fs";

const BASE = process.env.SURVEYDESK_URL ?? "http://127.0.0.1:4173/";
const OUT = new URL("../docs/screenshots/", import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });

// Optional: a model the script adds in this browser's localStorage so the
// ask / model-drafted-verdict flows can be captured. Survey Desk ships no model.
const MODEL =
  process.env.DEMO_MODEL && process.env.DEMO_MODEL_BASE_URL
    ? {
        baseUrl: process.env.DEMO_MODEL_BASE_URL,
        model: process.env.DEMO_MODEL,
        apiKey: process.env.DEMO_MODEL_KEY ?? "",
      }
    : null;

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

  // 2. n100 sample → verdict with no model: code draft + add-a-model gate
  await page.getByRole("button", { name: /n100/ }).click();
  await page.waitForURL(/\/s\//, { timeout: 15000 });
  await page.locator(".narrative-text").waitFor({ timeout: 30000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${OUT}verdict-n100.png`, fullPage: true });
  console.log("2. verdict-n100.png");

  // 3. Add the demo model in this browser, reload, wait for the redrafted verdict,
  //    then ask the desk a question (uses Mastra tools through the Convex action)
  if (MODEL) {
    await page.evaluate((pref) => {
      window.localStorage.setItem("surveydesk.model.v1", JSON.stringify(pref));
    }, MODEL);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(
      () => {
        const b = document.querySelector(".narrative .badge");
        return Boolean(b && b.textContent && b.textContent.startsWith("drafted by"));
      },
      undefined,
      { timeout: 90000 },
    );
    await page.getByRole("button", { name: "What should I run first?" }).first().click();
    await page.locator(".msg.assistant:not(.pending)").first().waitFor({ timeout: 120000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}verdict-ask.png`, fullPage: true });
    console.log("3. verdict-ask.png");
  } else {
    console.log("3. skipped verdict-ask.png (set DEMO_MODEL + DEMO_MODEL_BASE_URL to capture)");
  }

  // 4. The survey that measured almost nothing → could-not-tell bucket
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /m1-mini/ }).click();
  await page.waitForURL(/\/s\//, { timeout: 15000 });
  await page.locator(".narrative-text").waitFor({ timeout: 30000 });
  await page.waitForTimeout(MODEL ? 4000 : 500);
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
