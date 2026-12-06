import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import './BusinessHome.css'
import { internationalPages } from './InternationalFeaturePage'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'

const slides = [
  ['Inventory & sales','Take control of your business inventory.','Track products, manage stock and record daily sales.','Inventory overview','Products|Stock movements|Sales'],
  ['Bookings','Let customers book your services.','Accept service requests and appointments, with or without fixed appointment times.','Booking management','Requests|Confirmed|Pending'],
  ['Website integration','Your website. Connected to your business.','Connect your existing website to your products, services, bookings and payments.','Website connections','Catalog|Booking integration|Payment links'],
  ['Payments','Get paid from anywhere.','Create payment links and track online and manually recorded payments.','Payment overview','Booking payments|Quick Pay|Manual records'],
  ['Business management','Know how your business is performing.','Organize customers, staff and business records in one workspace.','Business overview','Customers|Staff|Reports'],
  ['Industries','Different businesses. One platform.','From retail stores to professional services, Sedifex supports different ways of working.','Your workspace','Retail|Services|Events'],
] as const
const industries = ['Retail & supermarkets','Beauty & salons','Healthcare services','Fashion & boutiques','Events','Education','Professional services','Online businesses']
export const annualFeatures = ['Inventory and sales management','Bookings and service management','Website integration','Payments and payment links','Customer and staff management','Business reports','Software updates and standard support']

export function AnnualUsdPrice() {
  const [rate, setRate] = useState<number | null>(null)
  useEffect(() => {
    let active = true
    Promise.resolve().then(() => httpsCallable<unknown, { ghsToUsd: number }>(functions, 'getCurrencyRates')({})).then(result => {
      const value = Number(result.data.ghsToUsd)
      if (active && Number.isFinite(value) && value > 0) setRate(value)
    }).catch(() => {})
    return () => { active = false }
  }, [])
  return <div><strong>{rate === null ? 'Annual subscription' : new Intl.NumberFormat('en-US', {style:'currency',currency:'USD'}).format(1200 * rate)} {rate !== null && <small>USD / year (approx.)</small>}</strong><p>{rate === null ? 'USD estimate temporarily unavailable. ' : ''}Checkout is billed at GH₵1,200 annually. Your card issuer may apply its own exchange rate or fees.</p></div>
}

export function AnnualOffer({onSignup}: {onSignup: () => void}) {
  return <section className="bh-section bh-pricing" id="pricing"><p className="bh-kicker">Simple, transparent pricing</p><h2>One platform. One price. One year.</h2><article className="bh-price"><p className="bh-kicker">Sedifex Business</p><AnnualUsdPrice/><p>Start with a 7-day trial. Annual subscription required after the trial.</p><ul>{annualFeatures.map(feature => <li key={feature}>✓ {feature}</li>)}</ul><button type="button" className="bh-primary" onClick={onSignup}>Get started</button><p>Payment processing, message credits and custom website development are separate.</p></article></section>
}

export default function BusinessHome({onLogin,onSignup}: {onLogin: () => void; onSignup: () => void}) {
  const [index,setIndex] = useState(0)
  const [paused,setPaused] = useState(() => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [hover,setHover] = useState(false)
  useEffect(() => { if(paused || hover) return; const timer = window.setInterval(() => setIndex(i => (i+1)%slides.length),6000); return () => window.clearInterval(timer) },[paused,hover])
  const slide = slides[index]
  return <main className="bh-home">
    <header className="bh-header"><a className="bh-logo" href="/">sedifex<span>.</span></a><nav aria-label="Main navigation"><a href="#features">Features</a><a href="#industries">Industries</a><a href="#pricing">Pricing</a><Link to="/docs">Docs</Link><button type="button" className="bh-secondary" onClick={onLogin}>Log in</button><button type="button" className="bh-primary" onClick={onSignup}>Get started</button></nav></header>
    <section className="bh-hero" aria-label="Business features" onMouseEnter={()=>setHover(true)} onMouseLeave={()=>setHover(false)} onFocusCapture={()=>setHover(true)} onBlurCapture={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setHover(false)}}>
      <h1>All-in-one business management software.</h1><p>Run your business. All in one place. Manage inventory, appointments, websites and payments in one connected workspace.</p><div className="bh-hero-grid"><div><p className="bh-kicker">{slide[0]}</p><h2>{slide[1]}</h2><p>{slide[2]}</p><div className="bh-actions"><button type="button" className="bh-primary" onClick={onSignup}>Get started →</button><a className="bh-secondary" href="#features">Explore features</a></div></div><div className="bh-demo"><div className="bh-demo-top">sedifex. <span>Workspace preview</span></div><div className="bh-demo-body"><aside>Overview<br/>Inventory<br/>Bookings<br/>Payments<br/>Customers</aside><div><h3>{slide[3]}</h3>{slide[4].split('|').map((item,i)=><div className="bh-demo-row" key={item}><span>{item}</span><span aria-hidden="true">{['▦','✓','↗'][i]}</span></div>)}<small>Illustrative interface</small></div></div></div></div>
      <div className="bh-controls"><button type="button" aria-label="Previous slide" onClick={()=>setIndex(i=>(i+slides.length-1)%slides.length)}>‹</button>{slides.map((s,i)=><button type="button" key={s[0]} className={'bh-dot'+(i===index?' active':'')} aria-label={s[0]} aria-current={i===index?'true':undefined} onClick={()=>setIndex(i)}/>)}<button type="button" aria-label="Next slide" onClick={()=>setIndex(i=>(i+1)%slides.length)}>›</button><button type="button" onClick={()=>setPaused(p=>!p)} aria-label={paused?'Play slides':'Pause slides'}>{paused?'▶':'Ⅱ'}</button></div>
    </section>
    <section className="bh-section" id="features"><p className="bh-kicker">Your entire business, connected</p><h2>Everything you need to grow.</h2><div className="bh-grid">{slides.map(s=><article key={s[0]}><h3>{s[0]}</h3><p>{s[2]}</p></article>)}</div><div className="bh-industry"><Link to="/inventory-management-software">Inventory software</Link><Link to="/event-management-software">Event management software</Link>{internationalPages.map(page => <Link key={page.slug} to={'/'+page.slug}>{page.title}</Link>)}</div></section>
    <section className="bh-section bh-industries" id="industries"><h2>Built for your industry.</h2><div className="bh-industry">{industries.map(i=><span key={i}>{i}</span>)}</div></section>
    <AnnualOffer onSignup={onSignup}/><section className="bh-section"><h2>Ready to simplify your business?</h2><button type="button" className="bh-primary" onClick={onSignup}>Get started with Sedifex</button></section>
    <footer className="bh-footer"><strong>sedifex.</strong><p>Run your business. All in one place.</p><nav><Link to="/legal/privacy">Privacy</Link><Link to="/legal/terms">Terms</Link><a href="mailto:info@sedifex.com">Contact</a><Link to="/how-to-use-sedifex">Help</Link></nav></footer>
  </main>
}
