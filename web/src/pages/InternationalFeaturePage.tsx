import React, { useEffect } from 'react'
import { Link } from 'react-router-dom'
import './BusinessHome.css'

export const internationalPages = [
  { slug:'booking-management-software', title:'Booking management software', description:'Organize service requests, customer bookings and booking payments in one workspace.', points:[['Manage requests','Keep customer requests and booking records together, including services without fixed appointment times.'],['Track booking payments','Review payment status and share payment links when payment services are available.'],['Connect your website','Use booking integration tools to connect your existing website to your workspace.']] },
  { slug:'appointment-scheduling-software', title:'Appointment scheduling software', description:'Manage appointment availability, service bookings and customer records.', points:[['Set availability','Configure booking availability for services that require scheduled appointments.'],['Manage appointments','Review bookings and update appointment details in your workspace.'],['Keep customers organized','Maintain customer contact details and booking history together.']] },
  { slug:'small-business-management-software', title:'Small business management software', description:'Bring sales, inventory, customer records, bookings and reporting together.', points:[['Manage daily sales','Record sales and maintain digital receipts and inventory records.'],['Organize customers','Keep customer information and service requests in one workspace.'],['Review performance','Use business reports to understand operations and sales activity.']] },
  { slug:'website-integration', title:'Business website integration', description:'Connect your existing website with Sedifex products, bookings and payment workflows.', points:[['Connect your catalog','Use product integration tools to share catalog information with your website.'],['Connect bookings','Bring website booking requests into your business workspace.'],['Developer resources','Explore integration documentation for connecting an independently developed website.']] },
  { slug:'retail-management-software', title:'Retail management software', description:'Manage retail inventory, product records, point of sale and customer activity.', points:[['Track stock','Record product movements and check available inventory.'],['Record sales','Use POS workflows and digital receipts for daily transactions.'],['Understand performance','Review sales and inventory reports to support business decisions.']] },
  { slug:'online-payment-links', title:'Online payment links for businesses', description:'Create payment links and track customer payments with Sedifex Quick Pay.', points:[['Share payment links','Send customers a link for supported online payment methods.'],['Track transactions','Review payment records in your workspace.'],['Know your payment options','Payment methods, settlement and merchant eligibility depend on your country and payment provider.']] },
  { slug:'salon-management-software', title:'Salon management software', description:'Organize salon appointments, services, customer records and product inventory.', points:[['Manage services','Maintain your service catalog and booking requests.'],['Organize appointments','Configure availability and review appointment records.'],['Track products and payments','Keep retail stock and supported payment records in the same workspace.']] },
] as const

export default function InternationalFeaturePage({slug}: {slug: string}) {
  const page = internationalPages.find(item => item.slug === slug)
  useEffect(() => {
    if (!page) return
    const title = page.title + ' | Sedifex'
    document.title = title
    const values = [['name','description',page.description],['property','og:title',title],['property','og:description',page.description],['property','og:url','https://sedifex.com/'+page.slug]]
    const previous = values.map(([attribute,key,value]) => {
      let tag = document.head.querySelector('meta['+attribute+'="'+key+'"]')
      const old = tag?.getAttribute('content')
      if (!tag) { tag = document.createElement('meta'); tag.setAttribute(attribute,key); document.head.appendChild(tag) }
      tag.setAttribute('content',value)
      return {tag,old}
    })
    return () => previous.forEach(({tag,old}) => { if(old == null) tag.remove(); else tag.setAttribute('content',old) })
  },[page])
  if (!page) return null
  return <main className="bh-home"><header className="bh-header"><Link className="bh-logo" to="/">sedifex<span>.</span></Link><nav><Link to="/">Home</Link><Link to="/pricing">Pricing</Link><Link to="/?auth=login">Log in</Link><Link className="bh-primary" to="/?auth=signup">Get started</Link></nav></header><section className="bh-section bh-hero"><p className="bh-kicker">Sedifex business software</p><h1 style={{fontSize:'clamp(32px,5vw,52px)'}}>{page.title}</h1><p>{page.description}</p><Link className="bh-primary" to="/?auth=signup">Get started</Link></section><section className="bh-section"><h2>How Sedifex helps</h2><div className="bh-grid">{page.points.map(([title,description])=><article key={title}><h3>{title}</h3><p>{description}</p></article>)}</div></section><section className="bh-section bh-industries"><h2>One connected workspace</h2><p>Explore annual pricing in USD. Subscription checkout is charged in GHS. Payment availability varies by country.</p><Link className="bh-primary" to="/pricing">View annual pricing</Link></section><section className="bh-section"><h2>Explore more business tools</h2><div className="bh-industry">{internationalPages.filter(item=>item.slug!==slug).map(item=><Link key={item.slug} to={'/'+item.slug}>{item.title}</Link>)}<Link to="/inventory-management-software">Inventory management software</Link><Link to="/event-management-software">Event management software</Link></div></section><footer className="bh-footer"><Link to="/">Sedifex</Link> · <Link to="/legal/privacy">Privacy</Link> · <Link to="/legal/terms">Terms</Link> · <a href="mailto:info@sedifex.com">Contact</a></footer></main>
}
