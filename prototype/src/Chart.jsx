import { useEffect, useRef, useState } from 'react';
import * as ec from 'echarts/core';
import { BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { time, date, duration } from './data';
ec.use([BarChart, GridComponent, TooltipComponent, CanvasRenderer]);

function useChart(ref,option) {
  const chart=useRef();
  useEffect(()=>{
    const inst=ec.init(ref.current);
    chart.current=inst;
    const resize=new ResizeObserver(()=>inst.resize());
    resize.observe(ref.current);
    return ()=>{resize.disconnect();inst.dispose()};
  },[]);
  useEffect(()=>{chart.current.setOption(option,true)},[option]);
}

export function Histogram({rows,start,end,interval,light,onRange}) {
  const el=useRef();
  const [drag,setDrag]=useState(null);
  const colors=light?{INFO:'#17ab97',DEBUG:'#748be6',WARN:'#e89e30',ERROR:'#ef615f',UNKNOWN:'#a3acba'}:
    {INFO:'#33c4b2',DEBUG:'#748cde',WARN:'#f2b65e',ERROR:'#fc747c',UNKNOWN:'#7b8292'};
  const step=interval||Math.max(1,Math.ceil((end-start)/120));
  const n=Math.ceil((end-start)/step);
  const groups=Object.keys(colors).map(name=>({name,data:Array(n).fill(0),type:'bar',stack:'all',barCategoryGap:'26%',itemStyle:{color:colors[name]}}));
  const byLevel=Object.fromEntries(groups.map(g=>[g.name,g.data]));
  for(const r of rows) if(r.ts!=null&&r.ts>=start&&r.ts<end) (byLevel[r.level]||byLevel.UNKNOWN)[Math.floor((r.ts-start)/step)]++;
  const label=v=>({color:light?'#647182':'#8d99ab',fontSize:11,fontFamily:'Inter',margin:10,...v});
  const ticks=Array.from({length:n},(_,i)=>{
    const ms=start+i*step;
    return end-start>86400000?date(ms).slice(5):time(ms,step<60000).slice(0,step<60000?8:5);
  });
  useChart(el,{
    animation:false,grid:{left:40,right:13,bottom:28,top:8},
    tooltip:{trigger:'axis',confine:true,axisPointer:{type:'shadow'},backgroundColor:light?'#fff':'#20262e',borderColor:light?'#c4cdd5':'#39424e',textStyle:{color:light?'#29313b':'#f2f4f7',fontSize:12},formatter:p=>p[0].axisValue+'<br/>'+p.filter(t=>t.value).map(t=>t.marker+' '+t.seriesName+'　'+t.value).join('<br/>')},
    xAxis:{type:'category',data:ticks,axisTick:{show:false},axisLine:{show:false},axisLabel:label({interval:Math.max(0,Math.round(n/10)-1),hideOverlap:true})},
    yAxis:{type:'value',splitNumber:3,minInterval:1,axisLabel:label(),splitLine:{lineStyle:{type:'dashed',color:light?'#dbe2e8':'#303842'}}},
    series:groups.filter(g=>g.data.some(Boolean))
  });
  function x(e) {
    return Math.max(0,Math.min(1,(e.clientX-e.currentTarget.getBoundingClientRect().left-40)/(e.currentTarget.clientWidth-53)));
  }
  return <div className="histogram" aria-label="拖动选择时间范围" onPointerDown={e=>{
    if(e.button!==0)return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag([x(e),x(e)]);
  }} onPointerMove={e=>{if(drag)setDrag([drag[0],x(e)])}} onPointerCancel={()=>setDrag(null)} onPointerUp={e=>{
    if(!drag)return;
    const a=Math.min(drag[0],x(e)),b=Math.max(drag[0],x(e));
    const first=Math.min(n-1,Math.floor(a*n)),last=Math.min(n-1,Math.floor(b*n));
    onRange([start+first*step,Math.min(end,start+(last+1)*step)]);
    setDrag(null);
  }}>
    <div className="canvas" ref={el}/>
    {drag&&<div className="brush"><div style={{left:Math.min(...drag)*100+'%',width:Math.abs(drag[0]-drag[1])*100+'%'}}/></div>}
  </div>
}

export function Waterfall({rows,light}) {
  const el=useRef();
  const start=Math.min(...rows.map(r=>r.ts-(r.ms||0)));
  const text=light?'#506075':'#bac5d1';
  useChart(el,{animation:false,grid:{left:100,right:70,top:8,bottom:29},
    xAxis:{type:'value',splitNumber:3,axisLabel:{fontSize:10,color:text},splitLine:{lineStyle:{color:light?'#dbe2e8':'#303842'}}},
    yAxis:{type:'category',inverse:true,data:rows.map(r=>r.service),axisTick:{show:false},axisLine:{show:false},axisLabel:{fontSize:11,color:text,width:90,overflow:'truncate'}},
    series:[{type:'bar',stack:'trace',itemStyle:{color:'transparent'},data:rows.map(r=>r.ts-(r.ms||0)-start)},
    {type:'bar',stack:'trace',barMaxWidth:12,barMinHeight:2,label:{show:true,position:'right',color:text,fontSize:10,formatter:p=>duration(rows[p.dataIndex].ms)},data:rows.map(r=>({value:r.ms||0,itemStyle:{color:r.kind==='sql'?'#a58af6':'#36c4b0',borderRadius:3}}))}]});
  return <div ref={el} style={{height:rows.length*34+54}}/>;
}
