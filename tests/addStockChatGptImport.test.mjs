import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const app = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
const adapter = await readFile(new URL("../src/lib/externalAnalysisAdapter.ts", import.meta.url), "utf8");
const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
const types = await readFile(new URL("../src/types.ts", import.meta.url), "utf8");

assert.match(app, /نسخ برومبت التحليل \+ JSON/);
assert.match(app, /لصق من الحافظة/);
assert.match(app, /تعبئة الحقول من JSON/);
assert.match(app, /importInvestmentLibraryExternalAnalysis\(draft, analysisJson/);
assert.match(app, /setDraft\(result\.stock\)/);
assert.match(app, /تمت تعبئة حقول/);
assert.match(app, /فكرة الشركة/);
assert.match(app, /أنشطة الشركة/);
assert.match(app, /قرار ChatGPT/);
assert.match(app, /decisionForStock\(draft\)/);

assert.match(adapter, /sector: text\(report\.company\?\.sector\)/);
assert.match(adapter, /businessSummary: text\(report\.companyProfile\?\.summary\)/);
assert.match(adapter, /companyActivitiesText\(report\.companyProfile\?\.activities\)/);
assert.match(adapter, /typeof item === "string" \? item\.trim\(\)/);

assert.match(types, /businessSummary\?: string/);
assert.match(types, /companyActivities\?: string/);
assert.match(styles, /\.chatgpt-import-panel/);
assert.match(styles, /\.analysis-json-input/);
assert.match(styles, /\.form-section/);

console.log("Add Stock ChatGPT JSON import UI tests passed");
