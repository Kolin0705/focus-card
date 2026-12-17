import { el } from "./dom.js";
import { getTimelineTotals, resizeSteps } from "../lib/timeline.js";

export function taskAxis(doc,queue,available,editable,openDetail,refresh,save) {
  const scale=Math.max(getTimelineTotals(queue,available).totalMinutes,available);
  const viewport=el(doc,"div",{class:"axis-scroll","data-role":"timeline-meter"});
  const base=34;
  const track=el(doc,"div",{class:"axis-track",
    style:`--base:${base}px;--unit:max(5px, calc((100% - ${queue.length*base}px) / ${scale}))`});
  viewport.appendChild(track);
  const meta=el(doc,"strong",{}), name=el(doc,"div",{}), goal=el(doc,"p",{});
  const tip=el(doc,"div",{class:"axis-tip",id:"axis-tip",role:"tooltip",hidden:true},meta,name,goal);
  const axis=el(doc,"div",{class:"task-axis"},viewport,tip);
  let drag=null, shown=-1, current=queue;
  function position() {
    if(shown<0 || !axis.getBoundingClientRect) return;
    const rect=axis.getBoundingClientRect();
    const box=parts[shown].block.getBoundingClientRect();
    const x=(drag?box.right:box.left+box.width/2)-rect.left;
    const left=Math.max(0,Math.min(rect.width-tip.offsetWidth,x-tip.offsetWidth/2));
    tip.style.left=left+"px";
    tip.style.setProperty("--arrow",Math.max(16,Math.min(tip.offsetWidth-16,x-left))+"px");
  }
  function hide() {
    if(drag || shown<0) return;
    parts[shown].button.removeAttribute("aria-describedby");
    tip.hidden=true;
    shown=-1;
  }
  function show(i) {
    if(drag && i!==drag.i) return;
    if(shown!==i) hide();
    shown=i;
    const card=current[i];
    const start=current.slice(0,i).reduce((sum,c)=>sum+c.durationMin,0);
    const end=start+card.durationMin;
    meta.textContent=`第 ${i+1} 步 · ${card.durationMin} 分钟 · ${start}–${end} 分`+(end>available?" · 超时":"");
    name.textContent=card.microTask;
    goal.hidden=!card.doneCriteria;
    goal.textContent=card.doneCriteria?"完成标准 · "+card.doneCriteria:"";
    parts[i].button.setAttribute("aria-describedby","axis-tip");
    tip.hidden=false;
    position();
  }
  viewport.addEventListener("scroll",()=>drag?position():hide());
  function focusTip(e,i) {
    if(!e.target.matches || e.target.matches(":focus-visible")) show(i);
  }
  const parts=queue.map((card,i)=>{
    const button=el(doc,"button",{class:"axis-task",type:"button","data-action":"axis-task-"+i,
      onFocus:e=>focusTip(e,i),onBlur:hide,onClick:()=>{hide();openDetail(card)}});
    const handle=editable || ["pending","active"].includes(card.status)
      ? el(doc,"span",{class:"axis-grip",role:"slider",tabindex:"0",
        "data-action":"axis-resize-"+i,"aria-label":`调整第 ${i+1} 步时长，${card.microTask}`,
        "aria-valuemin":"1","aria-valuemax":"600",onFocus:e=>focusTip(e,i),onBlur:hide,
        onPointerDown:e=>{
          if(drag || e.button!==0 || e.isPrimary===false) return;
          e.preventDefault();
          handle.focus({preventScroll:true});
          handle.setPointerCapture(e.pointerId);
          const px=(block.getBoundingClientRect().width-base)/card.durationMin;
          drag={id:e.pointerId,i,x:e.clientX,px:Math.max(5,px),value:card.durationMin,handle};
          block.classList.add("is-sizing");
          show(i);
        },
        onPointerMove:e=>{
          if(!owns(e,i)) return;
          const next=resizeSteps(queue,i,card.durationMin+(e.clientX-drag.x)/drag.px);
          if(next[i].durationMin===drag.value) return;
          drag.value=next[i].durationMin;
          paint(next);
          show(i);
        },
        onPointerUp:e=>{if(owns(e,i)) finish(true)},
        onPointerCancel:e=>{if(owns(e,i)) finish(false)},
        onLostPointerCapture:e=>{if(owns(e,i)) finish(false)},
        onKeyDown:e=>{
          if(drag) {if(e.key==="Escape") finish(false);return}
          const val=card.durationMin;
          const keys={ArrowLeft:val-1,ArrowDown:val-1,ArrowRight:val+1,ArrowUp:val+1,Home:1,End:600};
          if(Object.hasOwn(keys,e.key)) {e.preventDefault();save(card.id,keys[e.key]);}
        }
      }):null;
    const block=el(doc,"div",{class:"axis-block",onPointerEnter:()=>show(i),onPointerLeave:hide,
      onKeyDown:e=>{if(e.key==="Escape") hide()}},button,handle);
    track.appendChild(block);
    return {block,button,handle};
  });
  const slack=el(doc,"span",{class:"axis-slack","aria-hidden":"true"});
  track.appendChild(slack);
  function owns(e,i){return drag && drag.id===e.pointerId && drag.i===i}
  function finish(commit) {
    const {i,value,id,handle}=drag;
    drag=null;
    if(handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    parts[i].block.classList.remove("is-sizing");
    hide();
    if(commit && queue[i].durationMin!==value) save(queue[i].id,value);
    else paint(queue);
  }
  function paint(items) {
    current=items;
    let end=0;
    items.forEach(({durationMin:m,microTask},i)=>{
      const {block,button,handle}=parts[i];
      end+=m;
      block.setAttribute("style","--minutes:"+m);
      block.classList.toggle("is-late",end>available);
      button.setAttribute("aria-label",`第 ${i+1} 步，${microTask}，${m} 分钟`+(end>available?"，超时":""));
      if(handle){
        handle.setAttribute("aria-valuenow",m);
        handle.setAttribute("aria-valuetext",m+" 分钟");
      }
    });
    const totals=getTimelineTotals(items,available);
    slack.setAttribute("style","--minutes:"+totals.remainingMinutes);
    refresh(totals);
  }
  paint(queue);
  return axis;
}
