import { Navigate, useLocation } from 'react-router-dom'

export default function LegacyMediaManagerRedirect() {
  const { search, hash } = useLocation()
  return <Navigate replace to={{ pathname: '/settings/integrations/media', search, hash }} />
}
