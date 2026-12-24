export type ItemType = 'product' | 'service' | 'made_to_order' | 'course' | 'tour_package' | 'digital_item'

export type Product = {
  id: string
  name: string
  category?: string | null
  subcategory?: string | null
  description?: string | null
  sku: string | null
  barcode: string | null
  price: number | null
  costPrice?: number | null
  stockCount: number | null
  reorderPoint: number | null
  itemType: ItemType
  imageUrl?: string | null
  imageUrls?: string[]
  imageAlt?: string | null
  taxRate?: number | null
  expiryDate?: Date | null
  brand?: string | null
  manufacturerName?: string | null
  productionDate?: Date | null
  batchNumber?: string | null
  showOnReceipt?: boolean
  lastReceiptAt?: unknown
  createdAt?: unknown
  updatedAt?: unknown
  sortOrder?: number | null
  listingType?: 'product' | 'service' | 'course' | null
  salesMode?: 'buy_now' | 'book_now' | 'register' | 'request_quote' | null
  serviceKind?: string | null
  appointmentRequirement?: 'inherit' | 'required' | 'none' | null
  requiresDateTime?: boolean
  destination?: string | null
  tourStyle?: string | null
  durationDays?: number | null
  durationNights?: number | null
  startingCity?: string | null
  endingCity?: string | null
  shortSummary?: string | null
  itinerary?: Array<{ day: number; title: string; description: string }>
  inclusions?: string[]
  exclusions?: string[]
  duration?: string | null
  branch?: string | null
  preferredTimes?: string | null
  startDate?: Date | null
  registrationFee?: number | null
  fullFee?: number | null
  capacity?: number | null
  requirements?: string | null
  starterItems?: string | null
  certificateIncluded?: boolean | null
  Agreement?: string | null
  courseLevel?: string | null
  courseMode?: string | null
  isPublished?: boolean | null
  status?: 'draft' | 'published' | null
  publicBookingEnabled?: boolean | null
  isWebsiteVisible?: boolean | null
  categoryKey?: string | null
  categoryName?: string | null
  currency?: string | null
  storeId?: string | null
  storeName?: string | null
}
