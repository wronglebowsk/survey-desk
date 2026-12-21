import { chromium } from "playwright-core";
import fs from "node:fs";

const BASE = process.env.SURVEYDESK_URL ?? "http://127.0.0.1:4173/";
const OUT = new URL("../docs/screenshots/", import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });

// Optional: inject a BYO model in localStorage if the deployment has no built-in demo model.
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
  if (MODEL) {
    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.evaluate((pref) => {
      window.localStorage.setItem("surveydesk.model.v1", JSON.stringify(pref));
    }, MODEL);
  }

  // 1. Home
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${OUT}home.png` });
  console.log("1. home.png");

  // 2. Verify live terminal-to-browser handoff via Convex bySession + capture all-3-buckets verdict
  const snippet = (await page.locator(".snippet code").textContent()) ?? "";
  const urlMatch = snippet.match(/https:\/\/[^\s"]+\/survey\?session=[a-zA-Z0-9_-]+/);
  if (urlMatch) {
    const sampleJson = fs.readFileSync(new URL("../public/samples/old-mini.json", import.meta.url), "utf8");
    const postRes = await fetch(urlMatch[0], {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: sampleJson,
    });
    if (!postRes.ok) throw new Error(`POST /survey failed: ${postRes.status}`);
    await page.waitForURL(/\/s\//, { timeout: 15000 });
    await page.locator(".narrative-text").waitFor({ timeout: 30000 });
    await page.waitForTimeout(500);
    console.log("   verified live terminal->browser handoff:", page.url());
  } else {
    await page.getByRole("button", { name: /old-mini/ }).click();
    await page.waitForURL(/\/s\//, { timeout: 15000 });
    await page.locator(".narrative-text").waitFor({ timeout: 30000 });
    await page.waitForTimeout(500);
  }
  await page.screenshot({ path: `${OUT}verdict-old-mini.png`, fullPage: true });
  console.log("2. verdict-old-mini.png");

  // 3. n100 sample → click-1 live Mastra agent (builds stack in realtime via Convex mutation) + Redraft with AI
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /n100/ }).click();
  await page.waitForURL(/\/s\//, { timeout: 15000 });
  await page.locator(".narrative-text").waitFor({ timeout: 30000 });
  await page.waitForTimeout(600);

  const hasGate = (await page.locator(".model-gate").count()) > 0;
  if (!hasGate) {
    // Ask the Mastra clerk to build a stack from a real household goal
    await page.getByRole("button", { name: /I want a photo library and Minecraft/ }).click();
    await page.locator(".msg.assistant:not(.pending)").first().waitFor({ timeout: 120000 });
    await page.waitForTimeout(600);

    // Follow-up turn to prove conversation memory
    await page.getByRole("button", { name: "What misses on this machine and why?" }).click();
    await page.locator(".msg.assistant:not(.pending)").nth(1).waitFor({ timeout: 120000 });
    await page.waitForTimeout(600);

    // Trigger AI narrative redraft on demand
    const redraftBtn = page.getByRole("button", { name: "Redraft with AI" });
    if ((await redraftBtn.count()) > 0) {
      await redraftBtn.click();
      await page.waitForFunction(
        () => {
          const b = document.querySelector(".narrative .badge");
          return Boolean(b && b.textContent && b.textContent.startsWith("drafted by"));
        },
        undefined,
        { timeout: 90000 },
      );
    }

    // If Mastra didn't already populate the stack, click "Add the suggested plan" so budget meters show
    const addPlanBtn = page.getByRole("button", { name: "Add the suggested plan" });
    if ((await addPlanBtn.count()) > 0) {
      await addPlanBtn.click();
      await page.locator(".meters").waitFor({ timeout: 10000 });
    }
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${OUT}verdict-ask.png`, fullPage: true });
    console.log("3. verdict-ask.png");

    // Also capture verdict-n100.png with the live stack, meters, agent plan and real misses
    await page.screenshot({ path: `${OUT}verdict-n100.png`, fullPage: true });
    console.log("4. verdict-n100.png");

    const assistantTexts = await page.locator(".msg.assistant").allTextContents();
    const stackItems = await page.locator(".stack-list .stack-name").allTextContents();
    const badgeText = await page.locator(".narrative .badge").textContent();
    console.log("   narrative badge:", badgeText?.trim());
    console.log("   stack built:", stackItems);
    console.log("   assistant replies:", assistantTexts.map((t) => t.slice(0, 220)));
  } else {
    const addPlanBtn = page.getByRole("button", { name: "Add the suggested plan" });
    if ((await addPlanBtn.count()) > 0) {
      await addPlanBtn.click();
      await page.locator(".meters").waitFor({ timeout: 10000 });
    }
    await page.screenshot({ path: `${OUT}verdict-n100.png`, fullPage: true });
    console.log("3. verdict-n100.png (no demo model configured; skipped verdict-ask.png)");
  }

  // 5. Partial survey → all 50 services in could-not-tell, settled badge
  await page.goto(BASE, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /partial/ }).click();
  await page.waitForURL(/\/s\//, { timeout: 15000 });
  await page.locator(".narrative-text").waitFor({ timeout: 30000 });
  await page.waitForFunction(
    () => {
      const b = document.querySelector(".narrative .badge");
      return Boolean(b && b.textContent && !b.textContent.includes("drafting"));
    },
    undefined,
    { timeout: 30000 },
  );
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}verdict-unknown.png`, fullPage: true });
  console.log("5. verdict-unknown.png");

  // 6. Catalog (50 services)
  await page.goto(new URL("/catalog", BASE).toString(), { waitUntil: "networkidle" });
  await page.locator(".catalog-card").first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}catalog.png`, fullPage: true });
  console.log("6. catalog.png");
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
