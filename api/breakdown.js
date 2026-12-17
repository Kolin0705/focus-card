import { countRule } from "./_lib/count.js";
// AI 拆解与单卡重新生成。
import { createEndpoint, MAX_TASKS } from "./_lib/endpoint.js";
import { validateBreakdownOutput } from "./_lib/schema.js";
import { buildBreakdownMessages } from "./_lib/prompt.js";

const ENERGY_LEVELS = ["low", "medium", "high"];

function normalizeText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

export function prepareBreakdown(body) {
  if (!Array.isArray(body.tasks)) {
    return { ok: false, message: "tasks 必须是字符串数组" };
  }
  const tasks = [];
  for (const item of body.tasks) {
    if (typeof item !== "string") {
      return { ok: false, message: "tasks 只能包含字符串" };
    }
    const text = normalizeText(item);
    if (text) tasks.push(text);
  }
  if (tasks.length === 0) {
    return { ok: false, message: "请至少提供 1 条任务" };
  }
  if (tasks.length > MAX_TASKS) {
    return { ok: false, code: "too_many_tasks", message: `单次最多 ${MAX_TASKS} 条任务` };
  }
  const availableMinutes = body.availableMinutes === undefined ? 10 : body.availableMinutes;
  if (typeof availableMinutes !== "number" || !Number.isFinite(availableMinutes) || availableMinutes <= 0 || availableMinutes > 1440) {
    return { ok: false, message: "availableMinutes 必须是 0–1440 之间的数字" };
  }
  const energyLevel = body.energyLevel === undefined ? "medium" : body.energyLevel;
  if (!ENERGY_LEVELS.includes(energyLevel)) {
    return { ok: false, message: "energyLevel 必须是 low / medium / high" };
  }
  const language = typeof body.language === "string" && body.language.trim()
    ? body.language.trim().slice(0, 20)
    : "zh-CN";
  const context = normalizeText(body.context);
  const single = body.single === true && tasks.length === 1;
  if (tasks.some(task=>task.length>300) || context.length>800)
    return {ok:false,message:"单项任务不超过 300 字，补充说明不超过 800 字"};
  if (!Number.isInteger(availableMinutes) || availableMinutes < (single ? 1 : tasks.length*2))
    return {ok:false,message:"请为每项任务至少预留 2 分钟，并填写整数分钟"};
  const capacity=body.capacity??40;
  const targetCount=body.targetCount;
  if(!Number.isInteger(capacity)||capacity<tasks.length*2||capacity>40)
    return {ok:false,message:"剩余节点名额不足，请先删减计划。"};
  const rule=countRule({tasks,availableMinutes,single,targetCount,capacity});
  if(rule.error) return {ok:false,message:rule.error};
  const charCount = context.length + tasks.reduce((sum, task) => sum + task.length, 0);
  return { ok: true, values: { tasks, targetCount, capacity, availableMinutes, energyLevel, language, context, single, allowQuestion:body.allowQuestion===true && !single }, charCount };
}

function composeBreakdown(values, san) {
  const context = values.context ? san(values.context) : "";
  const sanitizedTasks = values.tasks.map((task) => san(task));
  // 预览文本与实际发送给模型的内容保持一致：可用时长、精力状态与任务一起展示（需求：把可用时长一并发给 AI）
  const previewText = [
    `可用时间：${values.availableMinutes} 分钟`,
    countRule(values).text,
    `精力状态：${values.energyLevel}`,
    ...(context ? ["当前进度和要求：" + context] : []),
    "任务列表：",
    ...sanitizedTasks.map((task) => `- ${task}`),
  ].join("\n");
  const messages = buildBreakdownMessages({ ...values, context, tasks: sanitizedTasks });
  return { previewText, messages, summary:{tasks:sanitizedTasks, context} };
}

function normal(text) {
  return String(text || "").normalize("NFKC").replace(/[\p{P}\p{Z}\s]/gu,"").toLowerCase();
}

function generic(title, task, criteria, hint) {
  const action = normal(title);
  const body = action.replaceAll(normal(task), "");
  const result = normal(criteria).replace(/^(已完成|完成了?|已)/u, "");
  return !body || /写下的完成标准|相关材料写下第一步|动手完成的第一部分|继续处理未完成部分记录卡点/u.test(body) || result === action || normal(hint) === action ||
    /^(打开相关材料写下第一步要做什么并读一遍|写下的完成标准|准备所需物品确定第一步|动手完成的第一部分|继续处理未完成部分记录卡点|对照完成标准检查结果记下遗漏|明确任务目标|准备相关材料|收集相关资料|开始执行任务|检查并完善|完成任务|检查结果|具体动作|执行任务|检查并保存)$/u.test(body) ||
    /^(操作提示|可核对的产出|提示|填写提示|启动提示)$/u.test(normal(hint)) ||
    /^(可核对的产出|完成标准|验收条件|任务完成)$/u.test(normal(criteria));
}

export function validatePlan(data, values) {
  const {tasks, availableMinutes, single, allowQuestion}=values;
  const fail = message=>({ok:false,errors:[message]});
  if (allowQuestion && typeof data?.question === "string" && data.question.trim() && !data.cards?.length) {
    return {ok:true,value:{question:data.question.trim().slice(0,500)}};
  }
  if (!Array.isArray(data?.cards) || !data.cards.length || data.cards.length>40 ||
      (single && data.cards.length !== 1)) return fail("节点数量不符合要求");
  const seen = tasks.map(()=>new Set());
  const cards = [];
  for (const item of data.cards) {
    const id = Number(item?.taskId ?? (tasks.length===1 ? 1 : NaN));
    const steps = seen[id-1];
    if (!Number.isInteger(id) || !steps || typeof item?.microTask!=="string") return fail("来源任务不明确");
    const name = normal(item.microTask);
    if (generic(item.microTask,tasks[id-1],item.doneCriteria,item.hint))
      return fail("节点只是重复任务或通用套话，已拦截。请补充你手上已有的材料或预期成果，再试一次。");
    if (!name || steps.has(name)) return fail("节点重复或为空");
    steps.add(name);
    const materials = Array.isArray(item.materials) && item.materials.length ? item.materials : ["无需材料"];
    cards.push({...item, materials, sourceTask:tasks[id-1], aiGenerated:true, durationMin:Number(item.durationMin)});
  }
  if (!single && values.targetCount!=null && seen.some(group=>group.size<2)) return fail("模型没有为每项任务生成至少两个不同节点");
  if (seen.some(group=>!group.size)) return fail("有原任务未被安排，请重新拆分。");
  const signatures = new Set();
  for (const [index, group] of seen.entries()) {
    const signature = [...group].map(s=>s.replaceAll(normal(tasks[index]),"")).sort().join("|");
    if (signatures.has(signature) && tasks.indexOf(tasks[index]) === index)
      return fail("不同任务使用了相同的步骤，请重试。");
    signatures.add(signature);
  }
  const rule=countRule(values);
  if(rule.error || cards.length<rule.min || cards.length>rule.max)
    return fail(rule.error || `模型返回了 ${cards.length} 个节点。${rule.text}请重新拆分或调整节点数。`);
  const checked = validateBreakdownOutput({...data,cards},{availableMinutes,smart:true});
  if (checked.ok) checked.value.brief = typeof data.brief==="string" ? data.brief.trim().slice(0,800) : "";
  return checked;
}

export function createBreakdownHandler(deps = {}) {
  return createEndpoint({
    capability: "breakdown",
    prepare: prepareBreakdown,
    compose: composeBreakdown,
    validateOutput: validatePlan,
    ...deps,
  });
}

export default createBreakdownHandler();
