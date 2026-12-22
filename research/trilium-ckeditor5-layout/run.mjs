// Runs a reproduction page and prints what its script logs:
//   node run.mjs chromium <page.html>       (Playwright's Chromium)
//   node run.mjs native-dom <page.html>     (native-dom with layout; NATIVE_DOM_RUNTIME=<register.js>)
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const [engine, file] = process.argv.slice(2);
const html = readFileSync(file, "utf8");
const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
const markup = html.replace(/<script>[\s\S]*?<\/script>/, "").replace(/<!doctype html>/i, "");
if (engine === "chromium") {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  page.on("console", (m) => console.log(m.text()));
  await page.setContent(html);
  console.log("chromium", browser.version());
  await browser.close();
} else {
  const { register } = await import(process.env.NATIVE_DOM_RUNTIME);
  register({ layout: true });
  document.documentElement.innerHTML = markup.replace(/<!--[\s\S]*?-->/g, "");
  new Function(script)();
}
