import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MAP_FILE = join(__dirname, "../modules/bankMaster/constants/bankLogos.js");
const OUT_DIR = join(__dirname, "../../../frontend/public/bank-logos");

const src = readFileSync(MAP_FILE, "utf8");
const re = /"([^"]+)"\s*:\s*clearbit\("([^"]+)"\)/g;

const entries = [];
let m;
while ((m = re.exec(src))) entries.push({ key: m[1], domain: m[2] });
console.log(`Found ${entries.length} mapped banks`);

mkdirSync(OUT_DIR, { recursive: true });
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

async function tryFetch(url) {
  try {
    const res = await fetch(url, { redirect: "follow" });
    const ct = res.headers.get("content-type") || "";
    if (!res.ok || !ct.startsWith("image")) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > 300 ? buf : null;
  } catch { return null; }
}

const results = { ok: [], failed: [] };
for (const { key, domain } of entries) {
  const file = `${slug(domain)}.png`;
  const outPath = join(OUT_DIR, file);
  if (existsSync(outPath)) { results.ok.push({ key, domain, file, cached: true }); continue; }

  const candidates = [
    `https://www.google.com/s2/favicons?domain=${domain}&sz=128`,
    `https://www.google.com/s2/favicons?domain=www.${domain}&sz=128`,
    `https://icons.duckduckgo.com/ip3/${domain}.ico`,
    `https://icons.duckduckgo.com/ip3/www.${domain}.ico`,
  ];

  let buf = null, used = null;
  for (const url of candidates) {
    buf = await tryFetch(url);
    if (buf) { used = url; break; }
  }
  if (buf) {
    writeFileSync(outPath, buf);
    results.ok.push({ key, domain, file, source: used });
  } else {
    results.failed.push({ key, domain });
  }
}

writeFileSync(join(__dirname, "bankLogos-download-report.json"), JSON.stringify(results, null, 2));
console.log(`Downloaded: ${results.ok.length}, Failed: ${results.failed.length}`);
results.failed.slice(0, 40).forEach((f) => console.log(`  FAIL ${f.key} (${f.domain})`));
