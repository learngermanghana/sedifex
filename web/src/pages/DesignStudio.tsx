import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { collection, doc, getDoc, getDocs, limit, query, where } from 'firebase/firestore'
import { db } from '../firebase'
import { useActiveStore } from '../hooks/useActiveStore'
import { useAuthUser } from '../hooks/useAuthUser'
import { selectedTextColor, editTextColors, applyBrand, templateBackground, blogShareLink, clamp, download, draw, fonts, formats, fresh, importDesign, localImage, makeLayer, remoteImage, storage, template, templates, uid } from './designStudioModel'
import type { Design, Layer, Story } from './designStudioModel'
import './DesignStudio.css'

type Asset={name:string;url:string;price?:string;description?:string}
type Brand={name:string;website:string;color:string;logo:string;contact?:string;social?:string}
const emptyBrand:Brand={name:'',website:'',color:'#743657',logo:''}
const str=(value:unknown)=>typeof value==='string'?value:''
function readBrand(scope:string):Brand{try{const b=JSON.parse(localStorage.getItem('sedifex-design-brand:'+scope)||'null') as Brand|null;return b&&typeof b.name==='string'&&typeof b.website==='string'&&typeof b.logo==='string'&&/^#[a-f0-9]{6}$/i.test(b.color)?b:emptyBrand}catch{return emptyBrand}}
function displayLink(link:string){try{return new URL(link).hostname}catch{return link}}
function brandFooter(b:Brand){return [displayLink(b.website),b.social,b.contact].filter(Boolean).join(' · ')||b.name}
function safeName(name:string){return name.trim().replace(/[^a-z0-9_-]+/gi,'-').slice(0,75)||'sedifex-design'}
function errorText(error:unknown){return error instanceof Error?error.message:'Something went wrong. Try again.'}

// Native textarea selection is accessible on desktop and mobile; keep the
// selection in state while the user opens the browser's colour picker.
function TextColourEditor({layer,accent,onEdit}:{layer:Layer;accent:string;onEdit:(patch:Partial<Layer>)=>void}){
  const [selection,setSelection]=useState({start:0,end:0})
  const [colour,setColour]=useState(layer.highlightColor||accent)
  const textarea=useRef<HTMLTextAreaElement>(null)
  const start=Math.min(selection.start,layer.value.length),end=Math.min(selection.end,layer.value.length)
  const hasSelection=end>start
  const capture=(field:HTMLTextAreaElement)=>setSelection({start:field.selectionStart,end:field.selectionEnd})
  function format(color?:string){
    if(!hasSelection)return
    onEdit({textColors:selectedTextColor(layer,start,end,color),highlight:undefined})
    textarea.current?.focus()
    textarea.current?.setSelectionRange(start,end)
  }
  return <div className="design-rich-text">
    <label>Text<textarea ref={textarea} rows={5} maxLength={5000} value={layer.value} onSelect={e=>capture(e.currentTarget)} onBlur={e=>capture(e.currentTarget)} onChange={e=>{const value=e.currentTarget.value;capture(e.currentTarget);onEdit({value,textColors:editTextColors(layer,value),highlight:undefined})}}/></label>
    <div className="design-text-format">
      <strong>Colour selected text</strong>
      <p>Select any words in the text box above, choose a colour and apply it. Repeat for as many words or sentences as you like.</p>
      <div role="status" className="design-text-selection">{hasSelection?<span>Selected: {layer.value.slice(start,end)}</span>:'No text selected'}</div>
      <div className="design-text-swatches" aria-label="Quick text colours">{Array.from(new Set([layer.color,accent,'#ffffff','#25212a','#743657','#e84c24','#64149c','#1565c0','#16834c'])).map(value=><button type="button" key={value} title={'Choose '+value} aria-label={'Choose colour '+value} aria-pressed={colour===value} style={{background:value}} onClick={()=>setColour(value)}/>)}</div>
      <label>Custom selected-text colour<input type="color" value={colour} onChange={e=>setColour(e.target.value)}/></label>
      <button type="button" className="design-primary" disabled={!hasSelection} onClick={()=>format(colour)}>Apply colour to selection</button>
      <button type="button" disabled={!hasSelection} onClick={()=>format()}>Reset selected text to base colour</button>
      <button type="button" disabled={!layer.textColors?.length&&!layer.highlight} onClick={()=>onEdit({textColors:[],highlight:undefined})}>Clear all text colours</button>
      <p>Use Colour below to change the base colour of the remaining text.</p>
    </div>
  </div>
}

function Editor({scope,storeId,postId}:{scope:string;storeId:string;postId:string}){
  const [design,setDesign]=useState<Design>(()=>{const b=readBrand(scope);return fresh({title:'Your headline',brand:b.name,footer:brandFooter(b),logo:b.logo,accent:b.color})})
  const [projects,setProjects]=useState<Design[]>([])
  const [ready,setReady]=useState(false)
  const [selected,setSelected]=useState('')
  const [past,setPast]=useState<Design[]>([])
  const [future,setFuture]=useState<Design[]>([])
  const [status,setStatus]=useState('Loading projects…')
  const [error,setError]=useState('')
  const [overflow,setOverflow]=useState(false)
  const [busy,setBusy]=useState(false)
  const [panel,setPanel]=useState('Templates')
  const [fileType,setFileType]=useState('image/png')
  const [quality,setQuality]=useState(.9)
  const [assets,setAssets]=useState<Asset[]>([])
  const [brand,setBrand]=useState<Brand>(()=>readBrand(scope))
  const [zoom,setZoom]=useState('fit')
  const [position,setPosition]=useState<{x:number;y:number}|null>(null)
  const [story,setStory]=useState<Story|null>(null)
  const canvas=useRef<HTMLCanvasElement>(null)
  const drag=useRef<{id:string;x:number;y:number;left:number;top:number;w:number;h:number;nextX:number;nextY:number}|null>(null)
  const current=useRef(design);current.current=design
  const sequence=useRef(0)
  const brandRef=useRef(brand);brandRef.current=brand
  const brandEdited=useRef(false)
  const l=design.layers.find(item=>item.id===selected)
  useEffect(()=>{let active=true;storage(scope,'read').then(saved=>{if(!active)return;setProjects(saved);if(saved.length)setDesign(saved[saved.length-1]);setReady(true);setStatus('Ready')}).catch(()=>{if(active){setReady(true);setStatus('Local storage unavailable');setError('Local storage is unavailable. Export project backups manually.')}});return()=>{active=false}},[scope])
  useEffect(()=>{
    let active=true
    getDoc(doc(db,'stores',storeId)).then(snap=>{
      if(!active||brandEdited.current)return
      const d=snap.data();if(!d)return
      const name=[d.displayName,d.company,d.name,d.companyName,d.storeName,d.businessName].map(str).find(Boolean)||''
      const website=[d.websiteUrl,d.website,d.publicWebsiteUrl].map(str).find(Boolean)||''
      const contact=[d.phone,d.phoneNumber,d.businessPhone,d.contactPhone].map(str).find(Boolean)||''
      setBrand(b=>({...b,name:b.name||name,website:b.website||website,contact:b.contact||contact}))
      const logoUrl=[d.logoUrl,d.logo,d.brandLogoUrl].map(str).find(Boolean)||''
      if(logoUrl&&!brandRef.current.logo)void remoteImage(logoUrl).then(logo=>{if(active&&!brandEdited.current)setBrand(b=>({...b,logo:b.logo||logo}))}).catch(()=>undefined)
    }).catch(()=>undefined)
    return()=>{active=false}
  },[storeId])
  useEffect(()=>{
    if(!ready||(!brand.name&&!brand.website&&!brand.contact&&!brand.social&&!brand.logo))return
    setDesign(d=>{let layers=applyBrand(d.layers,brand.name,brandFooter(brand));if(brand.logo&&d.name==='Untitled design'&&!layers.some(l=>l.role==='logo')&&layers.length<40&&layers.some(l=>l.role==='headline'&&l.value==='Your headline'))layers=[...layers,{...makeLayer('image',.04,.035,.19,.10,brand.logo),role:'logo',fit:'contain'}];return layers.length!==d.layers.length||layers.some((l,i)=>l!==d.layers[i])?{...d,layers}:d})
  },[ready,brand])
  useEffect(()=>{if(!ready)return;let active=true;setStatus('Saving…');storage(scope,'put',design).then(()=>{if(active){setProjects(p=>[...p.filter(v=>v.id!==design.id),design]);setStatus('Saved on this device')}}).catch(()=>{if(active){setStatus('Not saved');setError('Local storage failed or is full. Export a project backup.')}});return()=>{active=false}},[design,ready,scope])
  useEffect(()=>{let active=true;const temp=document.createElement('canvas');draw(temp,design,true).then(result=>{if(!active||!canvas.current)return;const c=canvas.current;c.width=temp.width;c.height=temp.height;c.getContext('2d')?.drawImage(temp,0,0);setOverflow(result)}).catch(()=>{if(active)setError('Unable to preview. Check images or QR text.')});return()=>{active=false}},[design])
  useEffect(()=>{
    if(!ready||!postId)return
    let active=true
    const seq=++sequence.current
    setBusy(true);setError('')
    async function loadPost(){
      try{
        const snap=await getDoc(doc(db,'blogPosts',postId))
        const post=snap.data()
        if(!post||post.storeId!==storeId)throw new Error('This blog post is not available in your workspace.')
        const link=blogShareLink(storeId,str(post.slug),post.status)
        const title=str(post.title)||'Blog article'
        const description=(str(post.excerpt)||str(post.metaDescription)).slice(0,350)
        let image='',warning=''
        const imageUrl=str(post.imageUrl)||str(post.ogImage)
        if(imageUrl){try{image=await remoteImage(imageUrl)}catch{warning='The existing image cannot be read by this browser. Upload a copy or use another photo.'}}
        if(!active||seq!==sequence.current)return
        const source:Story={title,description,category:(Array.isArray(post.tags)?str(post.tags[0]):'')||'BLOG / NEWS',brand:brandRef.current.name,link:displayLink(link),footer:brandFooter(brandRef.current),logo:brandRef.current.logo,accent:brandRef.current.color,image}
        const next={...fresh(),name:title.slice(0,100),background:'#743657',caption:[title,description,link].filter(Boolean).join('\n\n'),link,layers:template('Editorial headline',source)}
        setStory(source);setDesign(next);current.current=next;setSelected('');setPast([]);setFuture([]);setPanel('Templates');setError(warning||(!link?'This post is not published. You can create and export its graphic, but no public article link is added.':''))
      }catch(e){if(active&&seq===sequence.current)setError(errorText(e))}
      finally{if(active)setBusy(false)}
    }
    void loadPost()
    return()=>{active=false}
  },[ready,postId,storeId,scope])
  function change(next:Design){sequence.current++;setPast(p=>[...p.slice(-19),current.current]);setFuture([]);current.current=next;setDesign(next)}
  function patch(p:Partial<Design>){change({...current.current,...p})}
  function edit(p:Partial<Layer>,target=selected){change({...current.current,layers:current.current.layers.map(item=>item.id===target?{...item,...p}:item)})}
  function open(next:Design){sequence.current++;current.current=next;setDesign(next);setSelected('');setPast([]);setFuture([]);setStory(null)}
  function add(item:Layer){if(current.current.layers.length>=40){setError('Maximum 40 layers.');return}patch({layers:[...current.current.layers,item]});setSelected(item.id);setPanel('Layers')}
  function undo(){const next=past[past.length-1];if(next){sequence.current++;setFuture(f=>[current.current,...f]);setPast(p=>p.slice(0,-1));current.current=next;setDesign(next)}}
  function redo(){const next=future[0];if(next){sequence.current++;setPast(p=>[...p,current.current]);setFuture(f=>f.slice(1));current.current=next;setDesign(next)}}
  function applyTemplate(name:typeof templates[number]){
    const d=current.current
    const photos=d.layers.filter(v=>v.kind==='image'&&v.role!=='logo'&&v.value);const headline=d.layers.find(v=>v.role==='headline');const source:Story={title:headline?.value|| (d.name==='Untitled design'?'Your headline':d.name),description:d.layers.find(v=>v.role==='description')?.value??story?.description,brand:brand.name,category:d.layers.find(v=>v.role==='category')?.value||story?.category,link:displayLink(d.link),footer:brandFooter(brand),logo:brand.logo,accent:brand.color,image:photos[0]?.value||story?.image,secondImage:photos[1]?.value,price:story?.price}
    const layers=template(name,source).map(v=>{const previous=v.kind==='text'&&v.role?d.layers.find(old=>old.kind==='text'&&old.role===v.role&&old.value===v.value):undefined;return previous?{...v,color:previous.color,textColors:previous.textColors,highlight:previous.highlight,highlightColor:previous.highlightColor||v.highlightColor}:v});patch({background:templateBackground(name),transparent:false,gradient:'',layers});setSelected('')
  }
  function insertImages(sources:string[],target:string){
    const old=current.current;let layers=[...old.layers]
    for(const [index,value] of sources.entries()){
      const slot=(index===0?layers.find(item=>item.id===target&&item.kind==='image'):undefined)||layers.find(item=>item.kind==='image'&&!item.value)
      if(slot){layers=layers.map(item=>item.id===slot.id?{...item,value}:item);setSelected(slot.id)}
      else if(layers.length<40){const item=makeLayer('image',.15,.15,.7,.7,value);layers.push(item);setSelected(item.id)}
    }
    change({...old,layers});setPanel('Layers')
  }
  async function upload(files:FileList|null){
    if(!files?.length)return
    const seq=++sequence.current,target=selected;setBusy(true);setError('')
    try{const sources=await Promise.all(Array.from(files).slice(0,10).map(localImage));if(seq===sequence.current)insertImages(sources,target)}catch(e){if(seq===sequence.current)setError(errorText(e))}finally{setBusy(false)}
  }
  async function loadAssets(){
    setBusy(true);setError('')
    try{
      const results=await Promise.allSettled([getDocs(query(collection(db,'stores',storeId,'mediaAssets'),limit(100))),getDocs(query(collection(db,'products'),where('storeId','==',storeId),limit(100)))])
      const next:Asset[]=[]
      if(results[0].status==='fulfilled')for(const snap of results[0].value.docs){const d=snap.data();if(str(d.url))next.push({name:str(d.name)||'Media image',url:str(d.url)})}
      if(results[1].status==='fulfilled')for(const snap of results[1].value.docs){const d=snap.data();const url=str(d.imageUrl)||(Array.isArray(d.imageUrls)?str(d.imageUrls[0]):'');if(str(d.name))next.push({name:str(d.name),url,price:typeof d.price==='number'?((str(d.currency)||'GHS')+' '+d.price.toFixed(2)):undefined,description:str(d.description).slice(0,350)})}
      setAssets(next);if(results.some(v=>v.status==='rejected'))setError('Some media or products are unavailable with your permissions.')
    }catch(e){setError(errorText(e))}finally{setBusy(false)}
  }
  async function useAsset(asset:Asset,product=false){
    const seq=++sequence.current,target=selected;setBusy(true);setError('')
    let image=''
    try{
      if(asset.url){try{image=await remoteImage(asset.url)}catch{if(!product)throw new Error('Cannot read this image. Download it and upload a local copy.');setError('Product image unavailable. Add a local photo.')}}
      if(seq!==sequence.current)return
      if(product){const source={title:asset.name,price:asset.price,description:asset.description,brand:brand.name,link:displayLink(brand.website),footer:brandFooter(brand),logo:brand.logo,accent:brand.color,image};setStory(source);patch({name:asset.name.slice(0,100),link:brand.website,caption:[asset.name,asset.price,asset.description,brand.website].filter(Boolean).join('\n'),background:'#f4ede7',layers:template('Product promotion',source)});setSelected('')}
      else if(image)insertImages([image],target)
    }catch(e){if(seq===sequence.current)setError(errorText(e))}finally{setBusy(false)}
  }
  async function loadBrand(){
    setBusy(true);setError('')
    try{const snap=await getDoc(doc(db,'stores',storeId));const d=snap.data();if(!d)throw new Error('Business profile unavailable. Enter your brand manually.')
      const name=[d.displayName,d.company,d.name,d.companyName,d.storeName,d.businessName].map(str).find(Boolean)||''
      const website=[d.websiteUrl,d.website,d.publicWebsiteUrl].map(str).find(Boolean)||''
      const logoUrl=[d.logoUrl,d.logo,d.brandLogoUrl].map(str).find(Boolean)||''
      let logo=brand.logo
      if(logoUrl){try{logo=await remoteImage(logoUrl)}catch{setError('Logo could not be loaded. Upload a local copy.')}}
      brandEdited.current=true;setBrand(b=>({...b,name:name||b.name,website:website||b.website,logo,contact:[d.phone,d.phoneNumber,d.businessPhone,d.contactPhone].map(str).find(Boolean)||b.contact}))
    }catch(e){setError(errorText(e))}finally{setBusy(false)}
  }
  async function uploadLogo(file?:File){if(!file)return;brandEdited.current=true;setBusy(true);try{const logo=await localImage(file);setBrand(b=>({...b,logo}))}catch(e){setError(errorText(e))}finally{setBusy(false)}}
  function saveBrand(){try{localStorage.setItem('sedifex-design-brand:'+scope,JSON.stringify(brand));setStatus('Brand kit saved on this device')}catch{setError('Could not save brand kit. Local storage may be full.')}}
  function reorder(delta:number){const items=[...current.current.layers];const i=items.findIndex(item=>item.id===selected),j=i+delta;if(i<0||j<0||j>=items.length)return;[items[i],items[j]]=[items[j],items[i]];patch({layers:items})}
  function pointerDown(e:ReactPointerEvent<HTMLCanvasElement>){
    const rect=e.currentTarget.getBoundingClientRect();const x=(e.clientX-rect.left)/rect.width,y=(e.clientY-rect.top)/rect.height
    const item=[...design.layers].reverse().find(v=>{if(v.fade||x<v.x||x>v.x+v.w||y<v.y||y>v.y+v.h)return false;const rx=(x-v.x)/v.w,ry=(y-v.y)/v.h;return v.mask==='left-diagonal'?rx<=1-ry/3:v.mask==='right-diagonal'?rx>=(1-ry)/3:true})
    setSelected(item?.id||'');if(!item)return
    setPanel('Layers');e.currentTarget.setPointerCapture(e.pointerId);drag.current={id:item.id,x,y,left:item.x,top:item.y,w:item.w,h:item.h,nextX:item.x,nextY:item.y}
  }
  function pointerMove(e:ReactPointerEvent<HTMLCanvasElement>){const d=drag.current;if(!d)return;const rect=e.currentTarget.getBoundingClientRect();d.nextX=clamp(d.left+(e.clientX-rect.left)/rect.width-d.x,0,1-d.w);d.nextY=clamp(d.top+(e.clientY-rect.top)/rect.height-d.y,0,1-d.h);setPosition({x:d.nextX,y:d.nextY})}
  function pointerUp(){const d=drag.current;drag.current=null;setPosition(null);if(d&&(d.nextX!==d.left||d.nextY!==d.top))edit({x:d.nextX,y:d.nextY},d.id)}
  async function removeProject(item:Design){if(!window.confirm('Delete this local project?'))return;try{await storage(scope,'delete',item);const remaining=projects.filter(p=>p.id!==item.id);setProjects(remaining);if(design.id===item.id)open(remaining[remaining.length-1]||fresh())}catch(e){setError(errorText(e))}}
  async function importProject(file?:File){if(!file)return;try{if(file.size>40*1024*1024)throw new Error('Project exceeds 40 MB.');open(importDesign(JSON.parse(await file.text())))}catch(e){setError(errorText(e))}}
  async function renderFile(){const c=document.createElement('canvas');const clipped=await draw(c,current.current);if(clipped&&!window.confirm('Some text or QR content may be clipped. Export anyway?'))return null
    const blob=await new Promise<Blob>((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(new Error('Export failed')),fileType,quality))
    const ext=blob.type==='image/jpeg'?'jpg':blob.type==='image/webp'?'webp':'png'
    return new File([blob],safeName(current.current.name)+'.'+ext,{type:blob.type})
  }
  async function exportImage(share=false){setBusy(true);setError('');try{const file=await renderFile();if(!file)return;if(share&&navigator.canShare?.({files:[file]})){await navigator.share({files:[file],title:design.name,text:design.caption||design.link})}else{download(file,file.name);if(share)setStatus('Image downloaded. Share it manually with your caption.')}}catch(e){if(!(e instanceof Error&&e.name==='AbortError'))setError(errorText(e))}finally{setBusy(false)}}
  async function copy(value:string){try{await navigator.clipboard.writeText(value);setStatus('Copied to clipboard')}catch{setError('Clipboard unavailable. Select and copy the text manually.')}}
  function number(label:string,value:number,min:number,max:number,step:number,update:(n:number)=>void){return <label>{label}<input type="number" min={min} max={max} step={step} value={value} onChange={e=>{const n=e.target.valueAsNumber;if(Number.isFinite(n))update(clamp(n,min,max))}} /></label>}
  function slider(label:string,value:number,min:number,max:number,step:number,update:(n:number)=>void){return <label>{label} ({Math.round(value*100)/100})<input type="range" min={min} max={max} step={step} value={value} onChange={e=>update(Number(e.target.value))}/></label>}
  return <section className="design-studio" aria-label="Design Studio">
    <header><Link to="/media-library">← Media Manager</Link> · <Link to="/blog">Blog</Link><p className="design-eyebrow">CREATE WITH SEDIFEX</p><h1>Design Studio</h1><p>Create any social media graphic from your own photos, text and colours. No blog post or publication is required. Your website and blog remain unchanged.</p></header>
    <div className="design-topbar"><label>Project name<input maxLength={100} value={design.name} onChange={e=>patch({name:e.target.value})}/></label>{postId?<Link className="design-standalone-link" to="/design-studio">Open standalone studio</Link>:null}<button disabled={!ready||busy} onClick={()=>{open(fresh({title:'Your headline',brand:brand.name,footer:brandFooter(brand),logo:brand.logo,accent:brand.color}));setPanel('Templates');setError('')}}>New design</button><label className="design-quick-upload">Upload your own photos<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" multiple disabled={busy||!ready} onChange={e=>{void upload(e.target.files);e.target.value=''}}/></label><button disabled={!past.length} onClick={undo}>Undo</button><button disabled={!future.length} onClick={redo}>Redo</button><button onClick={()=>open({...design,id:uid(),name:(design.name+' copy').slice(0,100)})}>Duplicate</button><button className="design-primary" disabled={busy||!ready} onClick={()=>void exportImage()}>Download image</button></div>
    <p role="status" className="design-status">{busy?'Working…':status}{postId?' · Optional blog source (local copy)':''}</p>{error&&<p role="alert" className="design-error">{error}</p>}
    <div className="design-workspace">
      <nav className="design-tabs" aria-label="Design tools">{['Templates','Photos','Text','Elements','Brand kit','Projects','Share'].map(name=><button key={name} aria-pressed={panel===name} onClick={()=>setPanel(name)}>{name}</button>)}<button aria-pressed={panel==='Layers'} onClick={()=>setPanel('Layers')}>Layers</button></nav>
      <aside className="design-panel">
        {panel==='Templates'&&<><h2>Choose a layout</h2><p>Choose a template for any topic, upload your own photos, and edit the text. No blog article required. Applying a template replaces the layout; Undo restores it.</p><div className="design-templates">{templates.map((name,i)=><button key={name} disabled={busy} onClick={()=>applyTemplate(name)}><span className={'design-template-thumb design-template-'+i}><i/><b/><em/></span>{name}</button>)}</div><h3>Canvas</h3><label>Size<select value={formats.find(f=>f[1]===design.width&&f[2]===design.height)?.[0]||'Custom'} onChange={e=>{const f=formats.find(v=>v[0]===e.target.value);if(f)patch({width:f[1],height:f[2]})}}>{formats.map(f=><option key={f[0]}>{f[0]}</option>)}<option>Custom</option></select></label><div className="design-pair">{number('Width',design.width,320,3000,1,n=>patch({width:Math.round(n)}))}{number('Height',design.height,320,3000,1,n=>patch({height:Math.round(n)}))}</div><label>Background<input type="color" value={design.background} onChange={e=>patch({background:e.target.value})}/></label><label>Gradient end<input type="color" value={design.gradient||design.background} onChange={e=>patch({gradient:e.target.value})}/></label><button onClick={()=>patch({gradient:''})}>Remove gradient</button><label className="design-check"><input type="checkbox" checked={design.transparent} onChange={e=>patch({transparent:e.target.checked})}/>Transparent background</label></>}
        {panel==='Photos'&&<><h2>Photos</h2><label>Upload photos (up to 10)<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" multiple disabled={busy} onChange={e=>{void upload(e.target.files);e.target.value=''}}/></label><p>Choose an image layer to replace it, or add more photos.</p><button disabled={busy} onClick={()=>void loadAssets()}>Browse existing media and products</button><div className="design-assets">{assets.map((asset,i)=><div key={i}><strong>{asset.name}</strong>{asset.price&&<span>{asset.price}</span>}{asset.url&&<button disabled={busy} onClick={()=>void useAsset(asset)}>Use photo</button>}{asset.price&&<button disabled={busy} onClick={()=>void useAsset(asset,true)}>Create product design</button>}</div>)}</div></>}
        {panel==='Text'&&<><h2>Add text</h2><button onClick={()=>add(makeLayer('text',.1,.3,.8,.18,'Your headline','#30212c',80))}>Add headline</button><button onClick={()=>add(makeLayer('text',.1,.5,.8,.15,'Add description','#30212c',38))}>Add description</button><button onClick={()=>add(makeLayer('text',.1,.85,.8,.08,displayLink(design.link)||brandFooter(brand)||'','#30212c',28))}>Add website / footer</button></>}
        {panel==='Elements'&&<><h2>Elements</h2><button onClick={()=>add(makeLayer('shape',.1,.1,.5,.25,'',brand.color))}>Add colour block</button><button onClick={()=>add(makeLayer('image',.1,.1,.25,.25))}>Add image frame</button><button onClick={()=>add(makeLayer('qr',.68,.68,.24,.24,(design.link||brand.website).slice(0,500)))}>Add QR code</button><button onClick={()=>add({...makeLayer('text',.1,.1,.5,.1,'READ MORE','#ffffff',34),fill:brand.color,radius:16,padding:10})}>Add call to action</button><button onClick={()=>add({...makeLayer('text',.04,.46,.45,.08,'NEWS ALERT','#ffffff',36),role:'category',fill:brand.color,padding:10,radius:8})}>Add news label</button><button onClick={()=>add({...makeLayer('shape',0,.4,1,.6,'','#171b26'),fade:1})}>Add gradient overlay</button></>}
        {panel==='Brand kit'&&<><h2>Brand kit</h2><button disabled={busy} onClick={()=>void loadBrand()}>Load business profile</button><label>Business name<input value={brand.name} maxLength={100} onChange={e=>{brandEdited.current=true;setBrand(b=>({...b,name:e.target.value}))}}/></label><label>Website / contact link<input value={brand.website} maxLength={2000} onChange={e=>{brandEdited.current=true;setBrand(b=>({...b,website:e.target.value}))}}/></label><label>Contact number<input value={brand.contact||''} maxLength={100} onChange={e=>{brandEdited.current=true;setBrand(b=>({...b,contact:e.target.value}))}}/></label><label>Social media handles<input value={brand.social||''} maxLength={150} onChange={e=>{brandEdited.current=true;setBrand(b=>({...b,social:e.target.value}))}}/></label><label>Brand colour<input type="color" value={brand.color} onChange={e=>setBrand(b=>({...b,color:e.target.value}))}/></label><label>Logo<input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={e=>{void uploadLogo(e.target.files?.[0]);e.target.value=''}}/></label>{brand.logo&&<img className="design-logo" src={brand.logo} alt="Brand logo"/>}<button onClick={saveBrand}>Save brand kit locally</button><button onClick={()=>patch({background:brand.color})}>Use brand colour</button><button onClick={()=>add(makeLayer('text',.1,.06,.8,.08,brand.name||'Your business','#ffffff',38))}>Add business name</button><button disabled={!brand.logo} onClick={()=>add({...makeLayer('image',.04,.04,.2,.15,brand.logo),role:'logo',fit:'contain'})}>Add logo</button><button onClick={()=>{const layers=design.layers.map(v=>v.role==='footer'?{...v,value:brandFooter(brand)}:v);patch({layers})}}>Apply brand footer</button></>}
        {panel==='Projects'&&<><h2>Local projects</h2><p>Only on this browser and account/workspace. Clearing browser data removes them.</p><button onClick={()=>download(new Blob([JSON.stringify(design)],{type:'application/json'}),safeName(design.name)+'.sedifex.json')}>Export editable project</button><label>Import project<input type="file" accept=".json,application/json" onChange={e=>{void importProject(e.target.files?.[0]);e.target.value=''}}/></label>{[...projects].reverse().map(item=><div className="design-project" key={item.id}><button aria-pressed={item.id===design.id} onClick={()=>open(item)}>{item.name}</button><button aria-label={'Delete '+item.name} onClick={()=>void removeProject(item)}>Delete</button></div>)}</>}
        {panel==='Share'&&<><h2>Export and share</h2><label>Image format<select value={fileType} onChange={e=>setFileType(e.target.value)}><option value="image/png">PNG</option><option value="image/jpeg">JPEG</option><option value="image/webp">WebP</option></select></label>{fileType!=='image/png'&&slider('Quality',quality,.3,1,.05,setQuality)}{design.transparent&&fileType==='image/jpeg'&&<p>JPEG does not support transparency. Choose PNG or WebP.</p>}<label>Optional article / website link<input value={design.link} maxLength={2000} onChange={e=>patch({link:e.target.value})}/></label><button disabled={!design.link} onClick={()=>void copy(design.link)}>Copy link</button><label>Social media caption<textarea rows={6} maxLength={5000} value={design.caption} onChange={e=>patch({caption:e.target.value})}/></label><button disabled={!design.caption&&!design.link} onClick={()=>void copy(design.caption.includes(design.link)?design.caption:[design.caption,design.link].filter(Boolean).join('\n\n'))}>Copy caption and link</button><button className="design-primary" disabled={busy} onClick={()=>void exportImage(true)}>Share image</button><p>A link is optional. The image itself is not clickable; if you have a public URL, include it in your caption or add a QR code.</p></>}
        {panel==='Layers'&&<><h2>Layers</h2><p>Select a layer to edit or drag it in the preview.</p>{[...design.layers].reverse().map(item=><button className="design-layer" key={item.id} aria-pressed={selected===item.id} onClick={()=>setSelected(item.id)}>{item.kind==='text'?item.value.slice(0,40)||'Text':item.kind==='image'?'Photo / logo':item.kind==='qr'?'QR code':'Colour block'}</button>)}</>}
      </aside>
      <section className="design-preview"><div className="design-preview-head"><div><h2>Live preview</h2><p>{design.width} × {design.height} · Drag elements to move</p></div><label>Zoom<select value={zoom} onChange={e=>setZoom(e.target.value)}><option value="fit">Fit entire design</option>{[50,75,100,125,150,200].map(v=><option key={v} value={String(v)}>{v}%</option>)}</select></label></div><div className={'design-stage-scroll'+(zoom==='fit'?' is-fit':'')}><div className="design-stage" style={{width:zoom==='fit'?'min(100%, 680px, calc(max(200px, 100dvh - var(--design-fit-offset, 300px)) * '+design.width/design.height+'))':zoom+'%',aspectRatio:design.width+' / '+design.height}}><canvas ref={canvas} aria-label="Design preview; use layer properties to move elements with a keyboard" onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={()=>{drag.current=null;setPosition(null)}}/>{l&&<div className="design-selection" style={{left:(position?.x??l.x)*100+'%',top:(position?.y??l.y)*100+'%',width:l.w*100+'%',height:l.h*100+'%',transform:'rotate('+l.rotation+'deg)'}}/>}</div></div>{overflow&&<p className="design-error" role="status">Some text or QR content does not fit. Enlarge its box or shorten the text.</p>}<p className="design-note">Nothing is uploaded by the editor. Existing photos are read only when requested; business branding may load automatically. Download or back up before clearing browser data.</p></section>
      <aside className="design-panel design-properties"><h2>Properties</h2>{!l?<p>Select an element to edit it.</p>:<><div className="design-pair"><button onClick={()=>reorder(1)}>Bring forward</button><button onClick={()=>reorder(-1)}>Send backward</button></div><div className="design-pair"><button onClick={()=>add({...l,id:uid()})}>Duplicate</button><button onClick={()=>{patch({layers:design.layers.filter(v=>v.id!==l.id)});setSelected('')}}>Delete</button></div>
        {l.kind==='text'&&<><TextColourEditor key={l.id} layer={l} accent={brand.color} onEdit={p=>edit(p,l.id)}/><label>Font<select value={l.font} onChange={e=>edit({font:e.target.value})}>{fonts.map(f=><option key={f}>{f}</option>)}</select></label>{number('Font size',l.size,12,200,1,n=>edit({size:n}))}<label className="design-check"><input type="checkbox" checked={Boolean(l.fill)} onChange={e=>edit({fill:e.target.checked?brand.color:''})}/>Text box background</label>{l.fill&&<label>Box colour<input type="color" value={l.fill} onChange={e=>edit({fill:e.target.value})}/></label>}{slider('Padding',l.padding??8,0,150,1,n=>edit({padding:n}))}<label>Alignment<select value={l.align} onChange={e=>edit({align:e.target.value as Layer['align']})}><option>left</option><option>center</option><option>right</option></select></label></>}
        {(l.kind==='text'||l.kind==='shape')&&<label>Colour<input type="color" value={l.color} onChange={e=>edit({color:e.target.value})}/></label>}
        {(l.kind==='text'||l.kind==='shape'||l.kind==='image')&&slider('Rounded corners',l.radius||0,0,300,1,n=>edit({radius:n}))}{l.kind==='shape'&&slider('Gradient fade',l.fade||0,0,1,.05,n=>edit({fade:n}))}
        {l.kind==='image'&&<><label>Image fit<select value={l.fit||'cover'} onChange={e=>edit({fit:e.target.value as Layer['fit']})}><option value="cover">Fill frame</option><option value="contain">Fit entire image / logo</option></select></label><label>Image frame<select value={l.mask||'rectangle'} onChange={e=>edit({mask:e.target.value==='rectangle'?undefined:e.target.value as Layer['mask']})}><option value="rectangle">Rectangle</option><option value="left-diagonal">Left diagonal</option><option value="right-diagonal">Right diagonal</option></select></label>{l.role==='logo'&&<div className="design-pair">{([[0,0],[1,0],[0,1],[1,1]] as const).map(([x,y],i)=><button key={i} onClick={()=>edit({x:x?Math.max(0,1-l.w-.04):.04,y:y?Math.max(0,1-l.h-.04):.04})}>{['Top left','Top right','Bottom left','Bottom right'][i]}</button>)}</div>}<label>Replace photo<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" disabled={busy} onChange={e=>{void upload(e.target.files);e.target.value=''}}/></label>{slider('Crop zoom',l.zoom,1,3,.05,n=>edit({zoom:n}))}{slider('Crop horizontal',l.cropX,-1,1,.05,n=>edit({cropX:n}))}{slider('Crop vertical',l.cropY,-1,1,.05,n=>edit({cropY:n}))}{slider('Brightness',l.brightness,30,200,5,n=>edit({brightness:n}))}{slider('Contrast',l.contrast,30,200,5,n=>edit({contrast:n}))}<button onClick={()=>edit({value:''})}>Clear photo</button></>}
        {l.kind==='qr'&&<label>QR destination<input maxLength={500} value={l.value} onChange={e=>edit({value:e.target.value})}/></label>}
        {slider('Rotation',l.rotation,-180,180,1,n=>edit({rotation:n}))}
        <div className="design-pair">{number('X %',Math.round(l.x*100),0,Math.floor((1-l.w)*100),1,n=>edit({x:n/100}))}{number('Y %',Math.round(l.y*100),0,Math.floor((1-l.h)*100),1,n=>edit({y:n/100}))}{number('Width %',Math.round(l.w*100),3,Math.floor((1-l.x)*100),1,n=>edit({w:n/100}))}{number('Height %',Math.round(l.h*100),3,Math.floor((1-l.y)*100),1,n=>edit({h:n/100}))}</div></>}</aside>
    </div>
  </section>
}
export default function DesignStudio(){
  const {storeId,isLoading,error}=useActiveStore()
  const user=useAuthUser()
  const [params]=useSearchParams()
  const postId=params.get('post')||''
  if(isLoading)return <section className="design-studio" role="status">Loading workspace…</section>
  if(error||!storeId||!user?.uid)return <section className="design-studio" role="alert">{error||'Select a workspace to open Design Studio.'}</section>
  const scope=JSON.stringify([user.uid,storeId])
  return <Editor key={scope+'|'+postId} scope={scope} storeId={storeId} postId={postId}/>
}
