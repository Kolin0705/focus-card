// 统一使用 24 × 24 线性图标。按钮文本仍是可访问名称。
const paths = {
  spark:"M10 3Q10 12 2 12Q10 12 10 21Q10 12 18 12Q10 12 10 3Z M19 2v6M16 5h6M19 16v4M17 18h4",
  add:"M5 12h14M12 5v14",
  list:"M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1",
  cards:"M7 6V4q0-2 2-2h10q2 0 2 2v12q0 2-2 2h-1M5 6h10q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V8q0-2 2-2ZM7 11h6M7 15h4",
  controls:"M3 7h3M12 7h9M3 17h9M18 17h3M12 7a3 3 0 1 1-6 0a3 3 0 1 1 6 0M18 17a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
  pen:"M4 16 16 4q2-2 4 0t0 4L8 20l-5 1 1-5ZM14 6l4 4M12 21h9",
  delete:"M3 6h18M9 6V3h6v3M5 6l1 14q0 1 2 1h8q2 0 2-1l1-14M10 10v7M14 10v7",
  play:"M6 4q0-2 2-1l13 8q1 1 0 2L8 21q-2 1-2-1Z",
  next:"M4 5l11 7-11 7ZM19 5v14",
  back:"M21 12H3M10 5l-7 7 7 7",
  down:"M12 3v18M5 14l7 7 7-7", up:"M12 21V3M5 10l7-7 7 7",
  pause:"M6 5h3v14H6ZM15 5h3v14h-3Z",
  check:"M4 12l5 5L20 6", send:"M3 4l18 8-18 8 3-8-3-8ZM6 12h15",
  time:"M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0M12 7v5l3 2",
  repeat:"M20 10a8 8 0 1 0-1 7M20 4v6h-6",
  bulb:"M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9ZM10 21h4",
  moon:"M20 15a9 9 0 0 1-11-12 9.5 9.5 0 1 0 11 12Z",
  balance:"M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0M8 10h.5M15.5 10h.5M8.5 14q3.5 4 7 0",
  sun:"M17 12a5 5 0 1 1-10 0a5 5 0 1 1 10 0M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1 1M18 18l1 1M5 19l1-1M18 6l1-1",
  lock:"M7 10V7a5 5 0 1 1 10 0v3M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2ZM12 14v3"
};
const actions = {
  generate:"spark","manual-plan":"cards","open-settings":"controls",overview:"list",
  "fill-sample":"add","confirm-ai-send":"send","energy-low":"moon","energy-medium":"balance","energy-high":"sun",
  "show-overview":"list","show-timeline":"time","timeline-edit":"pen","timeline-up":"up","timeline-down":"down",
  "timeline-delete":"delete","timeline-add":"add","timeline-dialog-delete":"delete","start-focus":"play",
  "back-to-input":"back","close-settings":"back","close-timeline":"back","timeline-save":"check","timeline-add-save":"check",
  "refine-task":"spark","timeline-detail-edit":"pen",skip:"next",stuck:"bulb",interrupt:"pause",edit:"pen",prev:"back",
  "save-edit":"check","regenerate-ai":"repeat","open-timeline":"time",resume:"play","go-current":"back",
  "generate-ai-review":"spark","save-ai-review":"check","new-round":"repeat","delete-today":"delete",
  "save-ai-key":"check","test-model":"spark","ask-clear-all":"delete","confirm-clear-all":"delete",
  "reset-ai-key":"repeat","retry-stuck":"repeat"
};
const labels = {tasks:"list","available-minutes":"time","task-context":"pen"};
export function controlIcon(doc, tag, props) {
  if (!doc.createElementNS) return null;
  const name = props?.icon || (tag==="button" ? actions[props?.["data-action"]] :
    tag==="label" ? labels[props?.for] : props?.class==="privacy-note" ? "lock" : "");
  if (!paths[name]) return null;
  const ns="http://www.w3.org/2000/svg";
  const icon=doc.createElementNS(ns,"svg");
  for (const [k,v] of Object.entries({class:"ui-icon",viewBox:"0 0 24 24",width:18,height:18,
    "aria-hidden":"true",focusable:"false",fill:"none",stroke:"currentColor","stroke-width":"1.85",
    "stroke-linecap":"round","stroke-linejoin":"round"})) icon.setAttribute(k,String(v));
  const path=doc.createElementNS(ns,"path");
  path.setAttribute("d",paths[name]);
  icon.appendChild(path);
  return icon;
}
