import { Stock } from "../types";
import { buildFullAnalysisPrompt, buildNewEarningsAnalysisPrompt } from "../externalAnalysis/chatgptContract.js";
import { parseExternalAnalysisInput } from "../externalAnalysis/parser.js";
import { buildMissingRequirementsPrompt } from "../externalAnalysis/missingFields.js";
import { parseExternalAnalysisSupplement } from "../externalAnalysis/supplementParser.js";
import { validateExternalAnalysisSupplement } from "../externalAnalysis/supplementValidator.js";
import { mergeExternalAnalysisSupplement } from "../externalAnalysis/supplementMerge.js";
import { validateExternalAnalysisReport } from "../externalAnalysis/externalAnalysisSchemaValidator.js";
import {
  attachRequirementSetIdentityToReport,
  applyHistoricalRequirementLifecycle,
  prepareHistoricalRequirementEvaluation
} from "../externalAnalysis/historicalRequirements.js";
import { buildQuarterlyEarningsLitePrompt } from "../externalAnalysis/quarterlyEarningsLite.js";
import { saveExternalAnalysis } from "../externalAnalysis/storage.js";

type ExternalReport = Record<string, any>;
type ExternalCollection = Record<string, ExternalReport[]>;

export type ExternalAnalysisImportKind = "full" | "new_earnings" | "quarterly_lite" | "supplement";

export interface ExternalAnalysisResult {
  stock: Stock;
  report: ExternalReport;
  validation: { valid: boolean; errors: Array<{ field?: string; message?: string }>; warnings: Array<{ field?: string; message?: string }> };
  parserSource: string;
  kind: ExternalAnalysisImportKind;
  summary: string;
}

export function buildInvestmentLibraryFullPrompt(stock: Stock) {
  return buildFullAnalysisPrompt({ tickerHint: stock.ticker });
}

export function buildInvestmentLibraryNewEarningsPrompt(stock: Stock) {
  const report = latestExternalReport(stock);
  if (!report) throw new Error("No saved external analysis report exists for this stock.");
  return buildNewEarningsAnalysisPrompt(report);
}

export function buildInvestmentLibraryMissingPrompt(stock: Stock) {
  const report = latestExternalReport(stock);
  if (!report) throw new Error("No saved external analysis report exists for this stock.");
  const prompt = buildMissingRequirementsPrompt(report);
  if (!prompt?.text) throw new Error(prompt?.message || "No missing fields were found.");
  return prompt.text;
}

export function buildInvestmentLibraryQuarterPrompt(
  stock: Stock,
  options: { quarter: number; year: number; earningsText?: string }
) {
  const report = latestExternalReport(stock);
  if (!report) throw new Error("No saved external analysis report exists for this stock.");
  return buildQuarterlyEarningsLitePrompt(report, options);
}

export async function importInvestmentLibraryExternalAnalysis(
  stock: Stock,
  rawText: string,
  options: { kind?: Exclude<ExternalAnalysisImportKind, "supplement">; now?: Date } = {}
): Promise<ExternalAnalysisResult> {
  const now = options.now || new Date();
  const currentReport = latestExternalReport(stock);
  const parsed = await parseExternalAnalysisInput(rawText, { currentReport, now } as any);
  const initialReport = parsed.report as ExternalReport;
  assertTickerMatches(stock, initialReport);

  const currentRequirements = stock.externalAnalysis?.historicalRequirementSets || {};
  const prepared = prepareHistoricalRequirementEvaluation(initialReport, currentRequirements);
  const reportWithRequirements = attachRequirementSetIdentityToReport(prepared.report, now);
  const validation = validateExternalAnalysisReport(reportWithRequirements);
  if (!validation.valid) throw validationError("External analysis validation failed.", validation);

  const currentCollection = stockExternalCollection(stock);
  const saved = saveExternalAnalysis(currentCollection, reportWithRequirements, { now });
  const nextRequirements = applyHistoricalRequirementLifecycle(
    currentRequirements,
    saved.report || reportWithRequirements,
    prepared.match,
    now
  );
  const updatedStock = applyExternalReportToStock(stock, saved.report || reportWithRequirements, nextRequirements, {
    action: options.kind || inferImportKind(saved.report || reportWithRequirements),
    summary: previewSummary(saved.report || reportWithRequirements)
  });

  return {
    stock: updatedStock,
    report: saved.report || reportWithRequirements,
    validation,
    parserSource: parsed.parserSource || "Local JSON Parser",
    kind: options.kind || inferImportKind(saved.report || reportWithRequirements),
    summary: previewSummary(saved.report || reportWithRequirements)
  };
}

