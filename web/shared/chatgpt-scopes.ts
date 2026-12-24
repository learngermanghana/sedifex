export const scopeDescriptions = {
  'inventory:read': 'View inventory and stock for stores you own or are assigned to as staff.',
  'inventory:write': 'Create unpublished products in stores you own.',
  'sales:read': 'Summarize recorded store sales.',
  'sales:write': 'Record approved offline sales and update stock for stores you own or are assigned to as staff.',
  'merchant-bookings:read': 'View appointments and customer contact details for stores you own or are assigned to as staff.',
  'merchant-bookings:write': 'Confirm, complete, cancel and reschedule approved store appointments; staff may only change their own or unassigned appointments.',
  'reminders:write': 'Send standard booking email reminders to saved customer addresses after your approval.',
  'payments:read': 'View store booking payment links and prepare a manual refund handoff. Does not charge or refund customers.',
  'stores:read': 'Find stores you own or are assigned to as staff.',
  'services:read': 'View services for stores you own or are assigned to as staff.',
  'services:write': 'Create unpublished services.',
  'service-hours:read': 'View and preview website appointment hours for services in stores you own.',
  'service-hours:write': 'Save approved website appointment hours for services in stores you own.',
  'services:publish': 'Publish existing services you own to your website or Sedifex Book after your approval.',
  'bookings:read': 'View appointments you created through ChatGPT.',
  'bookings:write': 'Request appointments and changes to your own appointments.',
  'navigation:read': 'View dashboard navigation and preview proposed changes for stores you own.',
  'navigation:write': 'Apply approved dashboard navigation changes to stores you own.',
  'blog:read': 'View your store blog posts.',
  'blog:write': 'Create and edit blog drafts, and publish posts you approve.',
} as const
export const chatgptScopes = Object.keys(scopeDescriptions)

