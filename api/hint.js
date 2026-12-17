// POST /api/hint — AI 启动提示（“卡住了”时生成 2–3 个更小的替代启动动作；失败回退本地规则）
import { createEndpoint } from "./_lib/endpoint.js";
import { validateHintOutput } from "./_lib/schema.js";
import { buildHintMessages } from "./_lib/prompt.js";

function normalizeText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

export function prepareHint(body) {
  if (body.card === null || typeof body.card !== "object" || Array.isArray(body.card)) {
    return { ok: false, message: "card 必须是对象" };
  }
  const card = body.card;
  const microTask = normalizeText(card.microTask);
  if (!microTask) {
    return { ok: false, message: "card.microTask 必须是非空字符串" };
  }
  const sourceTask = normalizeText(card.sourceTask);
  const doneCriteria = normalizeText(card.doneCriteria);
  const hint = normalizeText(card.hint);
  const stuckReason = normalizeText(body.stuckReason);

  let materials = [];
  if (card.materials !== undefined) {
    if (!Array.isArray(card.materials)) {
      return { ok: false, message: "card.materials 必须是字符串数组" };
    }
    materials = card.materials.map(normalizeText).filter(Boolean).slice(0, 8);
  }
  let durationMin = null;
  if (card.durationMin !== undefined) {
    if (typeof card.durationMin !== "number" || !Number.isFinite(card.durationMin) || card.durationMin <= 0 || card.durationMin > 1440) {
      return { ok: false, message: "card.durationMin 必须是正数" };
    }
    durationMin = card.durationMin;
  }

  const charCount = [sourceTask, microTask, doneCriteria, hint, stuckReason, ...materials]
    .reduce((sum, text) => sum + text.length, 0);
  return {
    ok: true,
    values: { sourceTask, microTask, materials, durationMin, doneCriteria, hint, stuckReason },
    charCount,
  };
}

function composeHint(values, san) {
  const sourceTask = san(values.sourceTask);
  const microTask = san(values.microTask);
  const materials = values.materials.map((item) => san(item));
  const doneCriteria = san(values.doneCriteria);
  const hint = san(values.hint);
  const stuckReason = san(values.stuckReason);

  const lines = ["当前卡片信息："];
  if (sourceTask) lines.push(`原始任务：${sourceTask}`);
  lines.push(`当前微任务：${microTask}`);
  if (values.durationMin) lines.push(`建议时长：${values.durationMin} 分钟`);
  if (materials.length > 0) lines.push(`所需材料：${materials.join("、")}`);
  if (doneCriteria) lines.push(`完成标准：${doneCriteria}`);
  if (hint) lines.push(`原卡提示：${hint}`);
  if (stuckReason) lines.push(`卡住原因：${stuckReason}`);
  const previewText = lines.slice(1).join("\n");

  const messages = buildHintMessages({
    sourceTask,
    microTask,
    materials,
    durationMin: values.durationMin,
    doneCriteria,
    hint,
    stuckReason,
  });
  return { previewText, messages, summary:{microTask, doneCriteria} };
}

export function createHintHandler(deps = {}) {
  return createEndpoint({
    capability: "hint",
    prepare: prepareHint,
    compose: composeHint,
    validateOutput: validateHintOutput,
    ...deps,
  });
}

export default createHintHandler();
