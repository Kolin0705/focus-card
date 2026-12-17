// AI 输出 → 标准卡片 / 标准字段的适配（T6，D-044 / D-047）。
// 只做形状与空值校验，不信任模型输出；不合格的卡会被丢弃，由调用方回退规则结果。

function toText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function toMaterials(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => toText(item))
    .filter(Boolean)
    .slice(0, 8);
}

function toDuration(value) {
  const duration = Number(value);
  return Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null;
}

export function buildCardsFromAi(rawCards, createdAt = new Date().toISOString()) {
  if (!Array.isArray(rawCards)) {
    return [];
  }
  const cards = [];
  for (const raw of rawCards) {
    if (!raw || typeof raw !== "object") {
      continue;
    }
    const microTask = toText(raw.microTask);
    const durationMin = toDuration(raw.durationMin);
    if (!microTask || durationMin === null) {
      continue;
    }
    cards.push({
      id: `card_${cards.length + 1}`,
      sourceTask: toText(raw.sourceTask),
      microTask,
      materials: toMaterials(raw.materials),
      durationMin,
      doneCriteria: toText(raw.doneCriteria),
      hint: toText(raw.hint),
      aiGenerated: true,
      status: "pending",
      createdAt,
      startedAt: null,
      completedAt: null,
      schemaVersion: 1
    });
  }
  return cards;
}

const PLAN_OUTCOMES = ["complete", "partial", "abundant"];
const DEFAULT_CLOSING = Object.freeze({
  complete: "按顺序做完这些步骤就完成任务了，恭喜完成任务！",
  abundant: "按顺序做完这些步骤就完成任务了，恭喜完成任务！",
  partial: "这次先推进到这里，剩下的步骤下次继续。"
});

// AI 拆解附带的“限时规划”结果（需求 2）：outcome / closingMessage / 总时长与剩余可自由分配时间。
// 服务端已核算过总时长不超过可用时间；前端再按卡片时长防御性重算，避免脏数据导致展示不一致。
export function buildPlanFromAi(rawData, cards, availableMinutes) {
  const list = Array.isArray(cards) ? cards : [];
  const totalMinutes = list.reduce((sum, card) => {
    const value = Number(card?.durationMin);
    return sum + (Number.isFinite(value) && value > 0 ? value : 0);
  }, 0);
  const requested = Number(availableMinutes ?? rawData?.availableMinutes);
  const available = Number.isFinite(requested) && requested > 0 ? Math.round(requested) : Math.max(totalMinutes, 10);
  const outcome = PLAN_OUTCOMES.includes(rawData?.outcome)
    ? rawData.outcome
    : (available - totalMinutes >= 5 ? "abundant" : "complete");
  const rawMessage = typeof rawData?.closingMessage === "string" ? rawData.closingMessage.trim() : "";
  const closingMessage = rawMessage || DEFAULT_CLOSING[outcome];
  const freeMinutes = outcome === "abundant" ? Math.max(0, available - totalMinutes) : 0;
  return {
    brief:rawData?.brief || "",
    receipt:rawData?.receipt || null,
    outcome,
    closingMessage,
    totalMinutes,
    availableMinutes: available,
    freeMinutes
  };
}

// 从一次 AI 重新生成的结果里取当前卡应替换的内容；无有效内容返回 null。
export function extractAiCardPatch(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const microTask = toText(raw.microTask);
  if (!microTask) {
    return null;
  }
  const durationMin = toDuration(raw.durationMin);
  const patched = { microTask, aiGenerated: true };
  if (durationMin !== null) {
    patched.durationMin = durationMin;
  }
  const materials = toMaterials(raw.materials);
  if (materials.length > 0) {
    patched.materials = materials;
  }
  const doneCriteria = toText(raw.doneCriteria);
  if (doneCriteria) {
    patched.doneCriteria = doneCriteria;
  }
  const hint = toText(raw.hint);
  if (hint) {
    patched.hint = hint;
  }
  return patched;
}

export default buildCardsFromAi;
