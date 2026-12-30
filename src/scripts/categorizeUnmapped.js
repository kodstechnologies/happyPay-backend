import { readFileSync, writeFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const banks = JSON.parse(readFileSync(join(__dirname, "../../unmapped-banks.json"), "utf8"));

// name variants: same entity as an already-mapped bank under different spelling
const VARIANTS = new Set([
  "jammu & kashmir bank", "the jammu and kashmir bank ltd", "j & k grameen bank",
  "jammu and kashmir grameen bank", "jammu and kashmir gramin bank", "manipur rural ank",
  "nsdl payments bank limited", "state bank of mauritius ltd", "mizuho corporate bank ltd",
  "bank of tokyo mitsubishi ufj ltd", "oman international bank saog",
  "bank of bahrain and kuwait", "chinatrust commercial bank", "firstrand bank limited",
  "sbm bank (india) limited", "catholic syrian bank ltd", "vidual hdfc",
  "the saraswat cooperative bank ltd", "gayatri bank",
  "nainital almora kshetriya gramin bank", // actually RRB but name has bank suffix; keep RRB? -> move below
]);
VARIANTS.delete("nainital almora kshetriya gramin bank");

const NONBANK = new Set([
  "reserve bank of india",
  "deposit insurance and credit guarantee corporation (dicgc)",
  "shyamnarayan rajbhar",
  "redeem wallet",
  "moneygate technology pvt ltd(hdfc)",
]);

const FOREIGN = new Set([
  "bank of bahrain and kuwait", "oman international bank saog",
  "bank of tokyo mitsubishi ufj ltd", "chinatrust commercial bank",
  "mizuho corporate bank ltd", "state bank of mauritius ltd",
]);

const GRAMIN_RRB = /gramin bank|gramin banks|grameen bank|grameena bank|gramya bank|rural bank|rural ank|kshatriya gramin|kshetriya gramin|samyut gramin|maha.*gramin|paschim banga|utkaranchal|uttaranchal|deccan grameena|pallavan grama|pandyan gramin|gurgaon gramin|chickmagalur kodagu|kaveri grameena|wainganga krishna|neelachal gramya|rushikulya|vananchal|utkal gramya|saurashtra gramin|vidharbha kshetriya|madhya bharat|madhya pradesh gramin|madhyanchal|rewa sidhi|uttar banga|madhya bihar|allahabad up|kashi gomati|parvatiya|jhabua dhar|vidisha bhopal|surguja|rajasthan marudhara|rajasthan gramin|west bengal gramin|tamilnadu gramin|bangiya gramin|sarva up|haryana gramin|gujarat gramin|chhattisgarh gramin|jharkhand rajya|assam gramin|andhra pradesh gram|jammu and kashmir gram|jammu & kashmir|manipur rural/i;

const COOP = /co-?op|cooperative|sahakari|sahakara|sahakri|nagari|nagarik|mercantile|zila|janata|janaseva|janakalyan|apna|abhyudaya|bharat coop|greater bombay|nkgsb|yadagiri|veershaiv|souharda|mahesh|basaveshwar|integral urban|svc|fingrowth|cosmos|ahmedabad mercantile|khordha|tripura state|chennai central|sivaganga|a\.p\. mahesh|dindigul|pandharpur|rajkot|malad|rajgurunagar|sindhudurg|salem|new india|shamrao|pochampally|pragathi krishna|mahanagar|municipal|nagar shakari|citizen|bombay mercantile|mehsana|nilgiris|ramanathapuram|sutex|thane|hamirpur|sambalpur|surat|kapole|virudhunagar|shirpur|dombivli|dapoli|kalyan|maharashtra state|madurai|tiruchirappalli|thanjavur|tirunelveli|pudukottai|erode|dharmapuri|keonjhar|bolangir|boudh|cuttack|berhampore|balasore|angul|thrissur|mahesha|parsi|shivalik mercantile|gopinath|askla|apsa|bharat co/i;

const categorized = { "name-variant": [], "non-bank": [], "foreign-bank": [], "regional-rural-bank": [], "cooperative-bank": [], "unclassified": [] };

for (const b of banks) {
  const n = b.name.toLowerCase();
  const rec = { name: b.name, normalizedName: b.normalized, aeps: b.aeps, payout: b.payout };
  if (NONBANK.has(n)) categorized["non-bank"].push(rec);
  else if (FOREIGN.has(n)) categorized["foreign-bank"].push(rec);
  else if (VARIANTS.has(n)) categorized["name-variant"].push(rec);
  else if (GRAMIN_RRB.test(n)) categorized["regional-rural-bank"].push(rec);
  else if (COOP.test(n)) categorized["cooperative-bank"].push(rec);
  else categorized["unclassified"].push(rec);
}

const out = {
  generated: new Date().toISOString(),
  totalUnmapped: banks.length,
  categories: Object.fromEntries(
    Object.entries(categorized).map(([k, v]) => [k, { count: v.length, banks: v }])
  ),
};

writeFileSync(join(__dirname, "../../unmapped-banks-categorized.json"), JSON.stringify(out, null, 2));
for (const [k, v] of Object.entries(categorized)) console.log(`${k}: ${v.length}`);
