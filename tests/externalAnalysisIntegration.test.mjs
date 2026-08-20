import assert from "node:assert/strict";
import { buildFullAnalysisPrompt, buildNewEarningsAnalysisPrompt } from "../src/externalAnalysis/chatgptContract.js";
import { parseExternalAnalysisInput } from "../src/externalAnalysis/parser.js";
import { validateExternalAnalysisReport } from "../src/externalAnalysis/externalAnalysisSchemaValidator.js";
import { analyzeExternalAnalysisCompletion, buildMissingRequirementsPrompt } from "../src/externalAnalysis/missingFields.js";
import { parseExternalAnalysisSupplement } from "../src/externalAnalysis/supplementParser.js";
import { validateExternalAnalysisSupplement } from "../src/externalAnalysis/supplementValidator.js";
import { mergeExternalAnalysisSupplement } from "../src/externalAnalysis/supplementMerge.js";
import { buildQuarterlyEarningsLitePrompt } from "../src/externalAnalysis/quarterlyEarningsLite.js";

const baseReport = {
  schemaVersion: "external-analysis-report/v2",
  analysisOrigin: "external_chatgpt",
  id: "NVDA-2026-08-20-test",
  analysisDate: "2026-08-20",
  reportPeriod: "Q2 2026",
  source: "ChatGPT",
  company: { name: "NVIDIA Corporation", ticker: "NVDA", currency: "USD" },
  fairValueSummary: {
    currentPrice: 180,
    fairValueLow: 220,
    fairValueBase: 280,
    fairValueHigh: 340,
    probabilityWeightedFairValue: 282
  },
  scores: { quality: 9, growth: 9, valuation: 7, risk: 4, moat: 9, management: 8 },
  thesis: { shortSummary: "طلب مراكز البيانات يدعم نمو NVIDIA.", fullSummary: null },
  risks: [{ title: "دورية الإنفاق", explanation: "قد تتغير وتيرة إنفاق مراكز البيانات." }],
  guidance: [{ topic: "Revenue", direction: "raised", interpretation: "الإدارة رفعت التوجيه." }],
  companySpecificKpis: [{ name: "Data Center Revenue", actualDisplay: "$40B", trend: "improving" }],
  decision: {
    action: "BUY",
    confidence: 82,
    rationale: ["القيمة أعلى من السعر الحالي بهامش أمان واضح."]
  },
  priceTargetRequirements: {
    requirementSetId: "NVDA-Q3-2026",
    currentJustifiedValue: 280,
    targetValue: 340,
    targetScenario: "Very Optimistic",
    previousQuarter: "Q2 2026",
    targetQuarter: "Q3 2026",
    earningsPeriod: "Q3 2026",
    requirements: [
      {
        id: "dc-revenue",
        name: "Data Center Revenue",
        metric: "data_center_revenue",
        previousValue: 40,
        requiredValue: 45,
        unit: "USD billions",
        weight: 60,
        status: "NOT_REPORTED",
        whyItMatters: "أهم محرك للنمو."
      }
    ],
    requirementsAssessment: {
      weightedAchievement: 100,
      passedCount: 1,
      failedCount: 0,
      exceededCount: 0,
      overallStatus: "PASSED",
      summary: "استيفاء كامل كما ورد من ChatGPT."
    }
  }
};

const prompt = buildFullAnalysisPrompt({ tickerHint: "NVDA" });
assert.match(prompt, /رمز السهم المطلوب: NVDA/);
assert.match(prompt, /fair-value-analysis\/v2/);

const parsed = await parseExternalAnalysisInput(JSON.stringify(baseReport));
assert.equal(parsed.usedAi, false);
assert.equal(parsed.report.company.ticker, "NVDA");

const validation = validateExternalAnalysisReport(parsed.report);
assert.equal(validation.valid, true, JSON.stringify(validation.errors, null, 2));

const missingReport = {
  ...parsed.report,
  thesis: { shortSummary: "", fullSummary: null }
};
const completion = analyzeExternalAnalysisCompletion(missingReport);
assert.ok(completion.missingRequiredPaths.includes("thesis.shortSummary"));
const missingPrompt = buildMissingRequirementsPrompt(missingReport, completion);
assert.match(missingPrompt.text, /external-analysis-supplement\/v1/);

const supplementText = JSON.stringify({
  schemaVersion: "external-analysis-supplement/v1",
  ticker: "NVDA",
  targetAnalysisId: missingReport.id,
  fields: {
    "thesis.shortSummary": "استكمال ناقص فقط من ChatGPT."
  }
});
const supplement = await parseExternalAnalysisSupplement(supplementText, { existingReport: missingReport });
const supplementValidation = validateExternalAnalysisSupplement(supplement.supplement, missingReport);
assert.equal(supplementValidation.valid, true, JSON.stringify(supplementValidation.errors, null, 2));
const merged = mergeExternalAnalysisSupplement(missingReport, supplement.supplement);
assert.equal(merged.conflicts.length, 0);
assert.equal(merged.report.thesis.shortSummary, "استكمال ناقص فقط من ChatGPT.");
assert.equal(merged.report.fairValueSummary.fairValueBase, 280);

const newEarningsPrompt = buildNewEarningsAnalysisPrompt(parsed.report);
assert.match(newEarningsPrompt, /dc-revenue/);
assert.match(newEarningsPrompt, /previousRequirementsEvaluation/);

const quarterPrompt = buildQuarterlyEarningsLitePrompt(parsed.report, { quarter: 3, year: 2026 });
assert.match(quarterPrompt, /quarterly-earnings-lite\/v1/);
assert.match(quarterPrompt, /Q3 2026/);

await assert.rejects(
  () => parseExternalAnalysisInput(JSON.stringify({
    schemaVersion: "quarterly-earnings-lite/v1",
    ticker: "MSFT",
    quarter: "Q3",
    year: 2026,
    reportDate: "2026-08-20",
    summary: "Wrong ticker",
    metrics: {},
    requirements: []
  }), { currentReport: parsed.report }),
  /Ticker mismatch/
);

console.log("external analysis integration tests passed");
