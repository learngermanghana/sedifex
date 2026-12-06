import React, { useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AnnualOffer } from './BusinessHome'
import './BusinessHome.css'

export default function PricingPage() {
  const navigate = useNavigate()
  useEffect(() => {
    document.title = 'Sedifex Pricing | One Annual Business Software Subscription'
    const meta = document.querySelector('meta[name="description"]')
    meta?.setAttribute('content', 'Sedifex Business: one annual offer for inventory, bookings, payments and website integration.')
  }, [])
  return <main className="bh-home"><header className="bh-header"><Link className="bh-logo" to="/">sedifex<span>.</span></Link><nav><Link to="/">Home</Link><Link to="/?auth=login">Log in</Link></nav></header><AnnualOffer onSignup={() => navigate('/?auth=signup')}/><section className="bh-section"><h2>Questions about your subscription?</h2><p>Existing subscriptions retain their current terms. Renew your annual subscription from your account. Contact us for website development or additional usage.</p><a href="mailto:info@sedifex.com" className="bh-secondary">Contact Sedifex</a></section></main>
}
