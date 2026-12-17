// 任务输入清洗（原 engine/breakdown.js 中的纯文本工具；本地规则引擎已删除，仅保留输入解析）。

export const MAX_TASKS = 20;
export const EMPTY_INPUT_NOTICE = "先写下一件让你有点压力的事";
export const TRUNCATED_INPUT_NOTICE = "保留前 20 条";

export function splitTasks(tasks) {
  const entries = Array.isArray(tasks) ? tasks : [tasks ?? ""];

  return entries
    .flatMap((entry) => String(entry ?? "").split(/\r\n|\r|\n/u))
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export default splitTasks;
