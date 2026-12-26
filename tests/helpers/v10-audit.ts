import type { Page } from '@playwright/test';
export type V10Audit = {
  issues: string[];
  buttons: number;
  targets: number;
  fonts: string[];
  colors: string[];
};
export async function auditV10(page: Page, alertOverlay = false): Promise<V10Audit> {
  return page.evaluate<V10Audit>(`(() => {
    const root=document.querySelector('.editor-root'), issues=[];let buttons=0,targets=0;
    const visible=e=>{const b=e.getBoundingClientRect(),s=getComputedStyle(e);return b.width>0&&b.height>0&&e.checkVisibility()&&s.display!=='none'&&s.visibility!=='hidden'&&Number(s.opacity)>0;};
    const dialog=document.querySelector('.ui-dialog[role="alertdialog"]');
    const modal=dialog&&visible(dialog)?dialog:null;
    const fonts=new Set(),colors=new Set();
    const scene=!!root.querySelector('.scene-workspace');
    const focus=scene?false:getComputedStyle(root.querySelector('.source-timeline-panel')).display==='none';
    const compact=innerWidth<1440,library=focus?0:compact?236:272,inspector=focus?0:compact?284:316,cut=focus?184:compact?132:156;
    const exact=(selector,values)=>{const b=document.querySelector(selector).getBoundingClientRect();for(const [key,value] of Object.entries(values)){if(Math.abs(b[key]-value)>1)issues.push('geometry '+selector+' '+key+' '+b[key]+' != '+value);}};
    exact('.product-sidebar',{x:0,y:0,width:52,height:innerHeight});
    exact('.editor-toolbar',{x:52,y:0,width:innerWidth-52,height:48});
    if(scene){
      exact('.scene-lane',{x:52+library,y:innerHeight-184,width:innerWidth-52-library-inspector,height:184});
      exact('.scene-library',{x:52,width:library});exact('.scene-inspector',{x:innerWidth-inspector,width:inspector});
    }else exact('.cut-timeline',{x:52+library,y:innerHeight-cut,width:innerWidth-52-library-inspector,height:cut});
    exact('.monitor-toolbar',{x:52+library,width:innerWidth-52-library-inspector,height:44});
    if(!focus&&!scene){exact('.footage-drawer',{x:52,y:48,width:library,height:innerHeight-48});exact('.footage-inspector-panel',{x:innerWidth-inspector,y:48,width:inspector,height:innerHeight-48});}
    else if(!scene) for(const selector of ['.footage-drawer','.footage-inspector-panel','.source-timeline-panel'])if(getComputedStyle(root.querySelector(selector)).display!=='none')issues.push('focus-visible '+selector);
    const takeColors=[0,1,2,3].map(i=>{const p=document.createElement('span');p.style.backgroundColor='var(--take-'+i+')';root.append(p);const c=getComputedStyle(p).backgroundColor;p.remove();return c;});
    const paintedBox=e=>{const b=e.getBoundingClientRect();let left=b.left,right=b.right,top=b.top,bottom=b.bottom;for(let p=e.parentElement;p;p=p.parentElement){const s=getComputedStyle(p),r=p.getBoundingClientRect();if(/hidden|auto|scroll|clip/.test(s.overflowX)){left=Math.max(left,r.left);right=Math.min(right,r.right);}if(/hidden|auto|scroll|clip/.test(s.overflowY)){top=Math.max(top,r.top);bottom=Math.min(bottom,r.bottom);}}return {left,right,top,bottom};};
    const allowed=['--ed-text','--ed-strong','--ed-body','--ed-secondary','--ed-tertiary','--ed-teal','--ed-on-teal','--ed-accent','--ed-amber','--ed-unsaved','--ed-danger','--ed-danger-text','--ed-white'].map(t=>{const p=document.createElement('span');p.style.color='var('+t+')';root.append(p);const c=getComputedStyle(p).color;p.remove();return c;});
    for(const e of root.querySelectorAll('*')){
      if(!visible(e))continue;const s=getComputedStyle(e),b=e.getBoundingClientRect();
      const label=e.getAttribute('aria-label')||e.className?.baseVal||String(e.className)||e.tagName;
      if(e instanceof HTMLElement && !e.closest('svg')){
        const size=parseFloat(s.fontSize);if(![11,12,13,15,20].includes(size))issues.push('font-size '+size+' '+label);
        if([...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim())){
          fonts.add(s.fontFamily);colors.add(s.color);
          if(!s.fontFamily.includes('IBM Plex'))issues.push('font '+label);
          if(!allowed.includes(s.color))issues.push('text-color '+s.color+' '+label);
        }
      }
      if(e.tagName==='BUTTON'){buttons++;if(![24,28,32,36].some(h=>Math.abs(h-b.height)<.2))issues.push('button-height '+b.height+' '+label);if(takeColors.includes(s.backgroundColor))issues.push('take-action-background '+label);}
      const region=e.closest('.editor-toolbar,.footage-drawer,.footage-preview,.source-timeline-panel,.cut-timeline,.footage-inspector-panel');
      if(region&&region!==e){
        const r=region.getBoundingClientRect(),v=paintedBox(e);if(v.right>v.left&&v.bottom>v.top&&(v.left<r.left-1||v.right>r.right+1||v.top<r.top-1||v.bottom>r.bottom+1))issues.push('outside-region '+label);
      }
    }
    for(const e of root.querySelectorAll('.editor-toolbar *,.monitor-toolbar *,.cut-source-badge')){
      if(!visible(e))continue;for(const n of e.childNodes){if(n.nodeType!==3||!n.textContent.trim())continue;const r=document.createRange();r.selectNodeContents(n);const tops=[...r.getClientRects()].filter(b=>b.width>0).map(b=>Math.round(b.top));if(new Set(tops).size>1)issues.push('wrapped '+e.className);}
    }
    for(const e of root.querySelectorAll('.range-handle,.overlay-add,.take-row-icons button,.trim-row button,.clip-trim-row button,.cut-block[data-focused=true] .cut-trim,.take-segment-count,.segment-drag,.scene-trim,.scene-block')){
      if(!visible(e))continue;const b=e.getBoundingClientRect();const p=paintedBox(e);if(scene&&(b.x+b.width/2<p.left||b.x+b.width/2>p.right||b.y+b.height/2<p.top||b.y+b.height/2>p.bottom))continue;targets++;if(b.width<24||b.height<24)issues.push('small-target '+e.className);
      // ENGINE-A: §2.4 — was hit-testing inert background beneath a modal
      if(modal&&!modal.contains(e))continue;
      const cx=b.x+b.width/2,cy=b.y+b.height/2;
      // Only the CAS layout pass permits intentional occlusion by its pinned alert.
      if (${String(alertOverlay)} && document.elementFromPoint(cx,cy)?.closest('.editor-notice')) continue;
      for(const [dx,dy] of [[0,0],[-9,-9],[9,9]]){const hit=document.elementFromPoint(cx+dx,cy+dy);if(hit!==e&&!e.contains(hit))issues.push('hit '+e.className+' '+dx+','+dy+' -> '+hit?.className);}
    }
    if(modal){
      const r=modal.getBoundingClientRect();
      for(const e of modal.querySelectorAll('button')){
        if(!visible(e))continue;buttons++;targets++;const b=e.getBoundingClientRect();
        if(b.width<24||b.height<24)issues.push('small-target modal-button');
        if(b.left<r.left||b.right>r.right||b.top<r.top||b.bottom>r.bottom||e.scrollWidth>e.clientWidth||e.scrollHeight>e.clientHeight)issues.push('outside-modal button');
        for(const [dx,dy] of [[0,0],[-9,-9],[9,9]]){const hit=document.elementFromPoint(b.x+b.width/2+dx,b.y+b.height/2+dy);if(hit!==e&&!e.contains(hit))issues.push('hit modal-button '+dx+','+dy);}
      }
    }
    if(document.documentElement.scrollWidth!==document.documentElement.clientWidth||document.documentElement.scrollHeight!==document.documentElement.clientHeight)issues.push('document-overflow');
    return {issues:[...new Set(issues)],buttons,targets,fonts:[...fonts],colors:[...colors]};
  })()`);
}
