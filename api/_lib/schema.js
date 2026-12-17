// Handwritten JSON-Schema-style validators for the four AI capabilities.
// Each validator returns { ok: true, value } with a trimmed, whitelisted copy of the model output,
// or { ok: false, errors: string[] } so the endpoint can answer { ok:false, fallback:true }.

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function cleanString(value, maxLength) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) return null;
  return trimmed;
}

const BREAKDOWN_OUTCOMES = ["complete", "partial", "abundant"];

/**
 * 微任务拆解：
 * { cards: [{ sourceTask, microTask, materials[], durationMin(5–15), doneCriteria, hint, aiGenerated:true }],
 *   outcome: "complete" | "partial" | "abundant", closingMessage: string }
 * 服务端按可用时间核算并回填 totalMinutes / freeMinutes：
 * - 所有卡总时长必须 ≤ 可用时间（保证初始计划能在规定时间内做完）；
 * - outcome=abundant 时必须有剩余时间，freeMinutes = 可用时间 − 总时长；
 * - 其余情况 freeMinutes = 0（complete 表示刚好排满/剩余很少，partial 表示只做能做完的几步）。
 */
export function validateBreakdownOutput(data, options = {}) {
  const errors = [];
  if (!isObject(data)) return { ok: false, errors: ["返回结果必须是 JSON 对象"] };
  if (!Array.isArray(data.cards)) return { ok: false, errors: ["cards 必须是数组"] };
  const maxCards = options.smart ? 40 : 20;
  if (data.cards.length < 1 || data.cards.length > maxCards) {
    errors.push(`cards 长度必须在 1–${maxCards} 之间`);
  }
  const cards = [];
  data.cards.forEach((card, index) => {
    const at = `cards[${index}]`;
    if (!isObject(card)) {
      errors.push(`${at} 必须是对象`);
      return;
    }
    const sourceTask = cleanString(card.sourceTask, options.smart ? 300 : 200);
    const microTask = cleanString(card.microTask, 300);
    const doneCriteria = cleanString(card.doneCriteria, 300);
    const hint = cleanString(card.hint, 200);
    if (!sourceTask) errors.push(`${at}.sourceTask 必须是 1–200 字的字符串`);
    if (!microTask) errors.push(`${at}.microTask 必须是 1–300 字的字符串`);
    if (!doneCriteria) errors.push(`${at}.doneCriteria 必须是 1–300 字的字符串`);
    if (!hint) errors.push(`${at}.hint 必须是 1–200 字的字符串`);

    let materials = null;
    if (!Array.isArray(card.materials) || card.materials.length < 1 || card.materials.length > 8) {
      errors.push(`${at}.materials 必须是 1–8 项的字符串数组`);
    } else {
      materials = [];
      for (const [mIndex, item] of card.materials.entries()) {
        const material = cleanString(item, 80);
        if (!material) {
          errors.push(`${at}.materials[${mIndex}] 必须是 1–80 字的字符串`);
          materials = null;
          break;
        }
        materials.push(material);
      }
    }

    if (!Number.isInteger(card.durationMin) || card.durationMin < (options.smart ? 1 : 5) || card.durationMin > (options.smart ? 600 : 15)) {
      errors.push(`${at}.durationMin 超出允许的分钟范围`);
    }
    if (card.aiGenerated !== true) {
      errors.push(`${at}.aiGenerated 必须为 true`);
    }

    if (sourceTask && microTask && materials && doneCriteria && hint
      && Number.isInteger(card.durationMin) && card.aiGenerated === true) {
      cards.push({
        sourceTask,
        microTask,
        materials,
        durationMin: card.durationMin,
        doneCriteria,
        hint,
        aiGenerated: true,
      });
    }
  });

  const outcome = typeof data.outcome === "string" ? data.outcome.trim() : "";
  if (!BREAKDOWN_OUTCOMES.includes(outcome)) {
    errors.push("outcome 必须是 complete / partial / abundant 之一");
  }
  const closingMessage = cleanString(data.closingMessage, 300);
  if (!closingMessage) {
    errors.push("closingMessage 必须是 1–300 字的字符串");
  }

  const totalMinutes = cards.reduce((sum, card) => sum + card.durationMin, 0);
  const rawAvailable = Number(options.availableMinutes);
  const hasLimit = Number.isFinite(rawAvailable) && rawAvailable > 0;
  const availableMinutes = hasLimit ? Math.round(rawAvailable) : null;
  if (hasLimit && cards.length > 0 && totalMinutes > availableMinutes) {
    errors.push(`cards 总时长 ${totalMinutes} 分钟超过可用时间 ${availableMinutes} 分钟`);
  }
  let freeMinutes = 0;
  if (outcome === "abundant") {
    if (hasLimit) {
      freeMinutes = availableMinutes - totalMinutes;
      if (freeMinutes <= 0) {
        errors.push("outcome=abundant 时必须有剩余可用时间");
      }
    } else {
      errors.push("缺少可用时间，无法校验 outcome=abundant 的剩余时间");
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      cards,
      outcome,
      closingMessage,
      totalMinutes,
      freeMinutes,
    },
  };
}

/** 启动提示：{ actions: [string, string] | [string, string, string] } */
export function validateHintOutput(data) {
  const errors = [];
  if (!isObject(data)) return { ok: false, errors: ["返回结果必须是 JSON 对象"] };
  if (!Array.isArray(data.actions)) return { ok: false, errors: ["actions 必须是数组"] };
  if (data.actions.length < 2 || data.actions.length > 3) {
    errors.push("actions 长度必须为 2–3");
  }
  const actions = [];
  data.actions.forEach((item, index) => {
    const action = cleanString(item, 200);
    if (!action) {
      errors.push(`actions[${index}] 必须是 1–200 字的字符串`);
      return;
    }
    actions.push(action);
  });
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { actions } };
}

/** 收尾复盘：{ summary: string, tomorrowFirstStep: string } */
export function validateReviewOutput(data) {
  const errors = [];
  if (!isObject(data)) return { ok: false, errors: ["返回结果必须是 JSON 对象"] };
  const summary = cleanString(data.summary, 600);
  const tomorrowFirstStep = cleanString(data.tomorrowFirstStep, 300);
  if (!summary) errors.push("summary 必须是 1–600 字的字符串");
  if (!tomorrowFirstStep) errors.push("tomorrowFirstStep 必须是 1–300 字的字符串");
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { summary, tomorrowFirstStep } };
}

