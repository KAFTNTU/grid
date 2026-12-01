/* Leica GSI and conservative laser detection. Also usable from Node tests. */
(function(root){
'use strict';
const COMMAND='GET/M/WI21/WI22/WI31/WI81/WI82/WI83';
const units={0:.001,1:.0003048,6:.0001,7:.00003048,8:.00001};
function parseGSI(line){
  const words={};
  for(const token of line.trim().replace(/^\*/, '').split(/\s+/)){
    const m=/^(\d{2})([\d.]{3})([\d.])([+-])([A-Za-z0-9.]{8}|[A-Za-z0-9.]{16})$/.exec(token);
    if(!m) continue;
    if(words[m[1]]) throw Error('Повторене поле GSI '+m[1]);
    words[m[1]]={unit:m[3],sign:m[4],data:m[5]};
  }
  const distance=id=>{const w=words[id]; if(!w||!(w.unit in units)||!/^\d+$/.test(w.data)||!Number.isSafeInteger(Number(w.data))) throw Error('Неправильне або відсутнє поле WI'+id); return (w.sign==='-'?-1:1)*Number(w.data)*units[w.unit];};
  const x=distance('81'),y=distance('82'),z=distance('83');
  const slope=words['31']?distance('31'):null;
  if(slope!==null&&slope<=0) throw Error('Некоректна відстань');
  return {x,y,z,slope,ptId:words['11']?.data.replace(/^0+(?=.)/,'')||'',hz:words['21']?words['21'].sign+words['21'].data:null,v:words['22']?words['22'].sign+words['22'].data:null,raw:line};
}
class SerialLink {
  constructor(onLog=()=>{},onState=()=>{}){Object.assign(this,{onLog,onState,port:null,reader:null,writer:null,pending:null,buffer:'',fault:false,closing:false,opening:false});}
  get ready(){return !!this.port && !!this.writer && !this.closing && !this.fault;}
  async connect(options){
    if(this.port||this.opening) throw Error('Порт уже відкрито');
    this.opening=true; let port;
    try{port=await navigator.serial.requestPort(); await port.open(options); this.port=port; this.fault=false; this.buffer=''; this.writer=port.writable.getWriter(); this.reader=port.readable.getReader(); this.onState('connected'); this.readTask=this.read();}
    catch(e){if(this.port) await this.close(); throw e;}finally{this.opening=false;}
  }
  reject(e){if(this.pending){const p=this.pending;this.pending=null;clearTimeout(p.timer);p.reject(e);}}
  fail(e){this.fault=true;this.reject(e);this.onState('fault');this.onLog('ERR',e.message);}
  feed(chunk){
    this.buffer+=chunk;
    if(this.buffer.length>65536){this.buffer='';this.fail(Error('Переповнення буфера GSI'));return;}
    const lines=this.buffer.split(/[\r\n]+/);this.buffer=lines.pop();
    for(const raw of lines){const line=raw.trim();if(!line)continue;this.onLog('RX',line);if(!this.pending)continue;
      if(/^(@|ERROR|ERR\b)/i.test(line)){this.fail(Error('Leica: '+line));continue;}
      if(!/(?:^|\s)\*?(?:81|82|83)[\d.]{4}[+-]/.test(line))continue;
      try{const result=parseGSI(line);if(this.pending.requireSlope&&result.slope===null)throw Error('Немає WI31 (свіжа відстань)');const p=this.pending;this.pending=null;clearTimeout(p.timer);p.resolve(result);}catch(e){this.fail(e);}
    }
  }
  async read(){const decoder=new TextDecoder();try{while(!this.closing){const {value,done}=await this.reader.read();if(done)break;if(value)this.feed(decoder.decode(value,{stream:true}));}if(!this.closing)this.fail(Error('Зв’язок з приладом перервано'));}catch(e){if(!this.closing)this.fail(e);}finally{try{this.reader?.releaseLock();}catch{}this.reader=null;}}
  measure(command=COMMAND,ending='\r\n',timeout=15000){
    if(!this.ready||this.pending)return Promise.reject(Error('Порт не готовий або вже виконується вимірювання'));
    if(!/^GET\/M(?:\/WI\d{2})+$/.test(command)||!['81','82','83','31'].every(id=>command.split('/').includes('WI'+id)))return Promise.reject(Error('Потрібна GET/M з WI31, WI81, WI82, WI83'));
    this.buffer='';
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.fail(Error('Тайм-аут Leica. Перепідключіть порт перед повтором.')),timeout);
      this.pending={resolve,reject,timer,requireSlope:true};this.onLog('TX',command);
      try{this.writer.write(new TextEncoder().encode(command+ending)).catch(e=>this.fail(e));}catch(e){this.fail(e);}
    });
  }
  async close(){if(this.closing)return;this.closing=true;this.reject(Error('Порт закрито'));try{await this.reader?.cancel();}catch{}try{await this.readTask;}catch{}try{this.writer?.releaseLock();}catch{}try{await this.port?.close();}catch(e){this.onLog('ERR',e.message);}this.port=null;this.writer=null;this.buffer='';this.fault=false;this.closing=false;this.onState('disconnected');}
}
// Search connected components, not the brightest single pixel. Coordinates in analysis pixels.
function findSpot(img,bg,roi,threshold=205,mode='red'){
  const {width:w,height:h,data:d}=img;const x0=Math.max(0,Math.floor(roi.x0)),x1=Math.min(w-1,Math.ceil(roi.x1)),y0=Math.max(0,Math.floor(roi.y0)),y1=Math.min(h-1,Math.ceil(roi.y1));
  const rw=x1-x0+1,rh=y1-y0+1;if(rw<=0||rh<=0)return {reason:'Поза кадром'};
  const hasBg=bg&&bg.width===w&&bg.height===h,mask=new Uint8Array(rw*rh),bd=hasBg?bg.data:null;
  let count=0,changed=0;
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
    const i=(y*w+x)*4,r=d[i],g=d[i+1],b=d[i+2],lum=(r+g+b)/3,ch=r-Math.max(g,b);
    const red=r>=Math.max(150,threshold-20)&&ch>=55&&r>=g*1.3&&r>=b*1.25;
    const bright=lum>=threshold-10;
    if(bd){const old=(bd[i]+bd[i+1]+bd[i+2])/3;if(Math.abs(lum-old)>35)changed++;}
    if(!(mode==='red'?red:bright))continue;
    // Require appearance of a new red signal (or bright signal) relative to a laser-off reference.
    if(bd){const oldCh=bd[i]-Math.max(bd[i+1],bd[i+2]),oldLum=(bd[i]+bd[i+1]+bd[i+2])/3;if(mode==='red'?ch-oldCh<35||r-bd[i]<18:lum-oldLum<45)continue;}
    mask[(y-y0)*rw+x-x0]=1;count++;
  }
  if(hasBg&&changed>rw*rh*.18)return {reason:'Змінилося освітлення / фон'};
  if(count>Math.max(120,rw*rh*.018))return {reason:'Засвітка або велика червона область'};
  const spots=[];let oversized=false;
  for(let k=0;k<mask.length;k++)if(mask[k]){
    const queue=[k];mask[k]=0;let sx=0,sy=0,loX=Infinity,hiX=-1,loY=Infinity,hiY=-1,peak=0;
    for(let j=0;j<queue.length;j++){
      const q=queue[j],x=q%rw,y=Math.floor(q/rw);sx+=x;sy+=y;loX=Math.min(loX,x);hiX=Math.max(hiX,x);loY=Math.min(loY,y);hiY=Math.max(hiY,y);peak=Math.max(peak,d[((y+y0)*w+x+x0)*4]);
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){if(!dx&&!dy)continue;const nx=x+dx,ny=y+dy;if(nx<0||ny<0||nx>=rw||ny>=rh)continue;const n=ny*rw+nx;if(mask[n]){mask[n]=0;queue.push(n);}}
    }
    const area=queue.length,bw=hiX-loX+1,bh=hiY-loY+1,maxDim=Math.max(8,Math.round(w*.022)),maxArea=Math.max(45,Math.round(maxDim*maxDim*.55));
    if(area>maxArea||bw>maxDim||bh>maxDim){oversized=true;continue;}
    if(area<3||bw/bh>3||bh/bw>3||area/(bw*bh)<.30)continue;
    const x=x0+sx/area,y=y0+sy/area,rad=Math.ceil(Math.max(bw,bh)/2)+3;let ring=0,n=0,core=0;
    for(const q of queue){const i=((Math.floor(q/rw)+y0)*w+(q%rw)+x0)*4;core+=mode==='red'?d[i]-Math.max(d[i+1],d[i+2]):(d[i]+d[i+1]+d[i+2])/3;}
    for(let a=0;a<16;a++){const xx=Math.round(x+rad*Math.cos(a*Math.PI/8)),yy=Math.round(y+rad*Math.sin(a*Math.PI/8));if(xx<0||xx>=w||yy<0||yy>=h)continue;const i=(yy*w+xx)*4;ring+=mode==='red'?d[i]-Math.max(d[i+1],d[i+2]):(d[i]+d[i+1]+d[i+2])/3;n++;}
    if(n<8||core/area-ring/n<35)continue;
    spots.push({x,y,area,peak});
  }
  if(oversized||spots.length!==1)return {reason:oversized?'Завелика пляма / відблиск':spots.length>1?'Кілька світлових плям':'Лазер не знайдено'};
  return {spot:spots[0],reason:'Одна компактна пляма'};
}
function matchPoint(laser,grid){
  let best=null,d1=Infinity,d2=Infinity;
  for(const p of grid){const d=Math.hypot(p.x-laser.x,p.y-laser.y);if(d<d1){d2=d1;d1=d;best=p;}else if(d<d2)d2=d;}
  if(!best)return null;
  // Never accept a point close to the boundary between two nodes, even if capture circles overlap.
  if(d1>best.captureRadius||d1>0.6*d2)return null;
  return {...best,distance:d1};
}
const api={COMMAND,parseGSI,SerialLink,findSpot,matchPoint};if(typeof module!=='undefined')module.exports=api;else root.Leica=api;
})(typeof window!=='undefined'?window:globalThis);