export async function importInvestmentLibrarySupplement(
  stock: Stock,
  rawText: string,
  options: { now?: Date } = {}
): Promise<ExternalAnalysisResult & { conflicts: unknown[]; appliedFields: unknown[] }> {
  const now = options.now || new Date();
  const currentReport = latestExternalReport(stock);
  if (!currentReport) throw new Error("No saved external analysis report exists for this stock.");

  const parsed = await parseExternalAnalysisSupplement(rawText, { existingReport: currentReport, now } as any);
  const supplementValidation = validateExternalAnalysisSupplement(parsed.supplement, currentReport);
  if (!supplementValidation.valid) throw validationError("Supplement validation failed.", supplementValidation);

  const merged = mergeExternalAnalysisSupplement(currentReport, parsed.supplement, { now });
  if (merged.conflicts?.length) {
    const fields = merged.conflicts.map((conflict: any) => conflict.path).join(", ");
    throw new Error(`Supplement has conflicts and was not saved. Conflicting fields: ${fields}`);
  }
  if (!merged.validation.valid) throw validationError("Merged report validation failed.", merged.validation);

  const currentRequirements = stock.externalAnalysis?.historicalRequirementSets || {};
  const currentCollection = removeReportFromCollection(stockExternalCollection(stock), currentReport.id);
  const saved = saveExternalAnalysis(currentCollection, merged.report, { allowDuplicate: true, now });
  const updatedStock = applyExternalReportToStock(stock, saved.report || merged.report, currentRequirements, {
    action: "supplement",
    summary: merged.summary?.messageEn || "Supplement merged into missing fields."
  });

  return {
    stock: updatedStock,
    report: saved.report || merged.report,
    validation: merged.validation,
    parserSource: parsed.parserSource || "Local Supplement JSON Parser",
    kind: "supplement",
    summary: merged.summary?.messageEn || "Supplement merged into missing fields.",
    conflicts: merged.conflicts || [],
    appliedFields: merged.appliedFields || []
  };
}

export function latestExternalReport(stock: Stock): ExternalReport | null {
  const reports = stock.externalAnalysis?.reports;
  return Array.isArray(reports) && reports.length ? (reports[0] as ExternalReport) : null;
}

export function externalAnalysisPreview(result: ExternalAnalysisResult) {
  const errors = result.validation.errors || [];
  const warnings = result.validation.warnings || [];
  return [
    `Source: ${result.parserSource}`,
    `Flow: ${result.kind}`,
    result.summary,
    `Errors: ${errors.length}`,
    `Warnings: ${warnings.length}`,
    "",
    "Save this report to Investment Library history?"
  ].join("\n");
}

