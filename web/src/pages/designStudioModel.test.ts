import { describe, expect, it } from 'vitest'
import { selectedTextColor, editTextColors, coloredRuns, wrapMapped, applyBrand, textRuns, blogShareLink, fresh, importDesign, makeLayer, template, templates, wrap } from './designStudioModel'

describe('local design documents',()=>{
  it('applies multiple independent colours and replaces only the selected range',()=>{
    const layer=makeLayer('text',.1,.1,.8,.3,'News today in Accra','#25212a')
    layer.textColors=selectedTextColor(layer,0,4,'#743657')
    layer.textColors=selectedTextColor(layer,14,19,'#e84c24')
    expect(layer.textColors).toEqual([{start:0,end:4,color:'#743657'},{start:14,end:19,color:'#e84c24'}])
    layer.textColors=selectedTextColor(layer,2,4,'#1565c0')
    expect(layer.textColors).toEqual([{start:0,end:2,color:'#743657'},{start:2,end:4,color:'#1565c0'},{start:14,end:19,color:'#e84c24'}])
    expect(selectedTextColor(layer,0,4)).toEqual([{start:14,end:19,color:'#e84c24'}])
  })
  it('keeps colours attached to source characters across spaces and line breaks',()=>{
    const layer=makeLayer('text',.1,.1,.8,.3,'New   story\nAccra today','#25212a')
    layer.textColors=selectedTextColor(layer,6,17,'#e84c24')
    const ctx={measureText:(text:string)=>({width:text.length} as TextMetrics)}
    const lines=wrapMapped(ctx,layer.value,8)
    expect(lines.map(l=>l.text)).toEqual(['New','story','Accra','today'])
    expect(coloredRuns(lines[0],layer)).toEqual([{text:'New',color:'#25212a'}])
    expect(coloredRuns(lines[1],layer)).toEqual([{text:'story',color:'#e84c24'}])
    expect(coloredRuns(lines[2],layer)).toEqual([{text:'Accra',color:'#e84c24'}])
    expect(coloredRuns(lines[3],layer)).toEqual([{text:'today',color:'#25212a'}])
  })
  it('shifts preserved colours after inserting or deleting text',()=>{
    const layer=makeLayer('text',.1,.1,.8,.3,'Hello world','#25212a')
    layer.textColors=selectedTextColor(layer,6,11,'#e84c24')
    expect(editTextColors(layer,'Big Hello world')).toEqual([{start:10,end:15,color:'#e84c24'}])
    expect(editTextColors(layer,'world')).toEqual([{start:0,end:5,color:'#e84c24'}])
    expect(editTextColors(layer,'Hello new world')).toEqual([{start:10,end:15,color:'#e84c24'}])
  })
  it('preserves legacy phrase highlighting when adding another colour',()=>{
    const layer={...makeLayer('text',.1,.1,.8,.3,'Hello (world) today','#25212a'),highlight:'(world)',highlightColor:'#743657'}
    expect(selectedTextColor(layer,14,19,'#e84c24')).toEqual([{start:6,end:13,color:'#743657'},{start:14,end:19,color:'#e84c24'}])
  })
  it('round trips multi-colour designs and rejects invalid ranges',()=>{
    const layer=makeLayer('text',.1,.1,.8,.3,'Hello world')
    layer.textColors=selectedTextColor(layer,6,11,'#e84c24')
    expect(importDesign({...fresh(),layers:[layer]}).layers[0].textColors).toEqual(layer.textColors)
    expect(()=>importDesign({...fresh(),layers:[{...layer,textColors:[{start:6,end:99,color:'#e84c24'}]}]})).toThrow()
    expect(()=>importDesign({...fresh(),layers:[{...layer,textColors:[{start:0,end:3,color:'invalid'}]}]})).toThrow()
  })
  it('uses real branding and does not invent a call to action for standalone cards',()=>{
    const layers=template('News feature',{title:'Community event',brand:'My business',footer:'example.com · @mybusiness'})
    expect(layers.some(l=>l.role==='footer'&&l.value==='example.com · @mybusiness')).toBe(true)
    expect(layers.some(l=>l.value==='YOUR BUSINESS'||l.value==='Read the full story')).toBe(false)
    const unbranded=template('Breaking news',{title:'Hello'})
    expect(applyBrand(unbranded,'My business','example.com').find(l=>l.role==='footer')?.value).toBe('example.com')
    expect(applyBrand(layers,'Other','other.com').find(l=>l.role==='footer')?.value).toBe('example.com · @mybusiness')
  })
  it('keeps both split photographs, masks and optional logo',()=>{
    const photo='data:image/png;base64,AAAA',second='data:image/png;base64,BBBB'
    const layers=template('Editorial split',{title:'Two views',image:photo,secondImage:second,logo:photo})
    expect(layers.find(l=>l.mask==='left-diagonal')?.value).toBe(photo)
    expect(layers.find(l=>l.mask==='right-diagonal')?.value).toBe(second)
    expect(layers.find(l=>l.role==='logo')?.fit).toBe('contain')
    expect(layers.some(l=>l.fade===1)).toBe(true)
    expect(importDesign({...fresh(),layers}).layers).toHaveLength(layers.length)
  })
  it('highlights the selected phrase across wrapped lines, without changing other words',()=>{
    const full='New business opens today'
    expect(textRuns('New business','business opens',0,full)).toEqual([{text:'New ',highlight:false},{text:'business',highlight:true}])
    expect(textRuns('opens today','business opens',13,full)).toEqual([{text:'opens',highlight:true},{text:' today',highlight:false}])
    expect(textRuns('Today','today',0,'Today')).toEqual([{text:'Today',highlight:true}])
  })
  it('rejects invalid new text box styles while accepting legacy project files',()=>{
    expect(()=>importDesign({...fresh(),layers:[{...makeLayer('text'),padding:500}]})).toThrow()
    expect(()=>importDesign({...fresh(),layers:[{...makeLayer('text'),mask:'bad'}]})).toThrow()
    expect(importDesign({...fresh(),layers:[makeLayer('text')]}).layers).toHaveLength(1)
  })
  it('only adds a public article URL for published posts',()=>{
    expect(blogShareLink('store','hello world','published')).toBe('https://sedifex.com/public-blog/store/hello%20world')
    for(const status of ['draft','scheduled','archived',undefined]){
      expect(blogShareLink('store','hello-world',status)).toBe('')
    }
    expect(blogShareLink('store','','published')).toBe('')
  })
  it('creates standalone graphics without an article or public URL',()=>{
    const design=fresh()
    expect(design.link).toBe('')
    expect(design.layers.some(l=>l.kind==='image'&&l.value==='')).toBe(true)
    expect(design.layers.some(l=>l.kind==='text'&&l.value==='Your headline')).toBe(true)
  })
  it('creates distinct templates with unique layer ids and bounded frames',()=>{
    const fingerprints=new Set<string>()
    for(const name of templates){
      const layers=template(name)
      expect(new Set(layers.map(l=>l.id)).size).toBe(layers.length)
      expect(layers.every(l=>l.x>=0&&l.y>=0&&l.x+l.w<=1.001&&l.y+l.h<=1.001)).toBe(true)
      fingerprints.add(layers.map(l=>[l.kind,l.x,l.y,l.w,l.h].join(':')).join('|'))
    }
    expect(fingerprints.size).toBe(templates.length)
  })
  it('copies article title, category and display domain into an independent editorial layout',()=>{
    const story={title:'New store opens in Accra',category:'BREAKING NEWS',link:'example.com',image:'data:image/png;base64,AAAA'}
    const layers=template('Editorial headline',story)
    expect(layers.some(l=>l.kind==='text'&&l.value===story.title)).toBe(true)
    expect(layers.some(l=>l.kind==='text'&&l.value===story.category)).toBe(true)
    expect(layers.some(l=>l.kind==='text'&&l.value===story.link)).toBe(true)
    expect(layers.some(l=>l.kind==='image'&&l.value===story.image)).toBe(true)
    expect(template('Photo headline',story)).not.toEqual(layers)
  })
  it('preserves a product name and price in the product layout',()=>{
    const layers=template('Product promotion',{title:'Handmade bag',price:'GHS 125.00'})
    expect(layers.map(l=>l.value)).toContain('Handmade bag')
    expect(layers.map(l=>l.value)).toContain('GHS 125.00')
  })
  it('imports a backup as a separate editable project',()=>{
    const original=fresh()
    const restored=importDesign(JSON.parse(JSON.stringify(original)))
    expect(restored.id).not.toBe(original.id)
    expect(restored.layers.map(l=>l.id)).not.toEqual(original.layers.map(l=>l.id))
    expect(restored.layers.map(l=>l.value)).toEqual(original.layers.map(l=>l.value))
  })
  it('rejects oversized canvases, external image references and invalid geometry',()=>{
    expect(()=>importDesign({...fresh(),width:99999})).toThrow()
    expect(()=>importDesign({...fresh(),layers:[makeLayer('image',0,0,1,1,'https://example.com/photo.jpg')]})).toThrow()
    expect(()=>importDesign({...fresh(),layers:[makeLayer('text',.9,.9,.8,.8,'Too large')]})).toThrow()
  })
  it('wraps long unbroken words and preserves paragraph breaks',()=>{
    const ctx={measureText:(text:string)=>({width:text.length} as TextMetrics)}
    expect(wrap(ctx,'abcdefghi\nword',4)).toEqual(['abcd','efgh','i','word'])
  })
})
