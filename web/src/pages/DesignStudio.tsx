import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import './DesignStudio.css'

type Layout = 'story' | 'news' | 'promotion'
type Format = 'square' | 'portrait' | 'story'

function cover(ctx: CanvasRenderingContext2D, image: HTMLImageElement, x: number, y: number, w: number, h: number) {
  const scale = Math.max(w / image.width, h / image.height)
  const sw = w / scale, sh = h / scale
  ctx.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, x, y, w, h)
}
function lines(ctx: CanvasRenderingContext2D, text: string, max: number) {
  const result: string[] = []
  for (const paragraph of text.split('\n')) {
    let line = ''
    for (const word of paragraph.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word
      if (line && ctx.measureText(next).width > max) { result.push(line); line = word } else line = next
    }
    result.push(line)
  }
  return result
}
function fitText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, height: number, color: string, maxSize: number) {
  if (!text.trim()) return
  let size = maxSize, wrapped: string[] = []
  do { ctx.font = `700 ${size}px Arial, sans-serif`; wrapped = lines(ctx, text, width); if (wrapped.length * size * 1.17 <= height) break; size -= 2 } while (size > 18)
  ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  const lineHeight = size * 1.17
  wrapped.forEach((line, i) => ctx.fillText(line, x, y + (i - (wrapped.length - 1) / 2) * lineHeight, width))
}
export default function DesignStudio() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [layout, setLayout] = useState<Layout>('story')
  const [format, setFormat] = useState<Format>('square')
  const [headline, setHeadline] = useState('Share your story with the world')
  const [description, setDescription] = useState('Add a short description or announcement here.')
  const [brand, setBrand] = useState('YOUR BUSINESS')
  const [footer, setFooter] = useState('yourwebsite.com  |  @yourbusiness')
  const [background, setBackground] = useState('#641039')
  const [accent, setAccent] = useState('#e85337')
  const [textColor, setTextColor] = useState('#641039')
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const c = canvas.current; const ctx = c?.getContext('2d'); if (!c || !ctx) return
    c.width = 1080; c.height = format === 'square' ? 1080 : format === 'portrait' ? 1350 : 1920
    const w = c.width, h = c.height, photoH = h * (layout === 'promotion' ? .47 : .52)
    ctx.fillStyle = background; ctx.fillRect(0, 0, w, h)
    if (photo) cover(ctx, photo, 0, 0, w, photoH)
    else { ctx.fillStyle = '#e8e1e7'; ctx.fillRect(0, 0, w, photoH); fitText(ctx, 'Your photo appears here', w/2, photoH/2, w*.8, 100, '#665966', 42) }
    ctx.fillStyle = background; ctx.fillRect(0, photoH - 62, w, 62)
    ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = '700 28px Arial'; ctx.fillText(brand.slice(0, 55), 45, photoH - 30, w - 90)
    const top = photoH + 34, bottom = h - 100
    ctx.fillStyle = '#fff'; ctx.fillRect(42, top, w - 84, bottom - top)
    const titleHeight = (bottom - top) * .62
    fitText(ctx, headline, w/2, top + titleHeight/2 + 18, w - 160, titleHeight - 35, textColor, layout === 'news' ? 82 : 70)
    fitText(ctx, description, w/2, top + titleHeight + (bottom - top - titleHeight)/2, w - 170, (bottom - top - titleHeight) - 25, accent, 38)
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.font = '600 25px Arial'; ctx.fillText(footer, w/2, h - 43, w - 80)
  }, [layout, format, headline, description, brand, footer, background, accent, textColor, photo])
  function selectPhoto(file?: File) {
    if (!file) return
    if (!file.type.startsWith('image/')) { setError('Please choose an image file.'); return }
    const url = URL.createObjectURL(file); const image = new Image()
    image.onload = () => { URL.revokeObjectURL(url); setPhoto(image); setError('') }
    image.onerror = () => { URL.revokeObjectURL(url); setError('This image could not be opened. Try a different image.') }
    image.src = url
  }
  function download() {
    canvas.current?.toBlob(blob => {
      if (!blob) { setError('The image could not be exported. Please try again.'); return }
      const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'sedifex-design.png'; a.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    }, 'image/png')
  }
  return <main className="design-studio">
    <header><Link to="/media-library">← Media Manager</Link><p className="design-eyebrow">CREATE WITH SEDIFEX</p><h1>Design Studio</h1><p>Create a post for your business, an announcement, or a news-style story.</p></header>
    <div className="design-grid"><section className="design-controls" aria-label="Design settings">
      <h2>Make it yours</h2>
      <label>Layout<select value={layout} onChange={e => setLayout(e.target.value as Layout)}><option value="story">Feature story</option><option value="news">News alert</option><option value="promotion">Business promotion</option></select></label>
      <label>Size<select value={format} onChange={e => setFormat(e.target.value as Format)}><option value="square">Square · 1080 × 1080</option><option value="portrait">Portrait · 1080 × 1350</option><option value="story">Story · 1080 × 1920</option></select></label>
      <label>Photo<input type="file" accept="image/*" onChange={e => selectPhoto(e.target.files?.[0])} /></label>
      {photo && <button type="button" onClick={() => setPhoto(null)}>Remove photo</button>}
      <label>Business or category<input value={brand} maxLength={55} onChange={e => setBrand(e.target.value)} /></label>
      <label>Headline<textarea rows={3} maxLength={200} value={headline} onChange={e => setHeadline(e.target.value)} /></label>
      <label>Description<textarea rows={3} maxLength={250} value={description} onChange={e => setDescription(e.target.value)} /></label>
      <label>Website or contact<input value={footer} maxLength={80} onChange={e => setFooter(e.target.value)} /></label>
      <div className="design-colors"><label>Background<input type="color" value={background} onChange={e => setBackground(e.target.value)} /></label><label>Headline<input type="color" value={textColor} onChange={e => setTextColor(e.target.value)} /></label><label>Description<input type="color" value={accent} onChange={e => setAccent(e.target.value)} /></label></div>
      {error && <p role="alert">{error}</p>}
    </section><section className="design-preview"><div className="design-preview-head"><div><h2>Live preview</h2><p>Your design updates as you type.</p></div><button className="design-download" onClick={download}>Download PNG</button></div><canvas ref={canvas} aria-label="Preview of your design" /><p className="design-note">Your photo and design stay in this browser. Download your image before leaving this page.</p></section></div>
  </main>
}
