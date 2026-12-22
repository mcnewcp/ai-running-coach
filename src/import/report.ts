import type { DocumentIssues, DocumentsPlan, DocumentsReport } from "./documents";
import type { ImportReport } from "./index";

/** Whether every verification row matched and every record was imported. */
export function isClean(report: ImportReport): boolean {
  return report.unresolved.length === 0 && report.verification.every((row) => row.matches);
}

/** The report as plain text for the terminal. It holds Athlete Record data: never paste it anywhere public. */
export function formatReport(report: ImportReport): string {
  const lines: string[] = ["Verification (archive vs. imported):"];
  const width = Math.max(...report.verification.map((row) => row.measure.length));
  for (const row of report.verification) {
    lines.push(`  ${row.matches ? "ok  " : "DIFF"}  ${row.measure.padEnd(width)}  ${row.archive}  ${row.imported}`);
  }
  lines.push("", `Unresolved records (not imported): ${report.unresolved.length}`);
  for (const record of report.unresolved) {
    lines.push(`  ${record.source}  ${record.record} ${record.date}: ${record.reason}`);
  }
  lines.push("", `Warnings: ${report.warnings.length}`);
  for (const warning of report.warnings) lines.push(`  ${warning.source}  ${warning.message}`);
  return lines.join("\n");
}

/** Whether every document the vault should have is there, and every link was rewritten. */
export function documentsClean(report: DocumentIssues): boolean {
  return report.missing.length === 0 && report.unrewrittenLinks.length === 0;
}

/** What the document import will do, as plain text. It holds Athlete Record data: never paste it anywhere public. */
export function formatDocumentsPlan(plan: DocumentsPlan): string {
  const listed = (title: string, documents: { path: string }[]) => [
    `${title}: ${documents.length}`,
    ...documents.map(({ path }) => `  ${path}`),
  ];
  return [
    ...listed("Documents to write", plan.write),
    ...listed("Documents to replace", plan.replace),
    ...listed("Documents to remove", plan.remove),
    `Documents left as they are: ${plan.unchanged.length}`,
    "",
    ...issueLines(plan),
  ].join("\n");
}

/** How many rows each table has now and will have, leaving out tables empty in both. */
export function formatCounts(now: Map<string, number>, after: Map<string, number>): string {
  const tables = [...new Set([...now.keys(), ...after.keys()])].filter((table) => now.get(table) || after.get(table));
  const width = Math.max(...tables.map((table) => table.length));
  return tables.map((table) => `  ${table.padEnd(width)}  ${now.get(table) ?? 0} -> ${after.get(table) ?? 0}`).join("\n");
}

/** What the document import did, as plain text. The plan has what needs the runner's attention. It holds Athlete Record data: never paste it anywhere public. */
export function formatDocumentsReport(report: DocumentsReport): string {
  return [
    `Documents written to the vault: ${report.written.length}`,
    `Documents replaced: ${report.replaced.length}`,
    `Documents removed: ${report.removed.length}`,
    `Documents left as they are: ${report.unchanged.length}`,
  ].join("\n");
}

function issueLines(issues: DocumentIssues): string[] {
  return [
    `Missing from the vault: ${issues.missing.length}`,
    ...issues.missing.map(({ source, message }) => `  ${source}  ${message}`),
    "",
    `Links that couldn't be rewritten (left as they were): ${issues.unrewrittenLinks.length}`,
    ...issues.unrewrittenLinks.map(({ source, link, reason }) => `  ${source}  ${link}: ${reason}`),
    "",
    `Warnings: ${issues.warnings.length}`,
    ...issues.warnings.map(({ source, message }) => `  ${source}  ${message}`),
  ];
}