function applyExternalReportToStock(
  stock: Stock,
  report: ExternalReport,
  historicalRequirementSets: Record<string, unknown[]>,
  audit: { action: string; summary: string }
): Stock {
  const ticker = normalizeTicker(report.company?.ticker || stock.ticker);
  const reports = (stockExternalCollection(stock)[ticker] || [report]).filter(Boolean);
  const nowIso = new Date().toISOString();
  const next = {
    ...stock,
    ticker,
    companyName: text(report.company?.name) || stock.companyName,
    sector: text(report.company?.sector) || stock.sector,
    industry: text(report.company?.industry) || stock.industry,
    lastPrice: numberOr(stock.lastPrice, report.fairValueSummary?.currentPrice),
    priceUpdatedAt: report.analysisDate || stock.priceUpdatedAt,
    morningstarFairValue: numberOr(stock.morningstarFairValue, report.fairValueSummary?.fairValueBase),
    valuationSource: "My Estimate" as const,
    bearPrice: numberOr(stock.bearPrice, report.fairValueSummary?.fairValueLow),
    neutralPrice: numberOr(stock.neutralPrice, report.fairValueSummary?.fairValueBase),
    bullishPrice: numberOr(stock.bullishPrice, report.fairValueSummary?.fairValueHigh),
    decision: mapExternalDecision(report.decision?.action),
    conviction: mapExternalConviction(report.decision?.confidence),
    risk: mapExternalRisk(report.scores?.risk),
    thesis: text(report.thesis?.shortSummary || report.thesis?.fullSummary) || stock.thesis,
    businessSummary: text(report.companyProfile?.summary) || stock.businessSummary || "",
    businessModel: text(report.companyProfile?.businessModel) || stock.businessModel || "",
    companyActivities: companyActivitiesText(report.companyProfile?.activities) || stock.companyActivities || "",
    companyCustomers: text(report.companyProfile?.customers) || stock.companyCustomers || "",
    whyItCanWin: joinItems(report.quality?.strengths, ["title", "explanation"]) || stock.whyItCanWin,
    competitiveAdvantage: text(report.moat?.summary || report.quality?.moat || report.quality?.competitiveAdvantage) || stock.competitiveAdvantage,
    growthDrivers: joinItems(report.companyProfile?.mainGrowthDrivers, ["title", "description"]) || stock.growthDrivers,
    keyRisks: joinItems(report.risks, ["title", "explanation"]) || stock.keyRisks,
    bearCase: scenarioText(report.scenarios?.conservative || report.scenarios?.bear) || stock.bearCase,
    bullCase: scenarioText(report.scenarios?.optimistic || report.scenarios?.bull || report.scenarios?.exceptional) || stock.bullCase,
    notes: text(report.decision?.rationale?.join?.("\n") || report.decision?.reasoning || report.summary) || stock.notes,
    positiveCatalysts: joinItems(report.catalysts, ["title", "explanation"], "positive") || stock.positiveCatalysts,
    negativeCatalysts: joinItems(report.quality?.weaknesses, ["title", "explanation"]) || stock.negativeCatalysts,
    entryPlan: joinItems(report.decision?.upgradeTriggers, ["title", "explanation"]) || stock.entryPlan,
    exitTrigger: joinItems(report.decision?.downgradeTriggers, ["title", "explanation"]) || stock.exitTrigger,
    upcomingEarnings: text(report.reportPeriod) || stock.upcomingEarnings,
    macroRisks: joinItems(report.risks, ["macroRisk", "monitoringIndicator"]) || stock.macroRisks,
    industryNews: joinItems(report.sources, ["title", "sourceName", "url"]) || stock.industryNews,
    scores: mapScores(stock, report),
    externalAnalysis: {
      reports,
      historicalRequirementSets,
      latestReportId: report.id || null,
      auditTrail: [
        {
          id: crypto.randomUUID(),
          date: nowIso,
          action: audit.action,
          summary: audit.summary
        },
        ...(stock.externalAnalysis?.auditTrail || [])
      ]
    },
    journal: [
      {
        id: crypto.randomUUID(),
        date: nowIso.slice(0, 10),
        title: "Imported ChatGPT external analysis",
        reason: audit.summary
      },
      ...stock.journal
    ],
    lastUpdated: nowIso.slice(0, 10)
  };
  return next;
}

function stockExternalCollection(stock: Stock): ExternalCollection {
  const ticker = normalizeTicker(stock.ticker);
  return {
    [ticker]: Array.isArray(stock.externalAnalysis?.reports) ? (stock.externalAnalysis?.reports as ExternalReport[]) : []
  };
}

function removeReportFromCollection(collection: ExternalCollection, reportId: string | null | undefined) {
  if (!reportId) return collection;
  return Object.fromEntries(
    Object.entries(collection).map(([ticker, reports]) => [ticker, reports.filter((report) => report.id !== reportId)])
  );
}

function assertTickerMatches(stock: Stock, report: ExternalReport) {
  const expected = normalizeTicker(stock.ticker);
  const incoming = normalizeTicker(report.company?.ticker);
  if (expected && incoming && expected !== incoming) {
    throw new Error(`Ticker mismatch. Expected ${expected}, received ${incoming}.`);
  }
}

