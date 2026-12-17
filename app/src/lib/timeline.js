// 时间轴纯计算（需求 3）：总时长 / 剩余 / 超出、每一步的时间区间、小任务简称。
// 不读写 DOM，供 store、时间轴页面与测试共用。

export function getTimelineTotals(queue, availableMinutes) {
  const list = Array.isArray(queue) ? queue : [];
  const totalMinutes = list.reduce((sum, card) => {
    const duration = Number(card?.durationMin);
    return sum + (Number.isFinite(duration) && duration > 0 ? duration : 0);
  }, 0);
  const raw = Number(availableMinutes);
  const available = Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  return {
    totalMinutes,
    availableMinutes: available,
    remainingMinutes: Math.max(0, available - totalMinutes),
    overrunMinutes: Math.max(0, totalMinutes - available)
  };
}

// 小任务简称：取开头若干字，去掉结尾标点；超长加省略号。完整名称在详情弹层里展示。
export function shortenMicroTask(text, maxLength = 14) {
  const clean = typeof text === "string" ? text.replace(/\s+/gu, " ").trim() : "";
  if (!clean) {
    return "未命名步骤";
  }
  const limit = Number.isFinite(Number(maxLength)) && Number(maxLength) > 1 ? Math.floor(Number(maxLength)) : 14;
  if (clean.length <= limit) {
    return clean;
  }
  return `${clean.slice(0, limit).replace(/[，,。.；;、：:\s]+$/u, "")}…`;
}

// 每一步在时间轴上的累计区间；endMin 超过可用时间的步骤标记 overrun（轴上标红）。
export function computeStepSpans(queue, availableMinutes) {
  const list = Array.isArray(queue) ? queue : [];
  const raw = Number(availableMinutes);
  const available = Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  let cursor = 0;
  return list.map((card) => {
    const value = Number(card?.durationMin);
    const duration = Number.isFinite(value) && value > 0 ? value : 0;
    const startMin = cursor;
    const endMin = cursor + duration;
    cursor = endMin;
    return {
      card,
      startMin,
      endMin,
      overrun: endMin > available
    };
  });
}

// 容量条各段宽度（百分比）：以 max(总时长, 可用时间) 为 100%，超出部分单独成段标红。
export function computeMeterSegments(totalMinutes, availableMinutes) {
  const total = Math.max(0, Number(totalMinutes) || 0);
  const available = Math.max(0, Number(availableMinutes) || 0);
  const scale = Math.max(total, available, 1);
  const within = Math.min(total, available);
  return {
    withinPercent: Math.round((within / scale) * 1000) / 10,
    overrunPercent: Math.round((Math.max(0, total - available) / scale) * 1000) / 10
  };
}

// A handle changes its own duration. Later start times follow from the cumulative sum.
export function resizeSteps(queue,i,value) {
  if (!Number.isInteger(i) || !queue[i] || !Number.isFinite(value)) return queue;
  const durationMin=Math.max(1,Math.min(600,Math.round(value)));
  if (durationMin===queue[i].durationMin) return queue;
  return queue.map((card,j)=>j===i ? {...card,durationMin} : card);
}
