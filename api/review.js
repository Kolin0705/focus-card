// POST /api/review — AI 收尾复盘（生成简短复盘与明日第一小步；失败不阻塞收尾卡）
import { createEndpoint } from "./_lib/endpoint.js";
import { validateReviewOutput } from "./_lib/schema.js";
import { buildReviewMessages } from "./_lib/prompt.js";

const RECORD_STATUSES = ["pending", "active", "completed", "skipped"];
const MAX_RECORDS = 40;

function normalizeText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

export function prepareReview(body) {
  if (!Number.isInteger(body.completedCount) || body.completedCount < 0) {
    return { ok: false, message: "completedCount 必须是非负整数" };
  }
  if (!Number.isInteger(body.skippedCount) || body.skippedCount < 0) {
    return { ok: false, message: "skippedCount 必须是非负整数" };
  }
  let records = [];
  if (body.records !== undefined) {
    if (!Array.isArray(body.records)) {
      return { ok: false, message: "records 必须是数组" };
    }
    if (body.records.length > MAX_RECORDS) {
      return { ok: false, message: `records 最多 ${MAX_RECORDS} 条` };
    }
    for (const [index, raw] of body.records.entries()) {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
        return { ok: false, message: `records[${index}] 必须是对象` };
      }
      const sourceTask = normalizeText(raw.sourceTask);
      const microTask = normalizeText(raw.microTask);
      if (!sourceTask && !microTask) {
        return { ok: false, message: `records[${index}] 至少需要 sourceTask 或 microTask` };
      }
      const status = raw.status === undefined ? "completed" : raw.status;
      if (!RECORD_STATUSES.includes(status)) {
        return { ok: false, message: `records[${index}].status 必须是 ${RECORD_STATUSES.join("/")}` };
      }
      records.push({
        sourceTask,
        microTask,
        status,
        skipReason: normalizeText(raw.skipReason),
      });
    }
  }
  const charCount = records.reduce(
    (sum, record) => sum + record.sourceTask.length + record.microTask.length + record.skipReason.length,
    0,
  );
  return { ok: true, values: { completedCount: body.completedCount, skippedCount: body.skippedCount, records }, charCount };
}

function composeReview(values, san) {
  const records = values.records.map((record) => ({
    sourceTask: san(record.sourceTask),
    microTask: san(record.microTask),
    status: record.status,
    skipReason: san(record.skipReason),
  }));
  const lines = [`今日统计：完成 ${values.completedCount} 张，跳过 ${values.skippedCount} 张`];
  if (records.length > 0) {
    lines.push("逐张记录：");
    for (const record of records) {
      const parts = [`- 状态：${record.status}`];
      if (record.sourceTask) parts.push(`原始任务：${record.sourceTask}`);
      if (record.microTask) parts.push(`微任务：${record.microTask}`);
      if (record.skipReason) parts.push(`跳过原因：${record.skipReason}`);
      lines.push(parts.join("；"));
    }
  } else {
    lines.push("逐张记录：（无）");
  }
  const previewText = lines.join("\n");
  const messages = buildReviewMessages({
    completedCount: values.completedCount,
    skippedCount: values.skippedCount,
    records,
  });
  return { previewText, messages };
}

export function createReviewHandler(deps = {}) {
  return createEndpoint({
    capability: "review",
    prepare: prepareReview,
    compose: composeReview,
    validateOutput: validateReviewOutput,
    ...deps,
  });
}

export default createReviewHandler();
