import type { VercelRequest, VercelResponse } from '@vercel/node'
import usage from './_usage.js'
import remove from './_delete.js'

// Dispatch only by the requested path. Query parameters must never turn a lookup into a deletion.
export default function handler(req: VercelRequest, res: VercelResponse) {
  const path = (req.url ?? '').split('?')[0].replace(/\/$/, '')
  if (path === '/api/media-assets/usage') return usage(req, res)
  if (path === '/api/media-assets/delete') return remove(req, res)
  return res.status(404).json({ error: 'Unknown media operation.' })
}