function validationError(message: string, validation: any) {
  const details = (validation.errors || []).map((error: any) => `${error.field || "field"}: ${error.message || error}`).join("\n");
  return new Error(`${message}\n${details}`);
}

function inferImportKind(report: ExternalReport): ExternalAnalysisImportKind {
  if (report.previousRequirementsEvaluation) return "new_earnings";
  if (report.reportPeriod && /Q[1-4]\s+\d{4}/i.test(String(report.reportPeriod))) return "quarterly_lite";
  return "full";
}

function previewSummary(report: ExternalReport) {
  const ticker = normalizeTicker(report.company?.ticker);
  const fairValue = report.fairValueSummary?.fairValueBase;
  const action = report.decision?.action;
  const period = report.reportPeriod || report.analysisDate || "current report";
  return `${ticker} ${period}: ${action || "decision saved"} at fair value ${fairValue ?? "n/a"}.`;
}

function normalizeTicker(value: unknown) {
  return String(value || "").trim().toUpperCase();
}

function text(value: unknown) {
  if (Array.isArray(value)) return value.filter(Boolean).join("\n");
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function numberOr(current: number, incoming: unknown) {
  return Number.isFinite(incoming) && Number(incoming) > 0 ? Number(incoming) : current;
}

function joinItems(items: unknown, keys: string[], filterType?: string) {
  if (!Array.isArray(items)) return "";
  return items
    .filter((item: any) => !filterType || item?.type === filterType || item?.impact === filterType)
    .map((item: any) => typeof item === "string" ? item.trim() : keys.map((key) => item?.[key]).filter(Boolean).join(" - "))
    .filter(Boolean)
    .join("\n");
}

function companyActivitiesText(items: unknown) {
  if (!Array.isArray(items)) return "";
  return items
    .map((item: any) => {
      if (typeof item === "string") return item.trim();
      if (!item || typeof item !== "object") return "";
      const name = text(item.arabicName || item.name);
      const englishName = item.arabicName && item.name ? ` (${item.name})` : "";
      const description = text(item.description);
      return [name ? `${name}${englishName}` : "", description].filter(Boolean).join(" — ");
    })
    .filter(Boolean)
    .join("\n");
}

function scenarioText(scenario: any) {
  if (!scenario) return "";
  const parts = [
    scenario.thesis,
    Number.isFinite(scenario.fairValue) ? `Fair value: ${scenario.fairValue}` : "",
    Array.isArray(scenario.assumptions) ? scenario.assumptions.join("; ") : ""
  ].filter(Boolean);
  return parts.join("\n");
}

function mapExternalDecision(action: unknown): Stock["decision"] {
  const normalized = String(action || "").toUpperCase();
  if (normalized === "BUY" || normalized === "ADD") return "Buy";
  if (normalized === "HOLD") return "Hold";
  if (normalized === "WATCH") return "Watch";
  if (normalized === "REDUCE") return "Trim";
  if (normalized === "SELL") return "Avoid";
  return "Watch";
}

function mapExternalConviction(confidence: unknown): Stock["conviction"] {
  if (!Number.isFinite(confidence)) return "Medium";
  if (Number(confidence) >= 75) return "High";
  if (Number(confidence) <= 45) return "Low";
  return "Medium";
}

function mapExternalRisk(score: unknown): Stock["risk"] {
  if (!Number.isFinite(score)) return "Medium";
  if (Number(score) >= 7) return "High";
  if (Number(score) <= 3) return "Low";
  return "Medium";
}

function mapScores(stock: Stock, report: ExternalReport): Stock["scores"] {
  const score = (key: string, fallback: number) => {
    const value = report.scores?.[key];
    return Number.isFinite(value) ? Math.round(Number(value) * 10) : fallback;
  };
  return {
    ...stock.scores,
    financialQuality: score("quality", stock.scores.financialQuality),
    growth: score("growth", stock.scores.growth),
    moat: score("moat", stock.scores.moat),
    valuation: score("valuation", stock.scores.valuation),
    management: score("management", stock.scores.management),
    balanceSheet: score("balanceSheet", stock.scores.balanceSheet),
    profitability: score("profitability", stock.scores.profitability),
    capitalAllocation: score("capitalAllocation", stock.scores.capitalAllocation)
  };
}
