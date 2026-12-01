import { BarcodeFormat, QRCodeWriter } from '@zxing/library'

export type Kind = 'text' | 'image' | 'shape' | 'qr'
export type Layer = { id: string; kind: Kind; x: number; y: number; w: number; h: number; value: string; color: string; size: number; font: string; align: 'left'|'center'|'right'; rotation: number; zoom: number; cropX: number; cropY: number; brightness: number; contrast: number }
export type Design = { id: string; name: string; width: number; height: number; background: string; gradient: string; transparent: boolean; caption: string; link: string; layers: Layer[] }
export const formats = [['Instagram square',1080,1080],['Instagram portrait',1080,1350],['Story / WhatsApp Status',1080,1920],['Facebook / blog share',1200,630],['YouTube thumbnail',1280,720]] as const
export const templates = ['Editorial headline','News feature','Photo headline','Product promotion','Discount / sale','Event invitation','Service menu','Photo collage','Blank'] as const
export const fonts = ['Arial','Georgia','Verdana','Trebuchet MS','Times New Roman','Courier New']
export function blogShareLink(storeId:string,slug:string,status:unknown):string {
  return status==='published'&&slug.trim()
    ? 'https://sedifex.com/public-blog/'+encodeURIComponent(storeId)+'/'+encodeURIComponent(slug)
    : ''
}
export const uid = () => crypto.randomUUID()
export const clamp = (n:number,min:number,max:number) => Math.min(max,Math.max(min,n))
export const makeLayer = (kind:Kind,x=.1,y=.1,w=.8,h=.2,value='',color='#743657',size=60):Layer => ({id:uid(),kind,x,y,w,h,value,color,size,font:'Arial',align:'center',rotation:0,zoom:1,cropX:0,cropY:0,brightness:100,contrast:100})
export type Story = {title:string; description?:string; brand?:string; category?:string; link?:string; image?:string; price?:string}
export function template(name:typeof templates[number],s:Story={title:'Your headline'}):Layer[] {
  const t=(x:number,y:number,w:number,h:number,value:string,color='#30212c',size=60)=>makeLayer('text',x,y,w,h,value,color,size)
  const p=(x:number,y:number,w:number,h:number,value='')=>makeLayer('image',x,y,w,h,value)
  const b=(x:number,y:number,w:number,h:number,color:string)=>makeLayer('shape',x,y,w,h,'',color)
  const brand=s.brand||'YOUR BUSINESS', category=s.category||'BUSINESS NEWS', desc=s.description||'Read the full story', footer=s.link||brand
  switch(name){
    case 'Editorial headline': return [p(.025,.025,.95,.58,s.image),b(.025,.62,.95,.28,'#fff8f2'),b(.04,.59,.45,.06,'#a21840'),t(.05,.595,.43,.045,category,'#ffffff',34),t(.06,.66,.88,.21,s.title,'#43162b',86),t(.04,.92,.92,.055,footer,'#ffffff',27)]
    case 'News feature': return [b(0,0,1,.12,'#0c253b'),t(.04,.02,.92,.08,brand,'#ffffff',42),p(.04,.15,.92,.43,s.image),t(.04,.60,.92,.19,s.title,'#30212c',76),t(.04,.80,.92,.09,desc,'#743657',32),b(0,.91,1,.09,'#0c253b'),t(.04,.925,.92,.055,footer,'#ffffff',26)]
    case 'Photo headline': return [p(0,0,1,.72,s.image),b(0,.62,1,.38,'#171b26'),t(.04,.64,.92,.06,category,'#e9bc5c',34),t(.04,.71,.92,.18,s.title,'#ffffff',82),t(.04,.92,.92,.05,footer,'#ffffff',27)]
    case 'Product promotion': return [p(.06,.04,.88,.51,s.image),t(.06,.56,.88,.075,'NEW ARRIVAL','#743657',34),t(.06,.64,.88,.13,s.title),t(.06,.78,.88,.10,s.price||'GHS 0.00','#743657',52),t(.06,.90,.88,.07,'SHOP NOW · '+footer,'#30212c',28)]
    case 'Discount / sale': return [b(.05,.05,.9,.9,'#173b31'),t(.1,.12,.8,.12,brand,'#ffffff',38),t(.1,.28,.8,.16,'SPECIAL OFFER','#ffffff',68),t(.1,.46,.8,.25,'30% OFF','#f9d78c',155),t(.1,.78,.8,.12,'Limited time only','#ffffff',44)]
    case 'Event invitation': return [b(.04,.04,.92,.92,'#efe3f4'),t(.12,.13,.76,.1,'YOU ARE INVITED','#6c467e',34),t(.1,.28,.8,.25,'Grand opening','#443252',94),t(.1,.58,.8,.14,'Date · Time · Venue','#443252',48),t(.1,.77,.8,.13,brand,'#6c467e',36)]
    case 'Service menu': return [b(0,0,1,.2,'#78573d'),t(.06,.04,.88,.12,'OUR SERVICES','#ffffff',72),t(.08,.28,.84,.48,'Service one\nService two\nService three','#30212c',56),t(.08,.81,.84,.12,'BOOK NOW · '+brand,'#78573d',36)]
    case 'Photo collage': return [p(.03,.03,.455,.38,s.image),p(.515,.03,.455,.38),p(.03,.44,.455,.38),p(.515,.44,.455,.38),t(.03,.85,.94,.12,'Explore our collection')]
    default:return []
  }
}
export function fresh():Design{return {id:uid(),name:'Untitled design',width:1080,height:1080,background:'#743657',gradient:'',transparent:false,caption:'',link:'',layers:template('Editorial headline')}}
type RecordEntry={key:string;scope:string;design:Design;updated:number}
function database():Promise<IDBDatabase>{return new Promise((resolve,reject)=>{const req=indexedDB.open('sedifex-design-studio',1);req.onupgradeneeded=()=>{const s=req.result.createObjectStore('projects',{keyPath:'key'});s.createIndex('scope','scope')};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);req.onblocked=()=>reject(new Error('Local database blocked'))})}
let queue:Promise<unknown>=Promise.resolve()
export function storage(scope:string,action:'read'|'put'|'delete',design?:Design):Promise<Design[]>{
  const task=queue.catch(()=>undefined).then(async()=>{const db=await database();try{return await new Promise<Design[]>((resolve,reject)=>{const tx=db.transaction('projects',action==='read'?'readonly':'readwrite');const s=tx.objectStore('projects');let rows:RecordEntry[]=[];if(action==='read'){const r=s.index('scope').getAll(scope);r.onsuccess=()=>{rows=r.result as RecordEntry[]}}else if(design){const key=JSON.stringify([scope,design.id]);if(action==='put')s.put({key,scope,design,updated:Date.now()});else s.delete(key)}tx.oncomplete=()=>resolve(rows.sort((a,b)=>a.updated-b.updated).map(r=>r.design));tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)})}finally{db.close()}})
  queue=task;return task
}
function imageFrom(src:string):Promise<HTMLImageElement>{return new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('Cannot open image'));img.src=src})}
export async function localImage(blob:Blob){
  if(!['image/png','image/jpeg','image/webp','image/gif','image/bmp'].includes(blob.type)||blob.size>15*1024*1024)throw new Error('Choose PNG, JPEG, WebP, GIF or BMP under 15 MB.')
  const url=URL.createObjectURL(blob)
  try{const img=await imageFrom(url);if(img.width*img.height>40_000_000)throw new Error('Resize this large image first.');const scale=Math.min(1,1800/Math.max(img.width,img.height));const c=document.createElement('canvas');c.width=Math.max(1,Math.round(img.width*scale));c.height=Math.max(1,Math.round(img.height*scale));const ctx=c.getContext('2d');if(!ctx)throw new Error('Canvas unavailable.');ctx.drawImage(img,0,0,c.width,c.height);return c.toDataURL('image/webp',.88)}finally{URL.revokeObjectURL(url)}
}
export async function remoteImage(url:string){const parsed=new URL(url,window.location.origin);if(!['https:','http:'].includes(parsed.protocol))throw new Error('Unsupported image URL');const response=await fetch(parsed,{credentials:'omit',referrerPolicy:'no-referrer'});if(!response.ok)throw new Error('Cannot read existing image');return localImage(await response.blob())}
export function wrap(ctx:Pick<CanvasRenderingContext2D,'measureText'>,value:string,width:number){
  const lines:string[]=[]
  for(const para of value.split('\n')){let line='';for(const word of para.split(/\s+/)){if(line&&ctx.measureText(line+' '+word).width>width){lines.push(line);line=''}if(ctx.measureText(word).width>width){if(line){lines.push(line);line=''}for(const ch of word){if(line&&ctx.measureText(line+ch).width>width){lines.push(line);line=''}line+=ch}}else line=line?line+' '+word:word}lines.push(line)}
  return lines
}
export async function draw(canvas:HTMLCanvasElement,d:Design,preview=false){
  canvas.width=d.width;canvas.height=d.height;const ctx=canvas.getContext('2d');if(!ctx)throw new Error('Canvas unavailable')
  if(!d.transparent){ctx.fillStyle=d.background;if(d.gradient){const g=ctx.createLinearGradient(0,0,d.width,d.height);g.addColorStop(0,d.background);g.addColorStop(1,d.gradient);ctx.fillStyle=g}ctx.fillRect(0,0,d.width,d.height)}
  let overflow=false
  for(const l of d.layers){const x=l.x*d.width,y=l.y*d.height,w=l.w*d.width,h=l.h*d.height
    ctx.save();ctx.translate(x+w/2,y+h/2);ctx.rotate(l.rotation*Math.PI/180);ctx.translate(-w/2,-h/2);ctx.beginPath();ctx.rect(0,0,w,h);ctx.clip()
    if(l.kind==='shape'){ctx.fillStyle=l.color;ctx.fillRect(0,0,w,h)}
    else if(l.kind==='image'){if(l.value){const img=await imageFrom(l.value);const scale=Math.max(w/img.width,h/img.height)*l.zoom,iw=img.width*scale,ih=img.height*scale;ctx.filter='brightness('+l.brightness+'%) contrast('+l.contrast+'%)';ctx.drawImage(img,(w-iw)*(l.cropX+1)/2,(h-ih)*(l.cropY+1)/2,iw,ih)}else if(preview){ctx.fillStyle='#ded7d6';ctx.fillRect(0,0,w,h);ctx.fillStyle='#625761';ctx.font='28px Arial';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('Add photo',w/2,h/2,Math.max(1,w-12))}}
    else if(l.kind==='qr'){if(l.value){const s=Math.floor(Math.min(w,h));if(s<64)overflow=true;else{const m=new QRCodeWriter().encode(l.value,BarcodeFormat.QR_CODE,s,s);ctx.fillStyle='#ffffff';ctx.fillRect((w-s)/2,(h-s)/2,s,s);ctx.fillStyle='#000000';for(let yy=0;yy<m.getHeight();yy++)for(let xx=0;xx<m.getWidth();xx++)if(m.get(xx,yy))ctx.fillRect((w-s)/2+xx,(h-s)/2+yy,1,1)}}}
    else{let size=l.size;let rows:string[]=[];for(;size>=12;size-=2){ctx.font='700 '+size+'px "'+l.font+'"';rows=wrap(ctx,l.value,Math.max(1,w-12));if(rows.length*size*1.2<=h)break}size=Math.max(12,size);ctx.font='700 '+size+'px "'+l.font+'"';rows=wrap(ctx,l.value,Math.max(1,w-12));if(rows.length*size*1.2>h)overflow=true;ctx.textAlign=l.align;ctx.textBaseline='middle';ctx.fillStyle=l.color;const tx=l.align==='left'?6:l.align==='right'?w-6:w/2;rows.forEach((row,i)=>ctx.fillText(row,tx,h/2+(i-(rows.length-1)/2)*size*1.2,Math.max(1,w-12)))}
    ctx.restore()
  }
  return overflow
}
export function download(blob:Blob,name:string){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
export function importDesign(value:unknown):Design{
  if(!value||typeof value!=='object')throw new Error('Invalid project')
  const d=value as Design
  const str=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length<=max
  const num=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max
  const color=(v:unknown)=>typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v)
  if(!str(d.name,100)||!num(d.width,320,3000)||!num(d.height,320,3000)||!color(d.background)||!(d.gradient===''||color(d.gradient))||typeof d.transparent!=='boolean'||!str(d.caption,5000)||!str(d.link,2000)||!Array.isArray(d.layers)||d.layers.length>40)throw new Error('Invalid project settings')
  for(const l of d.layers){if(!l||!['text','image','shape','qr'].includes(l.kind)||!str(l.value,l.kind==='image'?12_000_000:5000)||!color(l.color)||!num(l.x,0,1)||!num(l.y,0,1)||!num(l.w,.03,1)||!num(l.h,.03,1)||l.x+l.w>1.001||l.y+l.h>1.001||!num(l.size,12,200)||!fonts.includes(l.font)||!['left','center','right'].includes(l.align)||!num(l.rotation,-180,180)||!num(l.zoom,1,3)||!num(l.cropX,-1,1)||!num(l.cropY,-1,1)||!num(l.brightness,30,200)||!num(l.contrast,30,200))throw new Error('Invalid layer settings')
    if(l.kind==='image'&&l.value&&!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(l.value))throw new Error('Only local embedded images are supported');if(l.kind==='qr'&&l.value.length>500)throw new Error('QR text too long')}
  return {...d,id:uid(),layers:d.layers.map(l=>({...l,id:uid()}))}
}
