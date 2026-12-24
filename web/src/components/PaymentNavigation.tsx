import { NavLink } from 'react-router-dom'

export default function PaymentNavigation({ ownerTools = true }: { ownerTools?: boolean }) {
  return <nav className="payment-navigation" aria-label="Payment sections">
    <NavLink to="/quick-pay" end>Payment links</NavLink>
    {ownerTools ? <NavLink to="/settlement/setup">Payout account</NavLink> : null}
  </nav>
}
