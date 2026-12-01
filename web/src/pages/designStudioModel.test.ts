import { describe, expect, it } from 'vitest'
import { blogShareLink, fresh, importDesign, makeLayer, template, templates, wrap } from './designStudioModel'

describe('local design documents',()=>{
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
