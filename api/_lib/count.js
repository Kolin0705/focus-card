// The same limits apply to request preview, model instructions and output validation.
export function countRule({tasks,availableMinutes:m,single,targetCount,capacity=40}) {
  if(single) return {min:1,max:1,text:"只返回一个替换原节点的动作。"};
  const limit=Math.min(40,m,capacity);
  const floor=tasks.length*2;
  if(targetCount!=null && (!Number.isInteger(targetCount)||targetCount<floor||targetCount>limit))
    return {error:`本轮 AI 节点总数应为 ${floor} 至 ${limit} 的整数，或留空自动分配。`};
  const [low,high]=m<5?[2,3]:m<15?[3,5]:m<35?[4,7]:m<60?[5,9]:m<100?[6,12]:[8,16];
  const min=targetCount??Math.min(limit,Math.max(floor,low));
  const max=targetCount??Math.min(limit,Math.max(high,min+tasks.length));
  if(targetCount!=null) return {min,max,text:`全轮必须恰好生成 ${min} 个节点，每项任务至少两个不同动作。`};
  const required=Math.min(limit,Math.max(tasks.length,m<5?2:3));
  return {min:required,max:limit,text:`智能拆分建议 ${min}–${max} 个节点。根据工作量灵活调整，允许 ${required}–${limit} 个节点，覆盖全部任务，不为凑数重复动作。`};
}
