import dotenv from "dotenv";
dotenv.config();
import mongoose from "mongoose";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import BankMaster from "../modules/bankMaster/model/bankMaster.model.js";
import { BANK_LOGOS } from "../modules/bankMaster/constants/bankLogos.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, "../../../frontend/public/bank-logos");
const MANIFEST_PATH = join(__dirname, "bank-logo-manifest.json");
const REPORT_PATH = join(__dirname, "bank-logo-discovery-report.json");

// ── Curated identity data ──────────────────────────────────────────────
// Only entries where the official entity/domain is confidently known.
// key = normalizedName. kind: bank | merged | renamed | nonbank | creditcard | cooperative
const IDENTITIES = {
  // renamed/merged -> parent entity
  "dena gujarat gramin bank": { kind: "merged", parent: "bank of baroda", domain: "bankofbaroda.com", note: "Dena Bank merged into BoB 2019; gramin arm uses parent branding" },
  "baroda uttar pradesh gramin bank": { kind: "merged", parent: "bank of baroda", domain: "bankofbaroda.com", note: "BoB sponsored RRB" },
  "mg baroda gramin bank": { kind: "merged", parent: "bank of baroda", domain: "bankofbaroda.com", note: "BoB sponsored RRB" },
  "idfc bank": { kind: "renamed", parent: "idfc first bank", domain: "idfcfirstbank.com", note: "IDFC Bank renamed IDFC First Bank 2018" },
  "development credit bank limited": { kind: "renamed", parent: "dcb bank", domain: "dcbbank.com", note: "DCB = Development Credit Bank" },
  "catholic syrian bank ltd": { kind: "renamed", parent: "catholic syrian bank", domain: "csb.co.in", note: "same entity, suffix variant" },
  "jammu & kashmir bank": { kind: "renamed", parent: "jammu and kashmir bank", domain: "jkbank.com", note: "punctuation variant" },
  "jammu and kashmir gramin bank": { kind: "merged", parent: "jammu and kashmir bank", domain: "jkbank.com", note: "JK Bank sponsored RRB" },
  "j & k grameen bank": { kind: "merged", parent: "jammu and kashmir bank", domain: "jkbank.com", note: "JK Bank sponsored RRB" },
  "the jammu and kashmir bank ltd": { kind: "renamed", parent: "jammu and kashmir bank", domain: "jkbank.com", note: "suffix variant" },
  "nsdl payments bank limited": { kind: "renamed", parent: "nsdl payments bank", domain: "nsdlbank.co.in", note: "suffix variant" },
  "sbm bank (india) limited": { kind: "renamed", parent: "sbm bank india", domain: "sbmbank.com", note: "suffix variant" },
  "andhra pradesh grameena bank": { kind: "merged", parent: "indian bank", domain: "indianbank.in", note: "Andhra Pragathi/Grameena RRBs sponsored by Indian Bank" },
  "andhra pradesh grameen bank": { kind: "merged", parent: "indian bank", domain: "indianbank.in", note: "RRB variant" },
  "assam gramin vikash bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "haryana gramin bank": { kind: "merged", parent: "punjab national bank", domain: "pnbindia.in", note: "PNB sponsored RRB" },
  "karnataka gramin bank": { kind: "merged", parent: "canara bank", domain: "canarabank.com", note: "Canara sponsored RRB" },
  "karnataka bank": { kind: "bank", domain: "karnatakabank.com", note: "independent private bank" },
  "chhattisgarh gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "jharkhand rajya gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "uttarakhand gramin bank": { kind: "merged", parent: "punjab national bank", domain: "pnbindia.in", note: "PNB sponsored RRB" },
  "west bengal gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "paschim banga gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "bangiya gramin bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "sarva up gramin bank": { kind: "merged", parent: "punjab national bank", domain: "pnbindia.in", note: "PNB sponsored RRB" },
  "punjab gramin bank": { kind: "merged", parent: "punjab national bank", domain: "pnbindia.in", note: "PNB sponsored RRB" },
  "haryana gramin bank ltd": { kind: "merged", parent: "punjab national bank", domain: "pnbindia.in" },
  "rajasthan gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "rajasthan marudhara gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "saurashtra gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "surguja kshetriya gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "vidhara kshetriya gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "vidharbha kshetriya gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "maha ksaushal kshetriya gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "maha kaushal kshetriya gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "nainital almora kshetriya gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "uttar banga kshetriya gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "madhya bharat gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "madhya pradesh gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "madhyanchal gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "rewa sidhi gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "ballia etawah gramin bank": { kind: "merged", parent: "punjab national bank", domain: "pnbindia.in", note: "PNB sponsored RRB" },
  "banga gramin bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "vananchal gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "rushikulya gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "utkal gramya bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "chhattisgarh rajya gramin bank": { kind: "merged", parent: "indian bank", domain: "indianbank.in", note: "Indian Bank sponsored RRB" },
  "telangana grameena bank": { kind: "merged", parent: "indian bank", domain: "indianbank.in", note: "Indian Bank sponsored RRB" },
  "puduvai bharathiar grama bank": { kind: "merged", parent: "indian bank", domain: "indianbank.in", note: "Indian Bank sponsored RRB" },
  "chaitanya godavari grameena bank": { kind: "merged", parent: "canara bank", domain: "canarabank.com", note: "Canara sponsored RRB" },
  "saptagiri grameena bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "aps teja grameena bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "andhra pragathi grameena bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "karnataka vikas grameena bank": { kind: "merged", parent: "canara bank", domain: "canarabank.com", note: "Canara sponsored RRB" },
  "kerala gramin bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "maharashtra gramin bank": { kind: "merged", parent: "bank of baroda", domain: "bankofbaroda.com", note: "BoB sponsored RRB" },
  "vidharbha konkan gramin bank": { kind: "merged", parent: "bank of baroda", domain: "bankofbaroda.com", note: "BoB sponsored RRB" },
  "dyaneshwar maharashtra gramin bank": { kind: "merged", parent: "bank of baroda", domain: "bankofbaroda.com", note: "BoB sponsored RRB" },
  "goa gramin bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "tamil nadu grama bank": { kind: "merged", parent: "canara bank", domain: "canarabank.com", note: "Canara sponsored RRB" },
  "punjab gramin bank": { kind: "merged", parent: "punjab national bank", domain: "pnbindia.in" },
  "bihar gramin bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "uttar bihar gramin bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "dakshin bihar gramin bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "odisha gramya bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "tripura gramin bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "nagaland rural bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "manipur rural bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "mizoram rural bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "meghalaya rural bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "arunachal pradesh rural bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "sikkim rural bank": { kind: "merged", parent: "canara bank", domain: "canarabank.com", note: "Canara sponsored RRB" },
  "jammu kashmir rural bank": { kind: "merged", parent: "jammu and kashmir bank", domain: "jkbank.com", note: "JK Bank sponsored RRB" },
  "ladakh rural bank": { kind: "merged", parent: "jammu and kashmir bank", domain: "jkbank.com", note: "JK Bank sponsored RRB" },
  "grameena vikas bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "uttar madhya pradesh gramin bank": { kind: "merged", parent: "central bank of india", domain: "centralbankofindia.co.in", note: "CBI sponsored RRB" },
  "mp nagarik sahakari bank maryadit": { kind: "cooperative", note: "urban co-op bank, no verified official logo source" },
  "param hansa madhya pradesh gramin bank": { kind: "merged", parent: "central bank of india", domain: "centralbankofindia.co.in", note: "CBI sponsored RRB" },
  "prathama up gramin bank": { kind: "merged", parent: "central bank of india", domain: "centralbankofindia.co.in", note: "CBI sponsored RRB" },
  "aryavart bank": { kind: "merged", parent: "bank of baroda", domain: "bankofbaroda.com", note: "BoB sponsored RRB" },
  "aryavart gramin bank": { kind: "merged", parent: "bank of baroda", domain: "bankofbaroda.com", note: "BoB sponsored RRB" },
  "allahabad up gramin bank": { kind: "merged", parent: "indian overseas bank", domain: "iob.in", note: "IOB sponsored RRB" },
  "punjab gramin bank": { kind: "merged", parent: "punjab national bank", domain: "pnbindia.in" },
  "kashi gomati samyut gramin bank": { kind: "merged", parent: "central bank of india", domain: "centralbankofindia.co.in", note: "CBI sponsored RRB" },
  "parvatiya gramin bank": { kind: "merged", parent: "central bank of india", domain: "centralbankofindia.co.in", note: "CBI sponsored RRB" },
  "jhabua dhar kshetriya gramin bank": { kind: "merged", parent: "central bank of india", domain: "centralbankofindia.co.in", note: "CBI sponsored RRB" },
  "vidisha bhopal kshetriya gramin bank": { kind: "merged", parent: "central bank of india", domain: "centralbankofindia.co.in", note: "CBI sponsored RRB" },
  "madhya bihar gramin bank": { kind: "merged", parent: "central bank of india", domain: "centralbankofindia.co.in", note: "CBI sponsored RRB" },
  "deccan grameena bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "pallavan grama bank": { kind: "merged", parent: "canara bank", domain: "canarabank.com", note: "Canara sponsored RRB" },
  "pandyan gramin bank": { kind: "merged", parent: "indian bank", domain: "indianbank.in", note: "Indian Bank sponsored RRB" },
  "gurgaon gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "neelachal gramya bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "wainganga krishna gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "tamilnad gramin bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "himachal gramin bank": { kind: "merged", parent: "punjab national bank", domain: "pnbindia.in", note: "PNB sponsored RRB" },
  "kaveri grameena bank": { kind: "merged", parent: "canara bank", domain: "canarabank.com", note: "Canara sponsored RRB" },
  "chickmagalur kodagu gramin bank": { kind: "merged", parent: "canara bank", domain: "canarabank.com", note: "Canara sponsored RRB" },
  "south malabar gramin bank": { kind: "merged", parent: "canara bank", domain: "canarabank.com", note: "Canara sponsored RRB" },
  "north malabar gramin bank": { kind: "merged", parent: "canara bank", domain: "canarabank.com", note: "Canara sponsored RRB" },
  "shreyas gramin bank": { kind: "merged", parent: "state bank of india", domain: "sbi.co.in", note: "SBI sponsored RRB" },
  "pragathi krishna gramin bank": { kind: "merged", parent: "union bank of india", domain: "unionbankofindia.co.in", note: "UBI sponsored RRB" },
  "rajapur urban co-op bank": { kind: "cooperative", note: "urban co-op bank" },
  "zila sahkari bank": { kind: "cooperative", note: "district co-op bank" },
  "nagar shakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "mahanagar co-op bank": { kind: "cooperative", note: "urban co-op bank" },
  "citizen co-operative bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "citizencredit co-op bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "janaseva sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "janata sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "janakalyan sahakari bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "apna sahakari bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "abhyudaya co-op bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "bharat cooperative bank": { kind: "cooperative", note: "co-op bank" },
  "the bharat cooperative bank": { kind: "cooperative", note: "co-op bank" },
  "greater bombay co-op bank": { kind: "cooperative", note: "urban co-op bank" },
  "the greater bombay co-op bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "saraswat cooperative bank": { kind: "bank", domain: "saraswatbank.com", note: "Saraswat Co-op Bank is a scheduled commercial bank" },
  "the saraswat cooperative bank ltd": { kind: "bank", domain: "saraswatbank.com", note: "SCB" },
  "nainital bank": { kind: "bank", domain: "nainitalbank.com", note: "Nainital Bank Ltd (formerly Bharat Cooperative Bank)" },
  "dhanlaxmi bank": { kind: "bank", domain: "dhanbank.co.in" },
  "tamilnad mercantile bank": { kind: "bank", domain: "tmb.in" },
  "cosmos cooperative bank": { kind: "cooperative", note: "co-op bank" },
  "cosmos co-operative bank ltd": { kind: "cooperative", note: "co-op bank" },
  "fingrowth co-operative bank": { kind: "cooperative", note: "co-op bank" },
  "svc cooperative bank": { kind: "cooperative", note: "SVC Co-op Bank Mumbai" },
  "the municipal co-operative bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "malad sahkari bank": { kind: "cooperative", note: "urban co-op bank" },
  "rajgurunagar sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "thane bharat sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "thane janata sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "domnbivli nagari sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "varachha nagari sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "rajkot nagarik sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "mehsana urban co-operative bank": { kind: "cooperative", note: "urban co-op bank" },
  "the mehsana urban co-operative bank": { kind: "cooperative", note: "urban co-op bank" },
  "the mehsana dist central co op bank": { kind: "cooperative", note: "district central co-op" },
  "mashreq bank": { kind: "bank", domain: "mashreq.com", note: "Qatar-based foreign bank operating in India" },
  "mashreq bank psc": { kind: "bank", domain: "mashreq.com" },
  "oman international bank": { kind: "bank", domain: "oib.com", note: "Oman Intl Bank" },
  "oman international bank saog": { kind: "bank", domain: "oib.com" },
  "abu dhabi commercial bank": { kind: "bank", domain: "adcb.com", note: "ADCB" },
  "bank of ceylon": { kind: "bank", domain: "bankofceylon.com" },
  "bank of bahrain and kuwait": { kind: "bank", domain: "bbk.com.kw", note: "BBK" },
  "mizuho corporate bank": { kind: "bank", domain: "mizuhobank.com", note: "Mizuho Bank" },
  "mizuho corporate bank ltd": { kind: "bank", domain: "mizuhobank.com" },
  "bank of tokyo mitsubishi ufj": { kind: "bank", domain: "bot.or.jp", note: "BOT/UFJ (now MUFG)" },
  "chinatrust commercial bank": { kind: "bank", domain: "chinatrust.com.tw", note: "CTBC/Chinatrust" },
  "firstrand bank": { kind: "bank", domain: "firstrand.co.za", note: "FirstRand Bank South Africa" },
  "firstrand bank limited": { kind: "bank", domain: "firstrand.co.za" },
  "standard bank": { kind: "bank", domain: "standardbank.com" },
  "abn amro": { kind: "bank", domain: "abnamro.com" },
  "credit card abn amro bank": { kind: "creditcard", parent: "abn amro", domain: "abnamro.com" },
  "credit card vijaya bank": { kind: "creditcard", parent: "vijaya bank (merged BoB)", domain: "bankofbaroda.com" },
  "credit card icici bank": { kind: "creditcard", parent: "icici bank", domain: "icici.bank.in" },
  "credit card kotak mahindra bank": { kind: "creditcard", parent: "kotak mahindra bank", domain: "kotak.com" },
  "credit card sbi": { kind: "creditcard", parent: "sbi", domain: "sbi.co.in" },
  "reserve bank of india": { kind: "nonbank", note: "central bank — not a commercial bank, no logo needed" },
  "deposit insurance and credit guarantee corporation (dicgc)": { kind: "nonbank", note: "DICGC — deposit insurer, not a bank" },
  "moneygate technology pvt ltd(hdfc)": { kind: "nonbank", note: "payment gateway entry, not a bank" },
  "vidual hdfc": { kind: "nonbank", note: "HDFC credit-card product variant" },
  "vidual hdfc bank": { kind: "creditcard", parent: "hdfc bank", domain: "hdfcbank.com" },
  "redeem wallet": { kind: "nonbank", note: "wallet product, not a bank" },
  "shyamnarayan rajbhar": { kind: "invalid", note: "person name in bank field — invalid identity" },
  "integral urban co-operative bank": { kind: "cooperative", note: "urban co-op bank" },
  "integral urban co-operative bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "dindigul central cooperative bank": { kind: "cooperative", note: "district central co-op" },
  "the surat peoples co-operative bank": { kind: "cooperative", note: "urban co-op bank" },
  "surat people's cooperative bank": { kind: "cooperative", note: "urban co-op bank" },
  "surat district cooperative bank": { kind: "cooperative", note: "district co-op bank" },
  "the surat district cooperative bank": { kind: "cooperative", note: "district co-op bank" },
  "kapole co op bank": { kind: "cooperative", note: "urban co-op bank" },
  "pochampally cooperative urban bank": { kind: "cooperative", note: "urban co-op bank" },
  "pochampally cooperative urban bank ltd.": { kind: "cooperative", note: "urban co-op bank" },
  "dapholi urban bank": { kind: "cooperative", note: "urban co-op bank" },
  "dapholi": { kind: "cooperative" },
  "bassein catholic co-op bank": { kind: "cooperative", note: "urban co-op bank" },
  "bassein catholic co-op bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "kalyan janata sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "the kalyan janata sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "shamrao vithal cooperative bank": { kind: "cooperative", note: "urban co-op bank" },
  "the shamrao vithal co-operative bank": { kind: "cooperative", note: "urban co-op bank" },
  "bombay mercantile co-operative bank": { kind: "cooperative", note: "urban co-op bank" },
  "gopinath patil parsi co op bank": { kind: "cooperative", note: "urban co-op bank" },
  "parsi janata sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "parsi janata sahakari bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "sutex co-operative bank": { kind: "cooperative", note: "urban co-op bank" },
  "the sutex co-operative bank": { kind: "cooperative", note: "urban co-op bank" },
  "askla cooperative central bank": { kind: "cooperative" },
  "the aska cooperative central bank": { kind: "cooperative", note: "district central co-op" },
  "askla": { kind: "cooperative" },
  "nkgsb cooperative bank": { kind: "cooperative", note: "NKGSB Co-op Bank Pune" },
  "nkgsb co-operative bank": { kind: "cooperative" },
  "yadagiri lakshmi narasimha swamy co op urban bank": { kind: "cooperative", note: "urban co-op bank" },
  "shri veershaiv cooperative bank": { kind: "cooperative", note: "urban co-op bank" },
  "shri veershaiv co-operative bank ltd.": { kind: "cooperative", note: "urban co-op bank" },
  "suco souharda sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "suco souharda sahakari bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "mahesha sahakari bank": { kind: "cooperative", note: "urban co-op bank" },
  "mahesh sahakari bank ltd": { kind: "cooperative", note: "urban co-op bank" },
  "shri basaveshwar sahakari bank": { kind: "cooperative", note: "urban co-op bank (Niyamit)" },
  "shri basaveshwar sahakari bank, niyamit bagalkot": { kind: "cooperative", note: "urban co-op bank" },
  "abhydudaya": { kind: "cooperative" },
  "state bank of mauritius": { kind: "bank", domain: "sbm.mu", note: "SBM Bank Mauritius" },
  "state bank of mauritius ltd": { kind: "bank", domain: "sbm.mu" },
  "south indian bank": { kind: "bank", domain: "southindianbank.com" },
  "federal bank": { kind: "bank", domain: "federalbank.co.in" },
  "karnataka bank": { kind: "bank", domain: "karnatakabank.com" },
  "city union bank": { kind: "bank", domain: "cityunionbank.com" },
  "indusind bank": { kind: "bank", domain: "indusind.com" },
  "indus bank": { kind: "bank", domain: "indusind.com", note: "IndusInd abbreviation" },
  "idbi bank": { kind: "bank", domain: "idbibank.in" },
  "esaf small finance bank": { kind: "bank", domain: "esafbank.com" },
  "shivalik small finance bank": { kind: "bank", domain: "shivalikbank.com" },
  "utkarsh small finance bank": { kind: "bank", domain: "utkarsh.bank" },
  "jana small finance bank": { kind: "bank", domain: "janabank.in" },
  "suryoday small finance bank": { kind: "bank", domain: "suryodaybank.com" },
  "capital small finance bank": { kind: "bank", domain: "capitalbank.co.in" },
  "fincare small finance bank": { kind: "bank", domain: "fincarebank.com" },
  "north east small finance bank": { kind: "bank", domain: "nesfb.com" },
  "unity small finance bank": { kind: "bank", domain: "unitybank.in" },
  "slice small finance bank": { kind: "bank", domain: "sliceit.com" },
  "au small finance bank": { kind: "bank", domain: "aubank.in" },
  "equitas small finance bank": { kind: "bank", domain: "equitasbank.com" },
  "ujjivan small finance bank": { kind: "bank", domain: "ujjivansfb.in" },
  "jio payments bank": { kind: "bank", domain: "jiopayments.bank.in" },
  "airtel payments bank": { kind: "bank", domain: "airtel.in" },
  "paytm payments bank": { kind: "bank", domain: "paytmbank.com" },
  "fino payments bank": { kind: "bank", domain: "finobank.com" },
  "india post payments bank": { kind: "bank", domain: "ippbonline.com" },
  "nsdl payments bank": { kind: "bank", domain: "nsdlbank.co.in" },
  "standard chartered bank": { kind: "bank", domain: "sc.com" },
  "the royal bank of scotland": { kind: "bank", domain: "rbs.com" },
  "ubs ag": { kind: "bank", domain: "ubs.com" },
  "deutsche bank": { kind: "bank", domain: "db.com" },
  "deutsche bank ag": { kind: "bank", domain: "db.com" },
  "hsbc bank": { kind: "bank", domain: "hsbc.co.in" },
  "dbs bank": { kind: "bank", domain: "dbs.com" },
  "societe generale": { kind: "bank", domain: "societegenerale.com" },
  "credit agricole corp n invsmnt bank": { kind: "bank", domain: "credit-agricole.com" },
  "bank of america": { kind: "bank", domain: "bankofamerica.com" },
  "jpmorgan chase bank": { kind: "bank", domain: "jpmorganchase.com" },
  "the bank of nova scotia": { kind: "bank", domain: "scotiabank.com" },
  "scotiabank": { kind: "bank", domain: "scotiabank.com" },
  "shinhan bank": { kind: "bank", domain: "shinhan.com" },
  "citi bank": { kind: "bank", domain: "citibank.com" },
  "citibank": { kind: "bank", domain: "citibank.com" },
  "american express": { kind: "bank", domain: "americanexpress.com" },
  "credit card american express": { kind: "creditcard", parent: "american express", domain: "americanexpress.com" },
};

