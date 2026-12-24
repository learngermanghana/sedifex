import { BarcodeFormat, QRCodeWriter } from '@zxing/library'

export type Kind = 'text' | 'image' | 'shape' | 'qr'
export type TextColorSpan = { start:number; end:number; color:string }
export type Layer = { id: string; kind: Kind; x: number; y: number; w: number; h: number; value: string; color: string; size: number; font: string; align: 'left'|'center'|'right'; rotation: number; zoom: number; cropX: number; cropY: number; brightness: number; contrast: number; radius?: number; padding?: number; fill?: string; highlight?: string; highlightColor?: string; textColors?: TextColorSpan[]; mask?: 'left-diagonal'|'right-diagonal'; fit?: 'cover'|'contain'; fade?: number; role?: 'brand'|'footer'|'headline'|'category'|'description'|'logo' }
export type Design = { id: string; name: string; width: number; height: number; background: string; gradient: string; transparent: boolean; caption: string; link: string; layers: Layer[] }
export const formats = [['Instagram square',1080,1080],['Instagram portrait',1080,1350],['Story / WhatsApp Status',1080,1920],['Facebook / blog share',1200,630],['YouTube thumbnail',1280,720]] as const
export const templates = ['Editorial headline','News feature','Photo headline','Product promotion','Discount / sale','Event invitation','Service menu','Photo collage','Blank','Breaking news','Editorial split','Feature portrait','Bold bulletin'] as const
export const fonts = ['Arial','Georgia','Verdana','Trebuchet MS','Times New Roman','Courier New']
export function blogShareLink(storeId:string,slug:string,status:unknown):string {
  return status==='published'&&slug.trim()
    ? 'https://sedifex.com/public-blog/'+encodeURIComponent(storeId)+'/'+encodeURIComponent(slug)
    : ''
}
export const uid = () => crypto.randomUUID()
export const clamp = (n:number,min:number,max:number) => Math.min(max,Math.max(min,n))
export const makeLayer = (kind:Kind,x=.1,y=.1,w=.8,h=.2,value='',color='#743657',size=60):Layer => ({id:uid(),kind,x,y,w,h,value,color,size,font:'Arial',align:'center',rotation:0,zoom:1,cropX:0,cropY:0,brightness:100,contrast:100})
export type Story = {title:string; description?:string; brand?:string; category?:string; link?:string; image?:string; price?:string; secondImage?:string; logo?:string; footer?:string; accent?:string}
export function template(name:typeof templates[number],s:Story={title:'Your headline'}):Layer[] {
  const t=(x:number,y:number,w:number,h:number,value:string,color='#30212c',size=60)=>makeLayer('text',x,y,w,h,value,color,size)
  const p=(x:number,y:number,w:number,h:number,value='')=>makeLayer('image',x,y,w,h,value)
  const b=(x:number,y:number,w:number,h:number,color:string)=>makeLayer('shape',x,y,w,h,'',color)
  const brand=s.brand||'', category=s.category||'BUSINESS NEWS', desc=s.description||'', footer=s.link||s.footer||brand
  const accent=s.accent||'#a21840'
  const title=(x:number,y:number,w:number,h:number,color:string,size:number)=>({...t(x,y,w,h,s.title,color,size),role:'headline' as const,highlightColor:accent})
  const label=(x:number,y:number,w:number,h:number,value:string,color:string,size:number,role:Layer['role'])=>({...t(x,y,w,h,value,color,size),role})
  const logo=s.logo?[{...p(.04,.035,.19,.10,s.logo),fit:'contain' as const,role:'logo' as const}]:[]
  switch(name){
    case 'Editorial headline': return [p(0,0,1,.65,s.image),{...b(0,.43,1,.24,'#743657'),fade:1},{...b(.06,.56,.88,.34,'#fffaf7'),radius:65}, {...label(.56,.515,.38,.065,category,'#ffffff',31,'category'),fill:accent,radius:12,padding:8},title(.09,.61,.82,desc ? .19 : .25,'#43162b',86),...(desc?[label(.10,.81,.80,.055,desc,'#743657',30,'description')]:[]),label(.04,.925,.92,.05,footer,'#ffffff',27,'footer'),...logo]
    case 'News feature': return [p(0,0,1,.55,s.image),{...label(.025,.485,.41,.075,category,'#ffffff',35,'category'),fill:accent,padding:9,radius:5},b(0,.56,1,.35,'#ffffff'),title(.055,.59,.89,desc ? .23 : .29,'#25212a',86),...(desc?[label(.05,.83,.9,.06,desc,'#743657',30,'description')]:[]),b(0,.91,1,.09,'#0c253b'),label(.04,.925,.92,.05,footer,'#ffffff',28,'footer'),...logo]
    case 'Photo headline': return [p(0,0,1,1,s.image),{...b(0,.32,1,.68,'#171b26'),fade:1},label(.05,.64,.9,.06,category,'#e9bc5c',34,'category'),title(.05,.71,.9,.18,'#ffffff',82),label(.04,.92,.92,.05,footer,'#ffffff',27,'footer'),...logo]
    case 'Breaking news': return [p(0,0,1,.52,s.image),{...label(0,.455,.43,.075,s.category||'NEWS ALERT','#ffffff',37,'category'),fill:accent,padding:8},b(0,.53,1,.38,'#ffffff'),title(.045,.55,.91,desc ? .25 : .34,'#25212a',95),...(desc?[label(.05,.81,.9,.075,desc,accent,32,'description')]:[]),b(0,.91,1,.09,accent),label(.045,.925,.91,.05,footer,'#ffffff',29,'footer'),...logo]
    case 'Editorial split': return [{...p(0,0,.60,.60,s.image),mask:'left-diagonal'},{...p(.40,0,.60,.60,s.secondImage),mask:'right-diagonal'},{...b(0,.43,1,.20,'#743657'),fade:1},{...b(.06,.54,.88,.36,'#fffaf7'),radius:75},{...label(.56,.49,.38,.065,category,'#ffffff',31,'category'),fill:accent,padding:8},title(.09,.60,.82,.25,'#43162b',83),label(.04,.925,.92,.05,footer,'#ffffff',27,'footer'),...logo]
    case 'Feature portrait': return [p(0,0,1,.64,s.image),{...b(0,.40,1,.26,'#172a42'),fade:1},{...b(.07,.59,.86,.30,'#fffaf7'),radius:80},label(.10,.61,.80,.06,category,accent,31,'category'),title(.10,.68,.80,.18,'#172a42',79),label(.04,.92,.92,.055,footer,'#ffffff',27,'footer'),...logo]
    case 'Bold bulletin': return [p(0,0,1,.49,s.image),{...b(0,.40,1,.16,'#151923'),fade:1},{...label(.05,.46,.90,.09,category,'#ffffff',46,'category'),fill:accent,radius:20,padding:14},title(.05,.59,.90,.23,'#151923',100),...(desc?[{...label(.12,.82,.76,.07,desc,'#ffffff',33,'description'),fill:accent,radius:12,padding:6}]:[]),b(0,.92,1,.08,accent),label(.04,.935,.92,.045,footer,'#ffffff',26,'footer'),...logo]
    case 'Product promotion': return [p(.06,.04,.88,.51,s.image),t(.06,.56,.88,.075,'NEW ARRIVAL','#743657',34),title(.06,.64,.88,.13,'#30212c',60),t(.06,.78,.88,.10,s.price||'GHS 0.00','#743657',52),label(.06,.90,.88,.07,footer,'#30212c',28,'footer'),...logo]
    case 'Discount / sale': return [b(.05,.05,.9,.9,'#173b31'),label(.1,.12,.8,.12,brand,'#ffffff',38,'brand'),t(.1,.28,.8,.16,'SPECIAL OFFER','#ffffff',68),t(.1,.46,.8,.25,'30% OFF','#f9d78c',155),t(.1,.78,.8,.12,'Limited time only','#ffffff',44)]
    case 'Event invitation': return [b(.04,.04,.92,.92,'#efe3f4'),t(.12,.13,.76,.1,'YOU ARE INVITED','#6c467e',34),t(.1,.28,.8,.25,'Grand opening','#443252',94),t(.1,.58,.8,.14,'Date · Time · Venue','#443252',48),label(.1,.77,.8,.13,brand,'#6c467e',36,'brand')]
    case 'Service menu': return [b(0,0,1,.2,'#78573d'),t(.06,.04,.88,.12,'OUR SERVICES','#ffffff',72),t(.08,.28,.84,.48,'Service one\nService two\nService three','#30212c',56),label(.08,.81,.84,.12,footer,'#78573d',36,'footer'),...logo]
    case 'Photo collage': return [p(.03,.03,.455,.38,s.image),p(.515,.03,.455,.38),p(.03,.44,.455,.38),p(.515,.44,.455,.38),t(.03,.85,.94,.12,'Explore our collection')]
    default:return []
  }
}
export function fresh(brand:Story={title:'Your headline'}):Design{return {id:uid(),name:'Untitled design',width:1080,height:1080,background:'#743657',gradient:'',transparent:false,caption:'',link:'',layers:template('Editorial headline',brand)}}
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
// Source offsets are UTF-16 indices, matching textarea selectionStart/selectionEnd.
export type MappedLine = { text:string; offsets:number[] }
export function wrapMapped(ctx:Pick<CanvasRenderingContext2D,'measureText'>,value:string,width:number):MappedLine[]{
  const lines:MappedLine[]=[]
  let paragraphStart=0
  for(const paragraph of value.split('\n')){
    let text='',offsets:number[]=[]
    const flush=()=>{lines.push({text,offsets});text='';offsets=[]}
    for(const match of paragraph.matchAll(/\S+/g)){
      const word=match[0],start=paragraphStart+(match.index??0)
      if(text&&ctx.measureText(text+' '+word).width>width)flush()
      if(ctx.measureText(word).width>width){
        if(text)flush()
        let index=start
        for(const ch of word){
          if(text&&ctx.measureText(text+ch).width>width)flush()
          text+=ch
          for(let j=0;j<ch.length;j++)offsets.push(index+j)
          index+=ch.length
        }
      }else{
        if(text){text+=' ';offsets.push(start-1)}
        text+=word
        for(let j=0;j<word.length;j++)offsets.push(start+j)
      }
    }
    flush();paragraphStart+=paragraph.length+1
  }
  return lines
}
export function wrap(ctx:Pick<CanvasRenderingContext2D,'measureText'>,value:string,width:number){
  return wrapMapped(ctx,value,width).map(line=>line.text)
}
function compressColors(colors:(string|undefined)[]):TextColorSpan[]{
  const spans:TextColorSpan[]=[]
  for(let i=0;i<colors.length;i++){
    const color=colors[i];if(!color)continue
    const last=spans[spans.length-1]
    if(last&&last.end===i&&last.color===color)last.end=i+1
    else spans.push({start:i,end:i+1,color})
  }
  return spans
}
function expandColors(layer:Pick<Layer,'value'|'textColors'|'highlight'|'highlightColor'|'color'>):(string|undefined)[]{
  const colors=Array<string|undefined>(layer.value.length).fill(undefined)
  if(layer.textColors!==undefined){
    for(const span of layer.textColors)for(let i=Math.max(0,span.start);i<Math.min(layer.value.length,span.end);i++)colors[i]=span.color
  }else if(layer.highlight?.trim()){
    const escaped=layer.highlight.trim().split(/\s+/).map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s+')
    for(const match of layer.value.matchAll(new RegExp(escaped,'giu'))){
      const start=match.index??0
      for(let i=start;i<start+match[0].length;i++)colors[i]=layer.highlightColor||layer.color
    }
  }
  return colors
}
export function selectedTextColor(layer:Layer,start:number,end:number,color?:string):TextColorSpan[]{
  const colors=expandColors(layer)
  for(let i=Math.max(0,start);i<Math.min(end,colors.length);i++)colors[i]=color
  return compressColors(colors)
}
// Preserve formatting before and after a contiguous edit; newly typed text
// uses the base colour unless explicitly formatted by the user.
export function editTextColors(layer:Layer,next:string):TextColorSpan[]{
  const old=layer.value,colors=expandColors(layer)
  let prefix=0,suffix=0
  while(prefix<old.length&&prefix<next.length&&old[prefix]===next[prefix])prefix++
  while(suffix<old.length-prefix&&suffix<next.length-prefix&&old[old.length-1-suffix]===next[next.length-1-suffix])suffix++
  return compressColors([...colors.slice(0,prefix),...Array<string|undefined>(next.length-prefix-suffix).fill(undefined),...(suffix?colors.slice(old.length-suffix):[])])
}
export function coloredRuns(line:MappedLine,layer:Layer,colors=expandColors(layer)){
  const runs:{text:string;color:string}[]=[]
  for(let i=0;i<line.text.length;i++){
    const color=colors[line.offsets[i]]||layer.color
    const last=runs[runs.length-1]
    if(last&&last.color===color)last.text+=line.text[i]
    else runs.push({text:line.text[i],color})
  }
  return runs
}
export function templateBackground(name:typeof templates[number]){
  return name==='Editorial headline'||name==='Editorial split'?'#743657':name==='Photo headline'?'#171b26':name==='Feature portrait'?'#172a42':'#f4ede7'
}
export function applyBrand(layers:Layer[],name:string,footer:string):Layer[]{
  return layers.map(l=>{
    if(l.kind!=='text')return l
    const placeholder=!l.value.trim()||/^your business$/i.test(l.value.trim())
    if(!placeholder)return l
    if(l.role==='footer'&&(footer||name))return {...l,value:footer||name,textColors:undefined,highlight:undefined}
    if(name&&(l.role==='brand'||/^your business$/i.test(l.value.trim())))return {...l,value:name,textColors:undefined,highlight:undefined}
    return l
  })
}
export function textRuns(line:string,phrase:string,offset:number,fullText:string){
  const text=fullText.toLowerCase(),needle=phrase.trim().replace(/\s+/g,' ').toLowerCase()
  if(!needle)return [{text:line,highlight:false}]
  const runs:{text:string;highlight:boolean}[]=[]
  let i=0
  while(i<line.length){
    const position=offset+i
    const match=text.lastIndexOf(needle,position)
    const highlighted=match>=0&&position<match+needle.length
    const last=runs[runs.length-1]
    if(last&&last.highlight===highlighted)last.text+=line[i]
    else runs.push({text:line[i],highlight:highlighted})
    i++
  }
  return runs
}
function roundedPath(ctx:CanvasRenderingContext2D,w:number,h:number,r:number){
  const radius=Math.max(0,Math.min(r,w/2,h/2))
  ctx.beginPath();ctx.moveTo(radius,0);ctx.lineTo(w-radius,0);ctx.quadraticCurveTo(w,0,w,radius);ctx.lineTo(w,h-radius);ctx.quadraticCurveTo(w,h,w-radius,h);ctx.lineTo(radius,h);ctx.quadraticCurveTo(0,h,0,h-radius);ctx.lineTo(0,radius);ctx.quadraticCurveTo(0,0,radius,0);ctx.closePath()
}
export async function draw(canvas:HTMLCanvasElement,d:Design,preview=false){
  canvas.width=d.width;canvas.height=d.height;const ctx=canvas.getContext('2d');if(!ctx)throw new Error('Canvas unavailable')
  if(!d.transparent){ctx.fillStyle=d.background;if(d.gradient){const g=ctx.createLinearGradient(0,0,d.width,d.height);g.addColorStop(0,d.background);g.addColorStop(1,d.gradient);ctx.fillStyle=g}ctx.fillRect(0,0,d.width,d.height)}
  let overflow=false
  for(const l of d.layers){const x=l.x*d.width,y=l.y*d.height,w=l.w*d.width,h=l.h*d.height
    ctx.save();ctx.translate(x+w/2,y+h/2);ctx.rotate(l.rotation*Math.PI/180);ctx.translate(-w/2,-h/2);roundedPath(ctx,w,h,l.radius||0);ctx.clip();if(l.mask){ctx.beginPath();if(l.mask==='left-diagonal'){ctx.moveTo(0,0);ctx.lineTo(w,0);ctx.lineTo(w*2/3,h);ctx.lineTo(0,h)}else{ctx.moveTo(w/3,0);ctx.lineTo(w,0);ctx.lineTo(w,h);ctx.lineTo(0,h)}ctx.closePath();ctx.clip()}
    if(l.kind==='shape'){if(l.fade){const g=ctx.createLinearGradient(0,0,0,h);g.addColorStop(0,l.color+'00');g.addColorStop(1,l.color+Math.round(l.fade*255).toString(16).padStart(2,'0'));ctx.fillStyle=g}else ctx.fillStyle=l.color;ctx.fillRect(0,0,w,h)}
    else if(l.kind==='image'){if(l.value){const img=await imageFrom(l.value);const scale=(l.fit==='contain'?Math.min(w/img.width,h/img.height):Math.max(w/img.width,h/img.height))*l.zoom,iw=img.width*scale,ih=img.height*scale;ctx.filter='brightness('+l.brightness+'%) contrast('+l.contrast+'%)';ctx.drawImage(img,(w-iw)*(l.cropX+1)/2,(h-ih)*(l.cropY+1)/2,iw,ih)}else if(preview){ctx.fillStyle='#ded7d6';ctx.fillRect(0,0,w,h);ctx.fillStyle='#625761';ctx.font='28px Arial';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText('Add photo',w/2,h/2,Math.max(1,w-12))}}
    else if(l.kind==='qr'){if(l.value){const s=Math.floor(Math.min(w,h));if(s<64)overflow=true;else{const m=new QRCodeWriter().encode(l.value,BarcodeFormat.QR_CODE,s,s,null);ctx.fillStyle='#ffffff';ctx.fillRect((w-s)/2,(h-s)/2,s,s);ctx.fillStyle='#000000';for(let yy=0;yy<m.getHeight();yy++)for(let xx=0;xx<m.getWidth();xx++)if(m.get(xx,yy))ctx.fillRect((w-s)/2+xx,(h-s)/2+yy,1,1)}}}
    else{
      if(l.fill){ctx.fillStyle=l.fill;ctx.fillRect(0,0,w,h)}
      const pad=Math.min(l.padding??8,w/3,h/3),innerW=Math.max(1,w-pad*2),innerH=Math.max(1,h-pad*2)
      let size=l.size;let rows:MappedLine[]=[]
      for(;size>=12;size-=2){ctx.font='700 '+size+'px "'+l.font+'"';rows=wrapMapped(ctx,l.value,innerW);if(rows.length*size*1.16<=innerH)break}
      size=Math.max(12,size);ctx.font='700 '+size+'px "'+l.font+'"';rows=wrapMapped(ctx,l.value,innerW)
      if(rows.length*size*1.16>innerH)overflow=true
      ctx.textAlign='left';ctx.textBaseline='middle'
      const colors=expandColors(l)
      rows.forEach((row,i)=>{
        const rowWidth=ctx.measureText(row.text).width
        let tx=l.align==='left'?pad:l.align==='right'?w-pad-rowWidth:(w-rowWidth)/2
        const y=h/2+(i-(rows.length-1)/2)*size*1.16
        const baseX=tx;let painted=''
        for(const run of coloredRuns(row,l,colors)){ctx.fillStyle=run.color;ctx.fillText(run.text,baseX+ctx.measureText(painted).width,y);painted+=run.text}
      })
    }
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
    if((l.radius!==undefined&&!num(l.radius,0,300))||(l.padding!==undefined&&!num(l.padding,0,150))||(l.fill!==undefined&&l.fill!==''&&!color(l.fill))||(l.highlight!==undefined&&!str(l.highlight,500))||(l.highlightColor!==undefined&&!color(l.highlightColor))||(l.fade!==undefined&&!num(l.fade,0,1))||(l.mask!==undefined&&!['left-diagonal','right-diagonal'].includes(l.mask))||(l.fit!==undefined&&!['cover','contain'].includes(l.fit))||(l.role!==undefined&&!['brand','footer','headline','category','description','logo'].includes(l.role)))throw new Error('Invalid layer style')
    if(l.textColors!==undefined){
      if(l.kind!=='text'||!Array.isArray(l.textColors)||l.textColors.length>5000)throw new Error('Invalid text colours')
      let previousEnd=0
      for(const span of l.textColors){
        if(!span||!Number.isInteger(span.start)||!Number.isInteger(span.end)||span.start<previousEnd||span.end<=span.start||span.end>l.value.length||!color(span.color))throw new Error('Invalid text colour range')
        previousEnd=span.end
      }
    }
    if(l.kind==='image'&&l.value&&!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(l.value))throw new Error('Only local embedded images are supported');if(l.kind==='qr'&&l.value.length>500)throw new Error('QR text too long')}
  return {...d,id:uid(),layers:d.layers.map(l=>({...l,id:uid()}))}
}
