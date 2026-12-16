import { exportRows, exportWorkbook } from "../utils/excelExport.js";
import { useDb } from "../utils/db.js";

// GET /api/export: the CRM as an Excel file, built from the database only (decision of 2026-12-13).
export default defineEventHandler(async (event) => {
  const today = new Date().toISOString().slice(0, 10);
  const file = await exportWorkbook(exportRows(useDb()), today);
  setHeader(event, "Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  setHeader(event, "Content-Disposition", `attachment; filename="anazvara-crm-${today}.xlsx"`);
  return file;
});
