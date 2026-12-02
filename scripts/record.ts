import { chromium, type Page } from "playwright-core";
import { readFileSync, renameSync } from "node:fs";

const phase = process.argv[2] ?? "1";
const demo = JSON.parse(readFileSync("/tmp/strike-demo.json", "utf8"));
const url = `http://127.0.0.1:4173/?rpc=${encodeURIComponent(demo.rpc)}&mint=${demo.mint}&burner=${demo.burner}`;

const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, recordVideo: { dir: "/tmp/strike-video", size: { width: 1280, height: 800 } } });
const page = await ctx.newPage();
page.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
const pause = (ms: number) => page.waitForTimeout(ms);
const card = (p: Page, text: string) => p.locator("article.market", { hasText: text });
const waitToast = async (text: string) => {
  await page.locator(".toast", { hasText: text }).first().waitFor({ timeout: 30000 });
  await pause(1800);
};

await page.goto(url);
await page.locator("article.market").first().waitFor({ timeout: 30000 });
await pause(3000);

if (phase === "1") {
  const sol = card(page, "Will SOL");
  await sol.locator("input").fill("25");
  await pause(700);
  await sol.locator("button.yes").click();
  await waitToast("Bought YES");
  await sol.locator("input").fill("10");
  await sol.locator("button.yes").click();
  await waitToast("Bought YES");

  const btc = card(page, "Will BTC");
  await btc.locator("input").fill("15");
  await pause(500);
  await btc.locator("button.no").click();
  await waitToast("Bought NO");

  await page.selectOption("select[name=feed]", { label: "ETH/USD" });
  await pause(800);
  await page.fill("input[name=strike]", "1850");
  await page.selectOption("select[name=minutes]", "240");
  await page.fill("input[name=liquidity]", "80");
  await pause(800);
  await page.click("form#create button[type=submit]");
  await waitToast("Created");
  await pause(2500);
} else {
  const sol = card(page, "Will SOL");
  await sol.locator("[data-settle]:not([disabled])").waitFor({ timeout: 180000 });
  await sol.scrollIntoViewIfNeeded();
  await pause(2500);
  await sol.locator("[data-settle]").click();
  await waitToast("Settled");
  await pause(1500);
  await card(page, "Will SOL").locator("[data-claim]").click();
  await waitToast("Payout claimed");
  await pause(3000);
}

await ctx.close();
const file = await page.video()!.path();
renameSync(file, `/tmp/strike-video/part${phase}.webm`);
await browser.close();
console.log("saved part", phase);
