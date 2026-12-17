import { el } from "./dom.js";

// 任务文字只取本机代理已处理的预览，绝不从原始请求回填。
function endTime(minutes) {
  const now = new Date();
  const then = new Date(now.getTime()+minutes*60000);
  const two = n=>String(n).padStart(2,"0");
  return (now.getDate()===then.getDate() ? "" : "次日 ")+two(then.getHours())+":"+two(then.getMinutes());
}

function waitInfo(doc,flow) {
  const payload=flow.payload || {};
  const summary=flow.summary || {};
  const review=flow.capability==="review";
  const hint=flow.capability==="hint";
  const mins=Number(hint ? payload.card?.durationMin : payload.availableMinutes);
  const tasks=Array.isArray(summary.tasks)?summary.tasks:[];
  const lines=[];
  const facts=[];
  function fact(key,value) {
    facts.push(el(doc,"div",{class:"wait-fact"},el(doc,"dt",{},key),el(doc,"dd",{},value)));
  }
  if (review) {
    const done=Number(payload.completedCount)||0;
    const skipped=Number(payload.skippedCount)||0;
    fact("已完成",done+" 项");
    fact("已跳过",skipped+" 项");
    if(done+skipped) fact("完成率",Math.round(100*done/(done+skipped))+"%");
    lines.push(el(doc,"strong",{},"本轮记录 · "+(done+skipped)+" 个节点"));
  } else {
    if(hint) {
      if(summary.microTask) lines.push(el(doc,"strong",{},summary.microTask));
      if(summary.doneCriteria) lines.push(el(doc,"p",{},"完成标准 · "+summary.doneCriteria));
    } else {
      if(tasks.length) lines.push(el(doc,"strong",{},tasks.slice(0,2).join("、")+(tasks.length>2?" 等 "+tasks.length+" 项任务":"")));
      if(summary.context) lines.push(el(doc,"p",{},"补充说明 · "+summary.context));
    }
    if(mins>0) fact(hint?"本步时长":"可用时间",mins+" 分钟");
    const energy={low:"有点累",medium:"一般",high:"充沛"}[payload.energyLevel];
    if(energy) fact("精力",energy);
    if(mins>0) fact("现在开始可用到",el(doc,"span",{"data-role":"wait-end","data-minutes":mins},endTime(mins)));
  }
  if(!facts.length && !lines.length) return null;
  return el(doc,"div",{class:"wait-info"},lines,el(doc,"dl",{class:"wait-facts"},facts),
    flow.redactions?.length ? el(doc,"small",{class:"wait-safe"},"已脱敏 "+flow.redactions.length+" 处") : null);
}

export function waitingPanel(doc, flow) {
  const label = flow.capability === "hint" ? "正在寻找更小的第一步"
    : flow.capability === "review" ? "正在整理本轮复盘"
    : flow.payload?.single ? "正在重新生成这一步" : "正在拆分任务";
  return el(doc, "section", {
    class:"panel-dialog ai-preview ai-wait", role:"dialog", "aria-modal":"true",
    "aria-labelledby":"ai-wait-title", "aria-describedby":"ai-wait-note",
    "data-role":"ai-preview-panel", "data-stage":"sending", "data-capability":flow.capability
  },
    el(doc,"div",{class:"wait-head"},
      el(doc,"span",{class:"wait-mascot","aria-hidden":"true"},
        el(doc,"span",{class:"wait-face"},el(doc,"span",{class:"wait-eyes"}))),
      el(doc,"h3",{id:"ai-wait-title",tabindex:"-1","data-autofocus":"true",
        "data-role":"ai-preview-status"},label),
      el(doc,"span",{role:"timer","aria-live":"off","aria-label":"已等待时间",class:"wait-time","data-role":"elapsed"},"0 秒")
    ),
    waitInfo(doc,flow),
    el(doc,"div",{class:"wait-track",role:"progressbar","aria-label":label},
      el(doc,"span",{class:"wait-glide"}),el(doc,"span",{class:"wait-complete"})),
    el(doc,"div",{class:"wait-foot"},
      el(doc,"p",{id:"ai-wait-note",class:"field-hint"},"收到回复后会自动显示。"),
      flow.model ? el(doc,"span",{class:"model-tag"},flow.model) : null)
  );
}

// 每轮请求只启动一个计时器。重新绘制时从同一开始时间继续。
export function startElapsed(getPanel, start = Date.now()) {
  function tick() {
    const seconds = Math.max(0, Math.floor((Date.now()-start)/1000));
    const panel = getPanel();
    const timer = panel?.querySelector('[data-role="elapsed"]');
    if (timer) timer.textContent = seconds + " 秒";
    const end = panel?.querySelector('[data-role="wait-end"]');
    if (end) end.textContent = endTime(Number(end.getAttribute("data-minutes")));
    if (seconds === 15 || (seconds > 15 && panel?.getAttribute("data-long") !== "true")) {
      panel?.setAttribute("data-long","true");
      const note = panel?.querySelector("#ai-wait-note");
      if (note) note.textContent = "这次用时稍长，仍在等待回复，无需重复提交。";
    }
  }
  tick();
  const interval = setInterval(tick, 1000);
  return () => clearInterval(interval);
}

function reduced(win) {
  return win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
}

export function finishProgress(panel) {
  if (!panel) return;
  const track = panel.querySelector('[role="progressbar"]');
  const fill = panel.querySelector(".wait-complete");
  const win = panel.ownerDocument?.defaultView;
  if (!track || !fill) return;
  track.setAttribute("aria-valuenow","100");
  panel.setAttribute("data-complete","true");
  const note = panel.querySelector("#ai-wait-note");
  if (note) note.textContent = "已收到回复";
  if (!win || reduced(win) || panel.ownerDocument.hidden || !fill.animate) return;
  const animation = fill.animate([{transform:"scaleX(0)"},{transform:"scaleX(1)"}],
    {duration:180,easing:"cubic-bezier(.2,.9,.3,1)",fill:"forwards"});
  return Promise.race([animation.finished.catch(()=>{}), new Promise(resolve=>setTimeout(resolve,240))]);
}

// 合并同一帧内的重绘，只在切换任务或视图时播放入场动画。
export function createPageMotion(doc) {
  const win = doc.defaultView;
  let frame = null;
  let previous = "";
  return (page, state, modal) => {
    if (!win?.requestAnimationFrame) return;
    if (frame !== null) win.cancelAnimationFrame(frame);
    frame = win.requestAnimationFrame(()=>{
      frame = null;
      const key = state.route === "focus"
        ? [state.route,state.currentIndex,state.viewingPrev].join("/")
        : [state.route,state.route === "timeline" && !!state.overview].join("/");
      const changed = previous !== key;
      previous = key;
      if (!changed || modal || reduced(win) || !page.isConnected) return;
      const targets = page.querySelectorAll(".input-card,.focus-card,.summary-card,.timeline-item,.task-row,.settings-section");
      [...targets].slice(0,7).forEach((target,i)=>{
        target.animate?.([
          {opacity:0,transform:"translateY(10px) scale(.982)"},
          {opacity:1,transform:"translateY(-1.6px) scale(1.003)",offset:.66},
          {opacity:1,transform:"none"}
        ],{duration:315,delay:i*30,easing:"cubic-bezier(.22,.7,.26,1)",fill:"backwards"});
      });
    });
  };
}