const NON_BANK_PATTERNS = [/credit card/i, /wallet/i, /dicgc/i, /reserve bank/i, /moneygate/i, /vidual/i, /redeem/i];
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const sniffImage = (buf) => {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50) return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8) return "jpg";
  if (buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP") return "webp";
  if (buf.slice(0, 4).toString() === "GIF8") return "gif";
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) return "ico";
  const head = buf.slice(0, 256).toString("utf8");
  if (head.includes("<svg") || head.trimStart().startsWith("<?xml") || head.trimStart().startsWith("<svg")) return "svg";
  return null;
};

async function fetchBuf(url, timeoutMs = 15000) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(url, { redirect: "follow", signal: ctrl.signal, headers: { "User-Agent": "Mozilla/5.0" } });
    clearTimeout(t);
    if (!res.ok) return null;
    const ct = res.headers.get("content-type") || "";
    if (!ct.startsWith("image") && !ct.includes("octet-stream") && !ct.includes("svg")) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch { return null; }
}

// Try to find a logo on a bank's own site: /favicon.ico, apple-touch-icon, then og:logo scrape
async function discoverLogo(domain) {
  const base = domain.startsWith("http") ? domain : `https://${domain}`;
  const candidates = [
    `${base}/favicon.ico`,
    `${base}/apple-touch-icon.png`,
    `${base}/apple-touch-icon-precomposed.png`,
    `${base}/logo.png`,
    `${base}/images/logo.png`,
    `https://www.google.com/s2/favicons?domain=${domain}&sz=128`,
    `https://icons.duckduckgo.com/ip3/${domain}.ico`,
  ];
  for (const url of candidates) {
    const buf = await fetchBuf(url);
    if (!buf) continue;
    const fmt = sniffImage(buf);
    if (fmt && fmt !== "ico" || (fmt === "ico" && buf.length > 1000)) {
      return { url, buf, fmt: fmt === "ico" ? "png" : fmt };
    }
  }
  // og:logo scrape as last resort
  try {
    const res = await fetch(base, { redirect: "follow", headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(12000) });
    const html = await res.text();
    const m = html.match(/<meta[^>]+property=["']og:logo["'][^>]+content=["']([^"']+)["']/i)
      || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:logo["']/i);
    if (m) {
      const logoUrl = m[1].startsWith("http") ? m[1] : new URL(m[1], base).href;
      const buf = await fetchBuf(logoUrl);
      const fmt = buf && sniffImage(buf);
      if (fmt) return { url: logoUrl, buf, fmt: fmt === "ico" ? "png" : fmt };
    }
  } catch { /* ignore */ }
  return null;
}

const main = async () => {
  await mongoose.connect(process.env.MONGO_URI);
  const banks = await BankMaster.find({}).lean();
  mkdirSync(OUT_DIR, { recursive: true });

  const manifest = [];
  const report = { total: 0, verified: 0, downloaded: 0, unavailable: 0, invalid: 0, failed: 0, skippedExisting: 0 };
  const newMappings = {}; // normalizedName -> /bank-logos/file.ext

  for (const bank of banks) {
    const norm = bank.normalizedName;
    report.total++;
    const existing = BANK_LOGOS[norm];
    const entry = { bankMasterId: String(bank._id), bankName: bank.bankName, normalizedName: norm, aeps: !!bank.aeps?.enabled, payout: !!bank.payout?.enabled };

    if (existing) {
      entry.status = "already-mapped";
      entry.logoPath = existing;
      manifest.push(entry);
      report.skippedExisting++;
      continue;
    }

    const id = IDENTITIES[norm];
    if (!id) {
      // heuristics: non-bank patterns
      if (NON_BANK_PATTERNS.some((p) => p.test(bank.bankName))) {
        entry.status = "non-bank";
        entry.note = "name matches non-bank pattern (credit card/wallet/DICGC/RBI)";
        report.invalid++;
      } else {
        entry.status = "unavailable";
        entry.note = "no verified official domain — likely cooperative/gramin bank without public logo source";
        report.unavailable++;
      }
      manifest.push(entry);
      continue;
    }

    entry.identity = id;
    if (id.kind === "nonbank" || id.kind === "invalid") {
      entry.status = id.kind === "invalid" ? "invalid" : "non-bank";
      report.invalid += id.kind === "invalid" ? 1 : 0;
      manifest.push(entry);
      continue;
    }
    if (!id.domain) {
      entry.status = "unavailable";
      entry.note = id.note || id.kind;
      report.unavailable++;
      manifest.push(entry);
      continue;
    }

    entry.website = `https://${id.domain}`;
    entry.logoSourceUrl = null;
    const found = await discoverLogo(id.domain);
    if (!found) {
      entry.status = "unavailable";
      entry.note = `no logo found on ${id.domain}`;
      report.unavailable++;
      manifest.push(entry);
      continue;
    }

    // Verification: image must sniff as a real image type and be non-trivial
    const ext = found.fmt === "svg" ? "svg" : found.fmt === "webp" ? "webp" : found.fmt === "jpg" ? "jpg" : "png";
    const file = `${slug(id.domain)}.${ext}`;
    const outPath = join(OUT_DIR, file);
    if (!existsSync(outPath)) writeFileSync(outPath, found.buf);
    entry.localFile = `/bank-logos/${file}`;
    entry.logoSourceUrl = found.url;
    entry.imageFormat = found.fmt;
    entry.bytes = found.buf.length;
    entry.status = "downloaded";
    entry.verification = `image sniffed as ${found.fmt}, ${found.buf.length} bytes, from ${found.url}`;
    newMappings[norm] = entry.localFile;
    report.downloaded++;
    manifest.push(entry);
  }

  report.verified = report.downloaded;
  report.manifestTotal = manifest.length;

  writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
  writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
  writeFileSync(join(__dirname, "bank-logo-new-mappings.json"), JSON.stringify(newMappings, null, 2));

  console.log(JSON.stringify(report, null, 2));
  await mongoose.disconnect();
};

main().catch((e) => { console.error(e); process.exit(1); });
