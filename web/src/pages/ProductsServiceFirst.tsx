import { flushSync } from 'react-dom'
import { UnsavedChangesGuard } from '../hooks/useUnsavedChanges'
import SafeFirebaseImage from '../components/SafeFirebaseImage'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import './Products.css'
import { requestAiAdvisor } from '../api/aiAdvisor'
import { ProductImageUploadError } from '../api/productImageUpload'
import { uploadToSharedMediaLibrary } from '../api/sharedMediaUpload'
import MediaAssetPicker from '../components/MediaAssetPicker'
import { db, functions } from '../firebase'
import { useActiveStore } from '../hooks/useActiveStore'
import { useStorePreferenceSync } from '../hooks/useStorePreferenceSync'
import { useMemberships } from '../hooks/useMemberships'
import type { ItemType, Product } from '../types/product'
import { productMatchesSearch } from '../utils/productSearch'
import { CategorySelect } from '../components/CategorySelect'
import { ITEM_CATEGORIES } from '../utils/itemCategories'
import {
  MAX_ITEM_IMAGES,
  moveItemImage,
  normalizeItemImages,
  removeItemImage,
  setItemCoverImage,
} from '../utils/itemImages'

type ItemFormType = 'product' | 'service' | 'made_to_order' | 'course' | 'tour_package' | 'digital_item'
type ServiceKind = 'consultation' | 'quote_request' | 'tour_package'
type TourItineraryDay = { day: number; title: string; description: string }
type CourseMode = 'online' | 'in_person' | 'hybrid'

type Draft = {
  name: string
  itemType: ItemFormType
  category: string
  subcategory: string
  price: string
  currency: string
  costPrice: string
  description: string
  sku: string
  openingStock: string
  reorderPoint: string
  expiryDate: string
  imageUrl: string
  imageUrls: string[]
  imageAlt: string
  brand: string
  serviceKind: ServiceKind
  destination: string
  tourStyle: string
  durationDays: string
  durationNights: string
  startingCity: string
  endingCity: string
  shortSummary: string
  itinerary: TourItineraryDay[]
  inclusions: string[]
  exclusions: string[]
  durationMinutes: string
  location: string
  requiresDateTime: boolean
  appointmentRequirement: '' | 'inherit' | 'required' | 'none'
  requiresNotes: boolean
  requiresDestinationOrTopic: boolean
  allowDepositPayment: boolean
  depositAmount: string
  courseLevel: string
  registrationFee: string
  duration: string
  branch: string
  preferredTimes: string
  startDate: string
  fullFee: string
  capacity: string
  requirements: string
  starterItems: string
  certificateIncluded: boolean
  Agreement: string
  courseMode: CourseMode
  classTimes: string
  isWebsiteVisible: boolean
  publicBookingEnabled: boolean
}

type ListingType = 'product' | 'service' | 'course'
type SalesMode = 'buy_now' | 'book_now' | 'register' | 'request_quote'

const PRODUCT_CATEGORY = 'General Products'
const SERVICE_CATEGORY = 'General Services'
const EDUCATION_CATEGORY = 'Education'
const TOUR_CATEGORY = 'Travel & Tours'
const PRICE_CURRENCIES = [
  { code: 'GHS', label: 'GHS — Ghana cedi' },
  { code: 'USD', label: 'USD — US dollar' },
] as const

type CurrencyRateState = {
  usdToGhs: number
  ghsToUsd: number
  provider: string
  providerUrl: string
  providerUpdatedAt: string | null
  fetchedAt: string
  refreshCadence: 'weekly_monday'
}

const blankDraft: Draft = {
  name: '',
  itemType: 'product',
  category: PRODUCT_CATEGORY,
  subcategory: '',
  price: '',
  currency: 'GHS',
  costPrice: '',
  description: '',
  sku: '',
  openingStock: '',
  reorderPoint: '',
  expiryDate: '',
  imageUrl: '',
  imageUrls: [],
  imageAlt: '',
  brand: '',
  serviceKind: 'consultation',
  destination: '',
  tourStyle: '',
  durationDays: '',
  durationNights: '',
  startingCity: '',
  endingCity: '',
  shortSummary: '',
  itinerary: [{ day: 1, title: '', description: '' }],
  inclusions: [''],
  exclusions: [''],
  durationMinutes: '',
  location: '',
  requiresDateTime: false,
  appointmentRequirement: '',
  requiresNotes: false,
  requiresDestinationOrTopic: false,
  allowDepositPayment: false,
  depositAmount: '',
  courseLevel: '',
  registrationFee: '',
  duration: '',
  branch: '',
  preferredTimes: '',
  startDate: '',
  fullFee: '',
  capacity: '',
  requirements: '',
  starterItems: '',
  certificateIncluded: false,
  Agreement: '',
  courseMode: 'in_person',
  classTimes: '',
  isWebsiteVisible: false,
  publicBookingEnabled: true,
}

function titleCase(value: string) {
  return value.trim().toLowerCase().replace(/\b[a-z]/g, letter => letter.toUpperCase())
}

function cleanNumber(value: unknown): number | null {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) return null
  return parsed
}

function cleanText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function cleanStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map(item => typeof item === 'string' ? item.trim() : '')
    .filter(Boolean)
}

function cleanItinerary(value: unknown): TourItineraryDay[] {
  if (!Array.isArray(value)) return []
  return value
    .map((entry, index) => {
      const record = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {}
      return {
        day: Math.max(1, Math.floor(Number(record.day) || index + 1)),
        title: typeof record.title === 'string' ? record.title.trim() : '',
        description: typeof record.description === 'string' ? record.description.trim() : '',
      }
    })
    .filter(entry => entry.title || entry.description)
}

function toDate(value: unknown): Date | null {
  if (!value) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof (value as any)?.toDate === 'function') {
    const parsed = (value as any).toDate()
    return parsed instanceof Date && !Number.isNaN(parsed.getTime()) ? parsed : null
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  return null
}

function formatDateInput(value: Date | null | undefined) {
  return value ? value.toISOString().slice(0, 10) : ''
}

function formatMoney(value: number | null | undefined, currency = 'GHS') {
  return typeof value === 'number' && Number.isFinite(value) ? `${currency || 'GHS'} ${value.toFixed(2)}` : '—'
}

function convertPrice(value: number | null | undefined, currency: string | null | undefined, rates: CurrencyRateState | null) {
  if (typeof value !== 'number' || !Number.isFinite(value) || !rates) return null
  const normalizedCurrency = (currency || 'GHS').trim().toUpperCase()
  if (normalizedCurrency === 'GHS') return { value: value * rates.ghsToUsd, currency: 'USD' }
  if (normalizedCurrency === 'USD') return { value: value * rates.usdToGhs, currency: 'GHS' }
  return null
}

function normalizeCategory(value: unknown, itemType: ItemType | ItemFormType) {
  const raw = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
  if (!raw) {
    if (itemType === 'course') return EDUCATION_CATEGORY
    if (itemType === 'tour_package') return TOUR_CATEGORY
    if (itemType === 'service' || itemType === 'made_to_order') return SERVICE_CATEGORY
    return PRODUCT_CATEGORY
  }
  return ITEM_CATEGORIES.find(category => category.toLowerCase() === raw.toLowerCase()) ?? raw
}

function formatItemType(itemType: ItemType) {
  if (itemType === 'made_to_order') return 'Booking'
  if (itemType === 'tour_package') return 'Tour Package'
  if (itemType === 'digital_item') return 'Digital Item'
  return titleCase(itemType)
}

function splitSentences(text: string) {
  return text
    .split(/(?<=[.!?])\s+/)
    .map(sentence => sentence.trim())
    .filter(Boolean)
}


function cleanSavedDescription(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[•·▪◦]/g, '-')
    .replace(/^\s*[-–—]\s*$/gm, '')
    .replace(/^\s*#{1,6}\s*/gm, '')
    .replace(/\*\*\s*([^*]+?)\s*\*\*/g, '**$1**')
    .replace(/\s-\s(?=\*\*[^*]{1,80}:)/g, '\n- ')
    .replace(/\*\*(?=[^*]{1,80}:\*\*)/g, '\n**')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim()
}

function buildAiDescriptionPrompt(draft: Draft): string {
  const details = {
    name: titleCase(draft.name.trim()),
    itemType: draft.itemType,
    category: normalizeCategory(draft.category, draft.itemType),
    price: cleanNumber(draft.price),
    currency: draft.currency.trim().toUpperCase() || 'GHS',
    sku: draft.sku.trim() || null,
    openingStock: cleanNumber(draft.openingStock),
    expiryDate: draft.expiryDate || null,
    serviceKind: draft.itemType === 'tour_package' ? 'tour_package' : draft.itemType === 'service' ? draft.serviceKind : null,
    destination: draft.itemType === 'tour_package' ? draft.destination.trim() || null : null,
    tourStyle: draft.itemType === 'tour_package' ? draft.tourStyle.trim() || null : null,
    durationDays: draft.itemType === 'tour_package' ? cleanNumber(draft.durationDays) : null,
    durationNights: draft.itemType === 'tour_package' ? cleanNumber(draft.durationNights) : null,
    startingCity: draft.itemType === 'tour_package' ? draft.startingCity.trim() || null : null,
    endingCity: draft.itemType === 'tour_package' ? draft.endingCity.trim() || null : null,
    durationMinutes: draft.itemType === 'service' ? cleanNumber(draft.durationMinutes) : null,
    location: draft.location.trim() || draft.branch.trim() || null,
    courseLevel: draft.itemType === 'course' ? draft.courseLevel.trim() || null : null,
    courseMode: draft.itemType === 'course' ? draft.courseMode : null,
    courseDuration: draft.itemType === 'course' ? draft.duration.trim() || null : null,
    classTimes: draft.itemType === 'course' ? draft.preferredTimes.trim() || draft.classTimes.trim() || null : null,
    requirements: draft.itemType === 'course' ? draft.requirements.trim() || null : null,
    starterItems: draft.itemType === 'course' ? draft.starterItems.trim() || null : null,
  }

  return [
    'You are writing a real customer-facing catalogue description for a Ghanaian store.',
    'Do not write a generic placeholder like “available from the store” or only mention category and price.',
    'Talk about the specific product/service/course name and what a customer can use it for.',
    'Use warm, natural, simple English. Avoid medical claims, guaranteed results, or invented ingredients/specifications.',
    'If some facts are missing, infer safe everyday uses from the name and category, but do not pretend to know exact ingredients, materials, sizes, or technical specs.',
    'Format exactly as plain text with:',
    '1) One strong opening paragraph of 2-3 sentences.',
    '2) Three benefit bullets, each starting with "-".',
    '3) One line starting with "Best for:".',
    '4) One short call-to-action line.',
    'Keep it between 120 and 220 words unless the product details require less.',
    'Item details JSON:',
    JSON.stringify(details),
  ].join('\n')
}

function getProductDescriptionAngle(itemName: string, category: string) {
  const source = `${itemName} ${category}`.toLowerCase()

  if (/skin|glow|cream|lotion|soap|serum|beauty|cosmetic|face|body/.test(source)) {
    return {
      audience: 'customers who care about looking fresh, feeling confident, and keeping their daily beauty routine simple',
      sensory: 'smooth, clean, and self-care focused',
      uses: 'daily personal care, beauty shelves, gifting, and salon or boutique recommendations',
      benefits: [
        'Supports a polished self-care routine with a product customers can easily remember and ask for again.',
        'Works well as a beauty-focused item for shoppers comparing glow, skin-care, or personal-care options.',
        'Presents neatly on your catalogue so customers understand the value before they place an order.',
      ],
    }
  }

  if (/food|drink|beverage|snack|rice|oil|spice|tea|coffee|juice/.test(source)) {
    return {
      audience: 'customers who want dependable food and beverage options for home, work, events, or everyday use',
      sensory: 'fresh, practical, and easy to enjoy',
      uses: 'daily meals, quick restocking, pantry planning, office use, and small gatherings',
      benefits: [
        'Makes shopping easier by clearly presenting what the item is and why it fits everyday needs.',
        'Helps customers choose a ready-to-order option from your food and beverage selection.',
        'Works well for repeat purchases when customers want familiar quality and convenient availability.',
      ],
    }
  }

  if (/fashion|cloth|dress|shirt|shoe|bag|watch|jewellery|jewelry|wear/.test(source)) {
    return {
      audience: 'customers who want stylish pieces that are easy to match with everyday or occasion looks',
      sensory: 'stylish, presentable, and confidence-building',
      uses: 'personal styling, gifting, events, work outfits, casual wear, and wardrobe refreshes',
      benefits: [
        'Gives shoppers a clearer idea of how the item can fit their style and daily dressing needs.',
        'Highlights the product as a practical choice for customers who want a neat, ready-to-buy fashion option.',
        'Helps your listing feel more complete so customers can decide with confidence.',
      ],
    }
  }

  if (/electronic|phone|charger|speaker|cable|adapter|laptop|device|gadget/.test(source)) {
    return {
      audience: 'customers who want useful electronics that make daily work, communication, or entertainment easier',
      sensory: 'practical, modern, and convenience-focused',
      uses: 'home use, office work, travel, school, gifting, and everyday digital needs',
      benefits: [
        'Explains the product in a way that helps customers connect it to real daily tasks.',
        'Positions the item as a convenient option for shoppers comparing useful tech accessories or devices.',
        'Makes the listing stronger by showing why the item deserves attention beyond the price alone.',
      ],
    }
  }

  return {
    audience: 'customers who want a useful, reliable item they can buy with confidence from your store',
    sensory: 'practical, neat, and customer-friendly',
    uses: 'everyday use, gifting, shop restocking, personal needs, and convenient local ordering',
    benefits: [
      'Describes the item clearly so customers understand what they are buying and why it may suit them.',
      'Helps your product stand out with more detail than a short availability note.',
      'Gives shoppers enough confidence to ask questions, place an order, or save the item for later.',
    ],
  }
}

function generateItemDescription(draft: Draft): string {
  const itemName = titleCase(draft.name.trim()) || (draft.itemType === 'course' ? 'This course' : draft.itemType === 'tour_package' ? 'This tour' : draft.itemType === 'service' ? 'This service' : 'This product')
  const category = normalizeCategory(draft.category, draft.itemType)
  const locationText = draft.location.trim()

  if (draft.itemType === 'tour_package') {
    const destination = draft.destination.trim() || 'the selected destination'
    const durationDays = cleanNumber(draft.durationDays)
    const durationNights = cleanNumber(draft.durationNights)
    const route = [draft.startingCity.trim(), draft.endingCity.trim()].filter(Boolean).join(' to ')
    const durationText = durationDays
      ? `${durationDays} day${durationDays === 1 ? '' : 's'}${durationNights !== null ? ` / ${durationNights} night${durationNights === 1 ? '' : 's'}` : ''}`
      : ''
    const intro = draft.shortSummary.trim()
      || `${itemName} is a curated tour package to ${destination}${durationText ? ` lasting ${durationText}` : ''}.`
    const routeText = route ? `The journey runs from ${route}.` : ''
    const styleText = draft.tourStyle.trim() ? `Tour style: ${draft.tourStyle.trim()}.` : ''
    return cleanSavedDescription([
      intro,
      routeText,
      styleText,
      '- Review the itinerary, inclusions, and exclusions before choosing a departure.',
      '- Select an available trip date and book the number of travellers you need.',
      '- Deposit or full-payment options can be offered when enabled for this package.',
      'Best for: travellers who want a clearly structured package with bookable departures.',
    ].filter(Boolean).join('\n\n'))
  }

  if (draft.itemType === 'course') {
    const level = draft.courseLevel.trim() || 'all levels'
    const duration = draft.duration.trim()
    const mode = draft.courseMode === 'online' ? 'online' : draft.courseMode === 'hybrid' ? 'in online and in-person formats' : 'in person'
    const classTimes = draft.preferredTimes.trim() || draft.classTimes.trim()
    const fee = cleanNumber(draft.price)
    const feeText = fee !== null ? `Course fee: ${draft.currency || 'GHS'} ${fee.toFixed(2)}.` : ''
    const intro = `${itemName} is a ${level} ${category.toLowerCase()} programme designed for learners who want practical guidance, steady progress, and skills they can apply with confidence.`
    const details = `Classes are offered ${mode}${(draft.branch.trim() || locationText) ? ` at ${draft.branch.trim() || locationText}` : ''}${classTimes ? `, with sessions scheduled ${classTimes}` : ''}${duration ? `, over ${duration}` : ''}.`
    const benefits = ['- Learn through a structured programme that is easy to understand and follow.', '- Build confidence with lessons focused on practical progress, not only theory.', '- Register through the store and keep payment or enquiry records in one place.']
    return cleanSavedDescription([intro, details, ...benefits, feeText, 'Best for: learners who want a clear course option with simple registration.'].filter(Boolean).join('\n\n'))
  }

  if (draft.itemType === 'service') {
    const duration = cleanNumber(draft.durationMinutes)
    const intro = `${itemName} is a ${category.toLowerCase()} service for customers who want professional support, clear booking steps, and a dependable experience from enquiry to completion.`
    const booking = `${locationText ? `It is offered at ${locationText}. ` : ''}Customers can request or book a preferred date and time, share notes about what they need, and keep payment or appointment details organised through the store.`
    const benefits = ['- Gives customers a simple way to understand the service before booking.', '- Helps reduce back-and-forth by setting clear expectations for enquiries and appointments.', '- Works well for customers who prefer convenient ordering, booking, and follow-up.']
    const durationText = duration ? `Typical session time: about ${duration} minutes.` : ''
    return cleanSavedDescription([intro, booking, ...benefits, durationText, 'Best for: customers who want reliable service with an easy booking process.'].filter(Boolean).join('\n\n'))
  }

  const fee = cleanNumber(draft.price)
  const stockCount = cleanNumber(draft.openingStock)
  const angle = getProductDescriptionAngle(itemName, category)
  const categoryPhrase = category === PRODUCT_CATEGORY ? 'product' : `${category.toLowerCase()} item`
  const priceText = fee !== null ? `Price: ${draft.currency || 'GHS'} ${fee.toFixed(2)}.` : ''
  const stockText = stockCount !== null ? `Current stock: ${stockCount} available before new sales are recorded.` : ''
  const skuText = draft.sku.trim() ? `SKU / code: ${draft.sku.trim()}.` : ''
  const expiryText = draft.expiryDate ? `Expiry date: ${draft.expiryDate}.` : ''
  const intro = `${itemName} is a ${categoryPhrase} made for ${angle.audience}. It gives shoppers a clearer reason to choose the item by explaining how it fits real customer needs, not just that it is available.`
  const details = `With a ${angle.sensory} appeal, ${itemName} is suitable for ${angle.uses}. It can be shared in your catalogue, recommended during customer conversations, and ordered based on availability.`
  const closing = 'Best for: customers who want a clear, convenient product option and enough information to decide before buying.'
  const cta = 'Order now, ask about availability, or contact the store for guidance before purchase.'

  return cleanSavedDescription([intro, details, ...angle.benefits.map(benefit => `- ${benefit}`), priceText, stockText, skuText, expiryText, closing, cta].filter(Boolean).join('\n\n'))
}

function improveDescription(text: string): string {
  const cleaned = cleanSavedDescription(text)

  if (!cleaned) return ''

  // If the text already has useful structure, preserve it after cleaning.
  if (cleaned.includes('\n') || /^[-*]\s+/m.test(cleaned) || /\*\*[^*]+:\*\*/.test(cleaned)) {
    return cleaned
  }

  const sentences = splitSentences(cleaned)
  if (sentences.length >= 2) return sentences.slice(0, 5).join(' ')

  const chunks = cleaned
    .split(/,\s+/)
    .map(chunk => chunk.trim())
    .filter(Boolean)
    .slice(0, 5)

  const rebuilt = chunks.join('. ')
  return rebuilt.endsWith('.') ? rebuilt : `${rebuilt}.`
}

function normalizeProduct(id: string, data: Record<string, unknown>): Product {
  const itemType: ItemType =
    data.itemType === 'course' || data.itemType === 'service' || data.itemType === 'made_to_order' || data.itemType === 'tour_package' || data.itemType === 'digital_item'
      ? data.itemType
      : 'product'
  const itemFormType: ItemFormType = itemType === 'course' || (itemType === 'service' && data.listingType === 'course') ? 'course' : itemType
  const name = typeof data.name === 'string' && data.name.trim() ? titleCase(data.name) : 'Untitled item'
  const imageUrls = normalizeItemImages(data.imageUrl, data.imageUrls)
  const imageUrl = imageUrls[0] || null
  return {
    id,
    name,
    itemType,
    category: normalizeCategory(data.category, itemFormType),
    subcategory: typeof data.subcategory === 'string' && data.subcategory.trim() ? data.subcategory.trim() : null,
    description: typeof data.description === 'string' && data.description.trim() ? cleanSavedDescription(data.description) : null,
    sku: itemType === 'product' && typeof data.sku === 'string' && data.sku.trim() ? data.sku.trim() : null,
    barcode: itemType === 'product' && typeof data.barcode === 'string' && data.barcode.trim() ? data.barcode.trim() : null,
    price: cleanNumber(data.price),
    costPrice: itemType === 'product' ? cleanNumber(data.costPrice) : null,
    stockCount: itemType === 'product' ? cleanNumber(data.stockCount) : null,
    reorderPoint: itemType === 'product' ? cleanNumber(data.reorderPoint ?? data.reorderLevel) : null,
    taxRate: cleanNumber(data.taxRate),
    expiryDate: itemType === 'product' ? toDate(data.expiryDate) : null,
    productionDate: itemType === 'product' ? toDate(data.productionDate) : null,
    brand: itemType === 'product' ? cleanText(data.brand ?? data.manufacturerName) : null,
    manufacturerName: itemType === 'product' ? cleanText(data.manufacturerName ?? data.brand) : null,
    batchNumber: itemType === 'product' && typeof data.batchNumber === 'string' ? data.batchNumber : null,
    showOnReceipt: itemType === 'product' && data.showOnReceipt === true,
    imageUrl,
    imageUrls,
    imageAlt: typeof data.imageAlt === 'string' && data.imageAlt.trim() ? data.imageAlt.trim() : name,
    isPublished: data.isPublished === true,
    status: data.status === 'published' ? 'published' : 'draft',
    isWebsiteVisible: data.isWebsiteVisible === true,
    publicBookingEnabled: typeof data.publicBookingEnabled === 'boolean' ? data.publicBookingEnabled : data.isWebsiteVisible === true,
    storeId: cleanText(data.storeId),
    storeName: cleanText(data.storeName),
    currency: cleanText(data.currency),
    listingType: cleanText(data.listingType) as Product['listingType'],
    serviceKind: cleanText(data.serviceKind),
    requiresDateTime: typeof data.requiresDateTime === 'boolean' ? data.requiresDateTime : undefined,
    appointmentRequirement: data.appointmentRequirement === 'inherit' || data.appointmentRequirement === 'required' || data.appointmentRequirement === 'none' ? data.appointmentRequirement : null,
    destination: cleanText(data.destination),
    tourStyle: cleanText(data.tourStyle),
    durationDays: cleanNumber(data.durationDays),
    durationNights: cleanNumber(data.durationNights),
    startingCity: cleanText(data.startingCity),
    endingCity: cleanText(data.endingCity),
    shortSummary: cleanText(data.shortSummary),
    itinerary: cleanItinerary(data.itinerary),
    inclusions: cleanStringArray(data.inclusions),
    exclusions: cleanStringArray(data.exclusions),
    duration: cleanText(data.duration),
    branch: cleanText(data.branch ?? data.location),
    preferredTimes: cleanText(data.preferredTimes ?? data.classTimes),
    startDate: toDate(data.startDate),
    registrationFee: cleanNumber(data.registrationFee),
    fullFee: cleanNumber(data.fullFee),
    capacity: cleanNumber(data.capacity),
    requirements: cleanText(data.requirements),
    starterItems: cleanText(data.starterItems),
    certificateIncluded: typeof data.certificateIncluded === 'boolean' ? data.certificateIncluded : null,
    Agreement: cleanText(data.Agreement),
    courseLevel: cleanText(data.courseLevel),
    courseMode: cleanText(data.courseMode),
    lastReceiptAt: data.lastReceiptAt,
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
    sortOrder: cleanNumber(data.sortOrder),
  }
}

function getProductSortTime(product: Product): number {
  return toDate(product.updatedAt)?.getTime() ?? toDate(product.createdAt)?.getTime() ?? 0
}

function buildSavePayload(draft: Draft, storeId: string, rates: CurrencyRateState | null) {
  const isTourPackage = draft.itemType === 'tour_package'
  const isService = draft.itemType === 'service' || draft.itemType === 'made_to_order' || isTourPackage
  const isCourse = draft.itemType === 'course'
  const behavesLikeService = draft.itemType !== 'product' && draft.itemType !== 'digital_item'
  const name = titleCase(draft.name)
  const category = normalizeCategory(draft.category, draft.itemType)
  const price = cleanNumber(draft.price)
  if (!name) throw new Error('Name is required.')
  if (price === null) throw new Error('Price is required.')
  if (isService && !category) throw new Error('Service category is required.')
  if (isTourPackage && !draft.destination.trim()) throw new Error('Destination is required for a tour package.')
  if (isTourPackage && cleanNumber(draft.durationDays) === null) throw new Error('Enter the number of tour days.')
  if (isService && !['book_now', 'request_quote'].includes(draft.serviceKind === 'quote_request' ? 'request_quote' : 'book_now')) {
    throw new Error('Service sales mode is required.')
  }
  if (isCourse && !category) throw new Error('Course category is required.')
  if (isCourse && !draft.courseMode) throw new Error('Course enrollment mode is required.')

  const serviceKind: ServiceKind = isTourPackage ? 'tour_package' : isCourse ? 'consultation' : draft.serviceKind
  const listingType: ListingType = isCourse ? 'course' : isService ? 'service' : 'product'
  const salesMode: SalesMode = isCourse
    ? 'register'
    : isService
    ? serviceKind === 'quote_request'
      ? 'request_quote'
      : 'book_now'
    : 'buy_now'
  const imageUrls = normalizeItemImages(draft.imageUrl, draft.imageUrls)
  const trimmedImageUrl = imageUrls[0] || ''
  const currency = draft.currency.trim().toUpperCase()
  if (currency !== 'GHS' && currency !== 'USD') throw new Error('Choose GHS or USD for the item price.')
  if (currency === 'USD' && !rates) throw new Error('The USD/GHS conversion rate is still loading. Try again in a moment.')
  const priceGhs = currency === 'GHS' ? price : rates ? price * rates.usdToGhs : null
  const priceUsd = currency === 'USD' ? price : rates ? price * rates.ghsToUsd : null
  const categoryName = category
  const categoryKey = category.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
  const description = cleanSavedDescription(draft.description)
  const brand = behavesLikeService ? null : draft.brand.trim() || null

  return {
    storeId,
    storeName: null,
    name,
    itemType: draft.itemType,
    listingType,
    serviceKind: isCourse ? 'course_enrollment' : serviceKind,
    salesMode,
    enrollmentMode: isCourse ? 'always_open' : isTourPackage ? 'scheduled' : null,
    category,
    subcategory: draft.subcategory.trim() || null,
    categoryKey,
    categoryName,
    status: 'published',
    description: description || null,
    price,
    currency,
    priceGhs: priceGhs === null ? null : Math.round(priceGhs * 100) / 100,
    priceUsd: priceUsd === null ? null : Math.round(priceUsd * 100) / 100,
    exchangeRateUsdToGhs: rates?.usdToGhs ?? null,
    exchangeRateUpdatedAt: rates?.fetchedAt ?? null,
    costPrice: behavesLikeService ? null : cleanNumber(draft.costPrice),
    sku: behavesLikeService ? null : draft.sku.trim() || null,
    barcode: behavesLikeService ? null : draft.sku.trim() || null,
    stockCount: behavesLikeService ? null : cleanNumber(draft.openingStock),
    reorderPoint: behavesLikeService ? null : cleanNumber(draft.reorderPoint),
    expiryDate: behavesLikeService || !draft.expiryDate ? null : new Date(draft.expiryDate),
    durationMinutes: isService && !isTourPackage ? cleanNumber(draft.durationMinutes) : null,
    destination: isTourPackage ? draft.destination.trim() || null : null,
    tourStyle: isTourPackage ? draft.tourStyle.trim() || null : null,
    durationDays: isTourPackage ? cleanNumber(draft.durationDays) : null,
    durationNights: isTourPackage ? cleanNumber(draft.durationNights) : null,
    startingCity: isTourPackage ? draft.startingCity.trim() || null : null,
    endingCity: isTourPackage ? draft.endingCity.trim() || null : null,
    shortSummary: isTourPackage ? draft.shortSummary.trim() || null : null,
    itinerary: isTourPackage ? cleanItinerary(draft.itinerary) : [],
    inclusions: isTourPackage ? cleanStringArray(draft.inclusions) : [],
    exclusions: isTourPackage ? cleanStringArray(draft.exclusions) : [],
    location: behavesLikeService && !isTourPackage ? (draft.branch.trim() || draft.location.trim() || null) : null,
    branch: isCourse ? draft.branch.trim() || null : null,
    requiresDateTime: isService ? (draft.appointmentRequirement === 'required' || (!draft.appointmentRequirement && draft.requiresDateTime)) : null,
    appointmentRequirement: isService && draft.serviceKind !== 'quote_request' ? draft.appointmentRequirement || null : null,
    requiresNotes: isService ? draft.requiresNotes : null,
    requiresDestinationOrTopic: isService ? draft.requiresDestinationOrTopic : null,
    allowDepositPayment: behavesLikeService ? draft.allowDepositPayment : null,
    depositAmount: behavesLikeService ? cleanNumber(draft.depositAmount) : null,
    courseLevel: isCourse ? draft.courseLevel.trim() || null : null,
    registrationFee: isCourse ? cleanNumber(draft.registrationFee) : null,
    duration: isCourse ? draft.duration.trim() || null : null,
    preferredTimes: isCourse ? draft.preferredTimes.trim() || null : null,
    startDate: isCourse && draft.startDate ? new Date(draft.startDate) : null,
    fullFee: isCourse ? cleanNumber(draft.fullFee) ?? price : null,
    capacity: isCourse || isTourPackage ? cleanNumber(draft.capacity) : null,
    requirements: isCourse ? draft.requirements.trim() || null : null,
    starterItems: isCourse ? draft.starterItems.trim() || null : null,
    certificateIncluded: isCourse ? draft.certificateIncluded : null,
    Agreement: isCourse ? draft.Agreement.trim() || null : null,
    courseMode: isCourse ? draft.courseMode : null,
    classTimes: isCourse ? draft.preferredTimes.trim() || draft.classTimes.trim() || null : null,
    productionDate: null,
    brand,
    manufacturerName: brand,
    batchNumber: null,
    showOnReceipt: false,
    imageUrl: trimmedImageUrl || null,
    imageUrls,
    imageAlt: draft.imageAlt.trim() || name,
    isPublished: true,
    publishedAt: serverTimestamp(),
    isWebsiteVisible: draft.isWebsiteVisible,
    publicBookingEnabled: isService ? draft.publicBookingEnabled : false,
    featuredRank: null,
    rankingScore: null,
    updatedAt: serverTimestamp(),
  }
}

function normalizeName(value: string) {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs)
  })
  try {
    return await Promise.race([promise, timeoutPromise])
  } finally {
    if (timeoutId) clearTimeout(timeoutId)
  }
}

const PRODUCT_SEARCH_KEY_PREFIX = 'sedifex-products-search-'

type ProductsServiceFirstProps = {
  initialItemType?: 'product' | 'service' | 'course'
  openEditorInitially?: boolean
  onEditorClose?: (result: { saved: boolean; message?: string }) => void
}

export default function ProductsServiceFirst({
  initialItemType = 'product',
  openEditorInitially = false,
  onEditorClose,
}: ProductsServiceFirstProps) {
  const { storeId } = useActiveStore()
  const { memberships } = useMemberships()
  const [items, setItems] = useState<Product[]>([])
  const [draft, setDraft] = useState<Draft>(() => ({ ...blankDraft, itemType: initialItemType, category: normalizeCategory('', initialItemType) }))
  const [editingId, setEditingId] = useState<string | null>(null)
  const [isEditorOpen, setIsEditorOpen] = useState(openEditorInitially)
  const [search, setSearch] = useState('')
  const [draftBaseline, setDraftBaseline] = useState(() => JSON.stringify({ ...blankDraft, itemType: initialItemType, category: normalizeCategory('', initialItemType) }))
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const actionInFlight = useRef(false)
  const returnScroll = useRef<number | null>(null)
  const dirty = isEditorOpen && JSON.stringify(draft) !== draftBaseline
  useEffect(() => {
    setDraftBaseline(JSON.stringify(draft))
    // Opening a different item establishes its saved baseline.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId, isEditorOpen])

  function confirmDiscard() {
    return !dirty || window.confirm('Discard your unsaved item changes?')
  }
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [imageUploadState, setImageUploadState] = useState<'idle' | 'uploading' | 'success' | 'failed'>('idle')
  const [imageStatusMessage, setImageStatusMessage] = useState('')
  const [isGeneratingDescription, setIsGeneratingDescription] = useState(false)
  const [currencyRates, setCurrencyRates] = useState<CurrencyRateState | null>(null)
  const [currencyRateError, setCurrencyRateError] = useState('')

  const activeMembership = useMemo(() => memberships.find(member => member.storeId === storeId) ?? null, [memberships, storeId])
  const canManage = activeMembership?.role === 'owner'
  const isTourPackage = draft.itemType === 'tour_package'
  const isService = draft.itemType === 'service' || draft.itemType === 'made_to_order'
  const isCourse = draft.itemType === 'course'
  const behavesLikeService = isService || isCourse || isTourPackage
  const categoryOptions = useMemo(() => Array.from(new Set([...ITEM_CATEGORIES, ...items.map(item => normalizeCategory(item.category, item.itemType))])), [items])
  const draftPriceNumber = cleanNumber(draft.price)
  const draftConvertedPrice = useMemo(
    () => convertPrice(draftPriceNumber, draft.currency, currencyRates),
    [draft.currency, draftPriceNumber, currencyRates],
  )
  const galleryImages = useMemo(
    () => normalizeItemImages(draft.imageUrl, draft.imageUrls),
    [draft.imageUrl, draft.imageUrls],
  )

  function applyGalleryImages(images: string[]) {
    const normalized = normalizeItemImages('', images)
    setDraft(current => ({
      ...current,
      imageUrl: normalized[0] || '',
      imageUrls: normalized,
    }))
  }

  function appendGalleryImages(images: string[]) {
    setDraft(current => {
      const normalized = normalizeItemImages(current.imageUrl, [...current.imageUrls, ...images])
      return {
        ...current,
        imageUrl: normalized[0] || '',
        imageUrls: normalized,
      }
    })
  }

  function updateCoverImageUrl(value: string) {
    setDraft(current => {
      const previousCover = current.imageUrl.trim()
      const remainingImages = normalizeItemImages('', current.imageUrls)
        .filter(image => image !== previousCover)
      const normalized = normalizeItemImages(value, remainingImages)
      return {
        ...current,
        imageUrl: value,
        imageUrls: normalized,
      }
    })
  }

  function setGalleryCover(imageUrl: string) {
    applyGalleryImages(setItemCoverImage(galleryImages, imageUrl))
  }

  function removeGalleryImage(imageUrl: string) {
    applyGalleryImages(removeItemImage(galleryImages, imageUrl))
  }

  function moveGalleryImage(imageUrl: string, direction: -1 | 1) {
    applyGalleryImages(moveItemImage(galleryImages, imageUrl, direction))
  }

  function updateItineraryDay(index: number, field: 'title' | 'description', value: string) {
    setDraft(current => ({
      ...current,
      itinerary: current.itinerary.map((day, dayIndex) => dayIndex === index ? { ...day, [field]: value } : day),
    }))
  }

  function addItineraryDay() {
    setDraft(current => ({
      ...current,
      itinerary: [...current.itinerary, { day: current.itinerary.length + 1, title: '', description: '' }],
    }))
  }

  function removeItineraryDay(index: number) {
    setDraft(current => {
      const next = current.itinerary
        .filter((_, dayIndex) => dayIndex !== index)
        .map((day, dayIndex) => ({ ...day, day: dayIndex + 1 }))
      return { ...current, itinerary: next.length ? next : [{ day: 1, title: '', description: '' }] }
    })
  }

  function updateTourList(field: 'inclusions' | 'exclusions', index: number, value: string) {
    setDraft(current => ({
      ...current,
      [field]: current[field].map((entry, entryIndex) => entryIndex === index ? value : entry),
    }))
  }

  function addTourListEntry(field: 'inclusions' | 'exclusions') {
    setDraft(current => ({ ...current, [field]: [...current[field], ''] }))
  }

  function removeTourListEntry(field: 'inclusions' | 'exclusions', index: number) {
    setDraft(current => {
      const next = current[field].filter((_, entryIndex) => entryIndex !== index)
      return { ...current, [field]: next.length ? next : [''] }
    })
  }

  useEffect(() => {
    let cancelled = false
    const loadRates = async () => {
      try {
        const callable = httpsCallable<Record<string, never>, CurrencyRateState>(functions, 'getCurrencyRates')
        const response = await callable({})
        if (cancelled) return
        setCurrencyRates(response.data)
        setCurrencyRateError('')
      } catch (rateError) {
        if (cancelled) return
        console.warn('[products] Unable to load currency rate', rateError)
        setCurrencyRateError('Currency conversion is temporarily unavailable.')
      }
    }
    void loadRates()
    return () => {
      cancelled = true
    }
  }, [])

  const { clearPreference: clearSearchPreference } = useStorePreferenceSync<string>({
    storeId,
    keyPrefix: PRODUCT_SEARCH_KEY_PREFIX,
    value: search,
    defaultValue: '',
    apply: restored => setSearch(restored),
    serialize: current => current,
    deserialize: raw => raw,
    debugName: 'products',
  })

  useEffect(() => {
    if (!storeId) {
      setItems([])
      return
    }
    const q = query(collection(db, 'products'), where('storeId', '==', storeId), limit(500))
    return onSnapshot(q, snapshot => {
      const rows = snapshot.docs
        .map(documentSnapshot => normalizeProduct(documentSnapshot.id, documentSnapshot.data() as Record<string, unknown>))
        .sort((a, b) => getProductSortTime(b) - getProductSortTime(a) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
      setItems(rows)
    })
  }, [storeId])

  function updateDraft(key: keyof Draft, value: string) {
    setDraft(current => {
      if (key === 'itemType') {
        const nextItemType = value as ItemFormType
        const currentCategory = normalizeCategory(current.category, current.itemType)
        const shouldSwitchToProduct = nextItemType === 'product' && (currentCategory === SERVICE_CATEGORY || currentCategory === EDUCATION_CATEGORY || currentCategory === TOUR_CATEGORY)
        const shouldSwitchToService = nextItemType === 'service' && (currentCategory === PRODUCT_CATEGORY || currentCategory === EDUCATION_CATEGORY || currentCategory === TOUR_CATEGORY)
        const shouldSwitchToCourse = nextItemType === 'course' && (currentCategory === PRODUCT_CATEGORY || currentCategory === SERVICE_CATEGORY || currentCategory === TOUR_CATEGORY)
        const shouldSwitchToTour = nextItemType === 'tour_package' && currentCategory !== TOUR_CATEGORY
        return {
          ...current,
          itemType: nextItemType,
          subcategory: '',
          category: shouldSwitchToProduct
            ? PRODUCT_CATEGORY
            : shouldSwitchToService
            ? SERVICE_CATEGORY
            : shouldSwitchToCourse
            ? EDUCATION_CATEGORY
            : shouldSwitchToTour
            ? TOUR_CATEGORY
            : normalizeCategory(current.category, nextItemType),
          sku: nextItemType === 'product' ? current.sku : '',
          openingStock: nextItemType === 'product' ? current.openingStock : '',
          reorderPoint: nextItemType === 'product' ? current.reorderPoint : '',
          expiryDate: nextItemType === 'product' ? current.expiryDate : '',
          branch: nextItemType === 'course' ? current.branch || current.location : current.branch,
          preferredTimes: nextItemType === 'course' ? current.preferredTimes || current.classTimes : current.preferredTimes,
          costPrice: nextItemType === 'product' ? current.costPrice : '',
          serviceKind: nextItemType === 'tour_package' ? 'tour_package' : nextItemType === 'service' ? (current.serviceKind === 'quote_request' ? 'quote_request' : 'consultation') : current.serviceKind,
        }
      }
      if (key === 'certificateIncluded') return { ...current, certificateIncluded: value === 'true' }
      return { ...current, [key]: value }
    })
  }

  async function handleGenerateDescription() {
    if (isGeneratingDescription) return
    if (!draft.name.trim()) {
      setError('Enter the item name first.')
      return
    }
    if (draft.description.trim() && !window.confirm('Replace the current description with an AI-generated one?')) return

    setError('')
    setMessage('')
    setIsGeneratingDescription(true)
    try {
      const response = await requestAiAdvisor({
        question: buildAiDescriptionPrompt(draft),
        storeId: storeId ?? undefined,
        jsonContext: { source: 'products-service-first-description', draft },
      })
      const generated = cleanSavedDescription(typeof response.advice === 'string' ? response.advice : '')
      if (!generated) throw new Error('AI returned an empty description.')
      updateDraft('description', generated)
      setMessage('AI generated a richer description. Review and edit before saving.')
    } catch (aiError) {
      console.error('[products-service-first] AI description generation failed', aiError)
      updateDraft('description', generateItemDescription(draft))
      setError('AI could not be reached, so a richer local draft was generated instead. You can edit it before saving.')
    } finally {
      setIsGeneratingDescription(false)
    }
  }

  function resetForm(keepReturnScroll = false) {
    setEditingId(null)
    setIsEditorOpen(false)
    setDraft(current => ({
      ...blankDraft,
      itemType: current.itemType,
      category: normalizeCategory('', current.itemType),
      serviceKind: current.itemType === 'service' ? current.serviceKind : 'consultation',
      isWebsiteVisible: current.isWebsiteVisible,
      publicBookingEnabled: current.publicBookingEnabled,
    }))
    setError('')
    setImageUploadState('idle')
    setImageStatusMessage('')
    if (!keepReturnScroll && returnScroll.current !== null) {
      const scroll = returnScroll.current
      returnScroll.current = null
      requestAnimationFrame(() => window.scrollTo({ top: scroll }))
    }
  }

  function editItem(item: Product) {
    if (!confirmDiscard()) return
    returnScroll.current = window.scrollY
    const itemType: ItemFormType = item.itemType === 'course' || (item.itemType === 'service' && item.listingType === 'course') ? 'course' : item.itemType
    setEditingId(item.id)
    setIsEditorOpen(true)
    setDraft({
      name: item.name,
      itemType,
      category: normalizeCategory(item.category, itemType),
      subcategory: item.subcategory ?? '',
      price: typeof item.price === 'number' ? String(item.price) : '',
      currency: item.currency?.trim().toUpperCase() === 'USD' ? 'USD' : 'GHS',
      costPrice: itemType === 'product' && typeof item.costPrice === 'number' ? String(item.costPrice) : '',
      description: item.description ?? '',
      sku: itemType === 'product' ? item.sku ?? item.barcode ?? '' : '',
      openingStock: itemType === 'product' && typeof item.stockCount === 'number' ? String(item.stockCount) : '',
      reorderPoint: itemType === 'product' && typeof item.reorderPoint === 'number' ? String(item.reorderPoint) : '',
      expiryDate: itemType === 'product' ? formatDateInput(item.expiryDate) : '',
      imageUrl: item.imageUrl ?? item.imageUrls?.[0] ?? '',
      imageUrls: normalizeItemImages(item.imageUrl, item.imageUrls),
      imageAlt: item.imageAlt ?? item.name,
      brand: item.itemType === 'product' ? (item.brand ?? item.manufacturerName ?? '') : '',
      serviceKind: (item.itemType === 'tour_package' || (item as any).serviceKind === 'tour_package'
        ? 'tour_package'
        : (item as any).serviceKind === 'quote_request'
        ? 'quote_request'
        : 'consultation') as ServiceKind,
      destination: item.destination ?? '',
      tourStyle: item.tourStyle ?? '',
      durationDays: typeof item.durationDays === 'number' ? String(item.durationDays) : '',
      durationNights: typeof item.durationNights === 'number' ? String(item.durationNights) : '',
      startingCity: item.startingCity ?? '',
      endingCity: item.endingCity ?? '',
      shortSummary: item.shortSummary ?? '',
      itinerary: item.itinerary?.length ? item.itinerary : [{ day: 1, title: '', description: '' }],
      inclusions: item.inclusions?.length ? item.inclusions : [''],
      exclusions: item.exclusions?.length ? item.exclusions : [''],
      durationMinutes: typeof (item as any).durationMinutes === 'number' ? String((item as any).durationMinutes) : '',
      location: typeof (item as any).location === 'string' ? (item as any).location : '',
      requiresDateTime: item.requiresDateTime !== false,
      appointmentRequirement: item.appointmentRequirement ?? '',
      requiresNotes: (item as any).requiresNotes === true,
      requiresDestinationOrTopic: (item as any).requiresDestinationOrTopic === true,
      allowDepositPayment: (item as any).allowDepositPayment === true,
      depositAmount: typeof (item as any).depositAmount === 'number' ? String((item as any).depositAmount) : '',
      courseLevel: typeof (item as any).courseLevel === 'string' ? (item as any).courseLevel : '',
      registrationFee: typeof item.registrationFee === 'number' ? String(item.registrationFee) : '',
      duration: typeof item.duration === 'string' ? item.duration : '',
      branch: item.branch ?? (typeof (item as any).location === 'string' ? (item as any).location : ''),
      preferredTimes: item.preferredTimes ?? (typeof (item as any).classTimes === 'string' ? (item as any).classTimes : ''),
      startDate: formatDateInput(item.startDate),
      fullFee: typeof item.fullFee === 'number' ? String(item.fullFee) : typeof item.price === 'number' ? String(item.price) : '',
      capacity: typeof item.capacity === 'number' ? String(item.capacity) : '',
      requirements: item.requirements ?? '',
      starterItems: item.starterItems ?? '',
      certificateIncluded: item.certificateIncluded === true,
      Agreement: item.Agreement ?? '',
      courseMode: ((item as any).courseMode as CourseMode) ?? 'in_person',
      classTimes: item.preferredTimes ?? (typeof (item as any).classTimes === 'string' ? (item as any).classTimes : ''),
      isWebsiteVisible: (item as any).isWebsiteVisible !== false,
      publicBookingEnabled: (item as any).publicBookingEnabled ?? item.isWebsiteVisible === true,
    })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  async function saveItem(event: React.FormEvent) {
    event.preventDefault()
    if (!storeId || !canManage || actionInFlight.current) return
    actionInFlight.current = true
    setSaving(true)
    setMessage('')
    setError('')
    try {
      const payload = buildSavePayload(draft as any, storeId, currencyRates)
      if (!editingId) {
        const possibleDuplicate = items.find(item => {
          const existingStoreId = typeof (item as Product & { storeId?: unknown }).storeId === 'string'
            ? ((item as Product & { storeId?: string }).storeId as string)
            : storeId
          if (existingStoreId !== storeId) return false
          const existingListingType = item.listingType ?? item.itemType
          return (
            normalizeName(item.name) === normalizeName(payload.name) &&
            existingListingType === payload.listingType &&
            normalizeName(item.category ?? '') === normalizeName(payload.categoryName ?? '') &&
            Number(item.price ?? -1) === Number(payload.price)
          )
        })
        if (possibleDuplicate) {
          const shouldCreateAnyway = window.confirm(
            'Possible duplicate found: this store already has a similar product/course/service. Review before creating another one.\n\nClick OK to "Create anyway", or Cancel to edit the existing item.',
          )
          if (!shouldCreateAnyway) {
            editItem(possibleDuplicate)
            throw new Error('Duplicate prevented. You can edit the existing item instead.')
          }
        }
      }
      const imageUploadPending = galleryImages.some(image => image.startsWith('data:image/'))

      if (editingId) {
        const itemRef = doc(db, 'products', editingId)
        await withTimeout(updateDoc(itemRef, payload), 20_000, 'Save timed out. Please check your internet and try again.')
      } else {
        const itemRef = doc(collection(db, 'products'))
        await withTimeout(setDoc(itemRef, {
          ...payload,
          createdAt: serverTimestamp(),
          sortOrder: items.length + 1,
        }), 20_000, 'Save timed out. Please check your internet and try again.')
      }
      const savedMessage = imageUploadPending
        ? 'Item saved. Image upload is pending — you can retry later.'
        : 'Item saved successfully.'
      setMessage(savedMessage)
      if (imageUploadPending) {
        setError('Image upload failed or is incomplete. Item was still saved; retry upload later.')
      }
      flushSync(() => resetForm())
      onEditorClose?.({ saved: true, message: savedMessage })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save item. Please check the details and try again.')
    } finally {
      actionInFlight.current = false
      setSaving(false)
    }
  }

  async function deleteItem(item: Product) {
    if (!canManage || actionInFlight.current) return
    if (!window.confirm(`Delete ${item.name}?`)) return
    actionInFlight.current = true
    setDeletingId(item.id)
    setError('')
    setMessage('')
    try {
      await deleteDoc(doc(db, 'products', item.id))
      setMessage(`${item.name} deleted.`)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to delete this item. Please retry.')
    } finally {
      actionInFlight.current = false
      setDeletingId(null)
    }
  }

  const visibleItems = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (!term) return items
    return items.filter(item => productMatchesSearch(item, term))
  }, [items, search])

  return (
    <div className="page products-page">
      <UnsavedChangesGuard dirty={dirty} />
      <header className="page__header products-page__header">
        <div>
          <h2 className="page__title">Items</h2>
          <p className="page__subtitle">Manage products, services, courses/programmes, and tour packages.</p>
        </div>
        {canManage ? (
          <button
            type="button"
            className="button button--primary products-page__primary-action"
            onClick={() => {
              if (!confirmDiscard()) return
              returnScroll.current = window.scrollY
              resetForm(true)
              setIsEditorOpen(true)
              window.scrollTo({ top: 0, behavior: 'smooth' })
            }}
          >
            + Add item
          </button>
        ) : null}
      </header>

      <div className="products-page__grid">
        {isEditorOpen ? (
        <section className="card products-page__add-card">
          <h3 className="card__title">{editingId ? 'Edit item' : 'Add item'}</h3>
          <p className="card__subtitle">
            {isCourse
              ? 'Course/programme mode is for always-open enrollments. Use Upcoming events to create specific batches/intakes for this course.'
              : isTourPackage
              ? 'Tour package mode keeps the itinerary, pricing, photos, and inclusions in one item. Use Tour departures to add specific travel dates.'
              : isService
              ? 'Service mode supports booking and quote requests. Stock fields are hidden.'
              : 'Product mode includes inventory fields like SKU, opening stock, reorder point, and expiry date.'}
          </p>
          {!canManage ? <p className="products__message products__message--error">Only the workspace owner can manage items.</p> : null}
          {message ? <p className="products__message products__message--success">{message}</p> : null}
          {error ? <p className="products__message products__message--error">{error}</p> : null}

          <form className="products-page__form" onSubmit={saveItem}>
            <div className="field">
              <label className="field__label" htmlFor="item-type">Item type</label>
              <select id="item-type" value={draft.itemType} onChange={event => updateDraft('itemType', event.target.value)}>
                <option value="product">Product</option>
                <option value="service">Service</option>
                <option value="made_to_order">Booking</option>
                <option value="course">Course</option>
                <option value="tour_package">Tour package</option>
                {draft.itemType === 'digital_item' ? <option value="digital_item">Digital Item (legacy)</option> : null}
              </select>
            </div>

            <div className="field">
              <label className="field__label" htmlFor="item-name">{isCourse ? 'Course / programme name' : isTourPackage ? 'Tour name' : isService ? 'Service name' : 'Product name'}</label>
              <input id="item-name" value={draft.name} onChange={event => updateDraft('name', event.target.value)} required />
            </div>

            <CategorySelect
              idPrefix="item"
              category={draft.category}
              onCategoryChange={category => updateDraft('category', category)}
              subcategory={draft.subcategory}
              onSubcategoryChange={subcategory => updateDraft('subcategory', subcategory)}
              existingCategories={categoryOptions}
            />

            <div className="field">
              <label className="field__label" htmlFor="item-price">{isCourse ? 'Fee' : isTourPackage ? 'Starting price' : isService ? 'Price' : 'Selling price'}</label>
              <div className="products-page__price-row">
                <select
                  aria-label="Currency"
                  value={draft.currency === 'USD' ? 'USD' : 'GHS'}
                  onChange={event => setDraft(current => ({ ...current, currency: event.target.value === 'USD' ? 'USD' : 'GHS' }))}
                >
                  {PRICE_CURRENCIES.map(option => <option key={option.code} value={option.code}>{option.label}</option>)}
                </select>
                <input id="item-price" type="number" min="0" step="0.01" value={draft.price} onChange={event => updateDraft('price', event.target.value)} required />
              </div>
              {draftConvertedPrice ? (
                <p className="products-page__currency-conversion">
                  ≈ {formatMoney(draftConvertedPrice.value, draftConvertedPrice.currency)}
                  {currencyRates ? ` · Weekly rate: 1 USD = GHS ${currencyRates.usdToGhs.toFixed(4)}` : ''}
                </p>
              ) : currencyRateError ? (
                <p className="products-page__currency-conversion products-page__currency-conversion--error">{currencyRateError}</p>
              ) : (
                <p className="products-page__currency-conversion">Loading weekly USD/GHS conversion…</p>
              )}
              {currencyRates ? (
                <p className="products-page__currency-source">
                  Rate refreshed weekly on Monday. <a href={currencyRates.providerUrl} target="_blank" rel="noreferrer">Rates by Exchange Rate API</a>
                </p>
              ) : null}
            </div>

            {isService ? <div className="field"><label className="field__label" htmlFor="service-kind">Service kind</label><select id="service-kind" value={draft.serviceKind} onChange={event => updateDraft('serviceKind', event.target.value)}><option value="consultation">Consultation / appointment</option><option value="quote_request">Request quote</option></select></div> : null}
            {isService && draft.serviceKind !== 'quote_request' ? <div className="field"><label className="field__label" htmlFor="service-appointment-rule">Appointment date/time</label><select id="service-appointment-rule" value={draft.appointmentRequirement || (draft.requiresDateTime ? 'required' : 'inherit')} onChange={event => updateDraft('appointmentRequirement', event.target.value as 'inherit' | 'required' | 'none')}><option value="inherit">Use store default</option><option value="required">Require appointment date/time</option><option value="none">No appointment required</option></select><small>Set the default for Sedifex Book in Bookings → Settings.</small></div> : null}
            {isService ? <div className="field"><label className="field__label" htmlFor="service-duration">Duration minutes</label><input id="service-duration" type="number" min="0" step="1" value={draft.durationMinutes} onChange={event => updateDraft('durationMinutes', event.target.value)} /></div> : null}
            {isService ? <div className="field"><label className="field__label" htmlFor="service-location">Branch / location</label><input id="service-location" value={draft.location} onChange={event => updateDraft('location', event.target.value)} /></div> : null}

            {isTourPackage ? (
              <section className="products-page__tour-section" aria-labelledby="tour-details-heading">
                <div className="products-page__tour-heading">
                  <div>
                    <h4 id="tour-details-heading">Tour details</h4>
                    <p>Describe the package once. Specific travel dates are managed separately as tour departures.</p>
                  </div>
                </div>

                <div className="products-page__tour-grid">
                  <div className="field"><label className="field__label" htmlFor="tour-destination">Destination</label><input id="tour-destination" value={draft.destination} onChange={event => updateDraft('destination', event.target.value)} placeholder="e.g. Japan" required /></div>
                  <div className="field"><label className="field__label" htmlFor="tour-style">Tour style</label><input id="tour-style" value={draft.tourStyle} onChange={event => updateDraft('tourStyle', event.target.value)} placeholder="e.g. Leisure & Culture" /></div>
                  <div className="field"><label className="field__label" htmlFor="tour-days">Duration days</label><input id="tour-days" type="number" min="1" step="1" value={draft.durationDays} onChange={event => updateDraft('durationDays', event.target.value)} required /></div>
                  <div className="field"><label className="field__label" htmlFor="tour-nights">Duration nights</label><input id="tour-nights" type="number" min="0" step="1" value={draft.durationNights} onChange={event => updateDraft('durationNights', event.target.value)} /></div>
                  <div className="field"><label className="field__label" htmlFor="tour-start-city">Starting city</label><input id="tour-start-city" value={draft.startingCity} onChange={event => updateDraft('startingCity', event.target.value)} placeholder="e.g. Tokyo" /></div>
                  <div className="field"><label className="field__label" htmlFor="tour-end-city">Ending city</label><input id="tour-end-city" value={draft.endingCity} onChange={event => updateDraft('endingCity', event.target.value)} placeholder="e.g. Osaka" /></div>
                  <div className="field"><label className="field__label" htmlFor="tour-capacity">Maximum travellers</label><input id="tour-capacity" type="number" min="1" step="1" value={draft.capacity} onChange={event => updateDraft('capacity', event.target.value)} placeholder="e.g. 20" /></div>
                </div>

                <div className="field">
                  <label className="field__label" htmlFor="tour-summary">Short summary</label>
                  <textarea id="tour-summary" rows={3} value={draft.shortSummary} onChange={event => updateDraft('shortSummary', event.target.value)} placeholder="A short website-friendly summary of the tour." />
                </div>

                <div className="products-page__tour-builder">
                  <div className="products-page__tour-builder-header"><h5>Day-by-day itinerary</h5><button type="button" className="button button--ghost button--small" onClick={addItineraryDay}>+ Add day</button></div>
                  <div className="products-page__itinerary-list">
                    {draft.itinerary.map((day, index) => (
                      <div className="products-page__itinerary-row" key={index}>
                        <div className="products-page__itinerary-day">Day {index + 1}</div>
                        <div className="field"><label className="field__label" htmlFor={`tour-day-${index}-title`}>Title</label><input id={`tour-day-${index}-title`} value={day.title} onChange={event => updateItineraryDay(index, 'title', event.target.value)} placeholder="e.g. Tokyo Arrival" /></div>
                        <div className="field products-page__itinerary-description"><label className="field__label" htmlFor={`tour-day-${index}-description`}>Details</label><textarea id={`tour-day-${index}-description`} rows={2} value={day.description} onChange={event => updateItineraryDay(index, 'description', event.target.value)} placeholder="Airport transfer, hotel check-in, activities…" /></div>
                        <button type="button" className="button button--ghost button--small" onClick={() => removeItineraryDay(index)} disabled={draft.itinerary.length === 1}>Remove</button>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="products-page__tour-lists">
                  {(['inclusions', 'exclusions'] as const).map(field => (
                    <div className="products-page__tour-builder" key={field}>
                      <div className="products-page__tour-builder-header"><h5>{field === 'inclusions' ? "What's included" : "What's not included"}</h5><button type="button" className="button button--ghost button--small" onClick={() => addTourListEntry(field)}>+ Add</button></div>
                      {draft[field].map((entry, index) => (
                        <div className="products-page__tour-list-row" key={index}>
                          <input value={entry} onChange={event => updateTourList(field, index, event.target.value)} placeholder={field === 'inclusions' ? 'e.g. 5 nights accommodation' : 'e.g. International flights'} />
                          <button type="button" className="button button--ghost button--small" onClick={() => removeTourListEntry(field, index)} disabled={draft[field].length === 1}>Remove</button>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>

                <div className="products-page__tour-payment">
                  <label className="checkbox"><input type="checkbox" checked={draft.allowDepositPayment} onChange={event => setDraft(current => ({ ...current, allowDepositPayment: event.target.checked }))} /><span>Allow deposit payment</span></label>
                  {draft.allowDepositPayment ? <div className="field"><label className="field__label" htmlFor="tour-deposit">Deposit amount ({draft.currency})</label><input id="tour-deposit" type="number" min="0" step="0.01" value={draft.depositAmount} onChange={event => updateDraft('depositAmount', event.target.value)} /></div> : null}
                </div>
              </section>
            ) : null}

            {isCourse ? (
              <>
                <div className="field"><label className="field__label" htmlFor="course-branch">Branch</label><input id="course-branch" value={draft.branch} onChange={event => updateDraft('branch', event.target.value)} placeholder="e.g. Accra campus or Online" /></div>
                <div className="field"><label className="field__label" htmlFor="course-times">Preferred times</label><input id="course-times" value={draft.preferredTimes} onChange={event => updateDraft('preferredTimes', event.target.value)} placeholder="e.g. Weekdays 6pm, Saturdays 10am" /></div>
                <div className="field"><label className="field__label" htmlFor="course-start-date">Start date</label><input id="course-start-date" type="date" value={draft.startDate} onChange={event => updateDraft('startDate', event.target.value)} /></div>
                <div className="field"><label className="field__label" htmlFor="course-regfee">Registration fee</label><input id="course-regfee" type="number" min="0" step="0.01" value={draft.registrationFee} onChange={event => updateDraft('registrationFee', event.target.value)} /></div>
                <div className="field"><label className="field__label" htmlFor="course-fullfee">Full fee</label><input id="course-fullfee" type="number" min="0" step="0.01" value={draft.fullFee} onChange={event => updateDraft('fullFee', event.target.value)} placeholder="Defaults to Fee when blank" /></div>
                <div className="field"><label className="field__label" htmlFor="course-duration">Duration</label><input id="course-duration" value={draft.duration} onChange={event => updateDraft('duration', event.target.value)} placeholder="e.g. 8 weeks" /></div>
                <div className="field"><label className="field__label" htmlFor="course-capacity">Capacity</label><input id="course-capacity" type="number" min="0" step="1" value={draft.capacity} onChange={event => updateDraft('capacity', event.target.value)} /></div>
                <div className="field"><label className="field__label" htmlFor="course-level">Course level</label><input id="course-level" value={draft.courseLevel} onChange={event => updateDraft('courseLevel', event.target.value)} /></div>
                <div className="field"><label className="field__label" htmlFor="course-mode">Mode</label><select id="course-mode" value={draft.courseMode} onChange={event => updateDraft('courseMode', event.target.value)}><option value="online">Online</option><option value="in_person">In person</option><option value="hybrid">Hybrid</option></select></div>
              </>
            ) : null}

            {(!behavesLikeService || isCourse) ? (
              <details className="products-page__advanced" key={editingId ?? "new"} ref={element => { if (element && !element.dataset.initialized) { element.open = Boolean(editingId); element.dataset.initialized = "true" } }}>
                <summary>
                  <span>Advanced details</span>
                  <small>{isCourse ? 'Requirements, starter items, certificate, and agreement' : 'SKU, stock, cost, reorder, and expiry details'}</small>
                </summary>
                <div className="products-page__advanced-fields">
                  {!behavesLikeService ? (
                    <>
                      <div className="field"><label className="field__label" htmlFor="item-sku">SKU / Barcode</label><input id="item-sku" value={draft.sku} onChange={event => updateDraft('sku', event.target.value)} /></div>
                      <div className="field"><label className="field__label" htmlFor="item-brand">Brand</label><input id="item-brand" value={draft.brand} onChange={event => updateDraft('brand', event.target.value)} placeholder="e.g. Nike, Samsung, Local label" /></div>
                      <div className="field"><label className="field__label" htmlFor="item-cost">Cost price</label><input id="item-cost" type="number" min="0" step="0.01" value={draft.costPrice} onChange={event => updateDraft('costPrice', event.target.value)} /></div>
                      <div className="field"><label className="field__label" htmlFor="item-stock">Opening / current stock</label><input id="item-stock" type="number" min="0" step="1" value={draft.openingStock} onChange={event => updateDraft('openingStock', event.target.value)} /></div>
                      <div className="field"><label className="field__label" htmlFor="item-reorder">Reorder point</label><input id="item-reorder" type="number" min="0" step="1" value={draft.reorderPoint} onChange={event => updateDraft('reorderPoint', event.target.value)} /></div>
                      <div className="field"><label className="field__label" htmlFor="item-expiry">Expiry date</label><input id="item-expiry" type="date" value={draft.expiryDate} onChange={event => updateDraft('expiryDate', event.target.value)} /></div>
                    </>
                  ) : null}
                  {isCourse ? (
                    <>
                      <div className="field"><label className="field__label" htmlFor="course-requirements">Requirements</label><textarea id="course-requirements" rows={3} value={draft.requirements} onChange={event => updateDraft('requirements', event.target.value)} /></div>
                      <div className="field"><label className="field__label" htmlFor="course-starter-items">Starter items</label><textarea id="course-starter-items" rows={3} value={draft.starterItems} onChange={event => updateDraft('starterItems', event.target.value)} /></div>
                      <label className="checkbox"><input type="checkbox" checked={draft.certificateIncluded} onChange={event => updateDraft('certificateIncluded', event.target.checked ? 'true' : '')} /><span>Certificate included</span></label>
                      <div className="field"><label className="field__label" htmlFor="course-agreement">Agreement</label><textarea id="course-agreement" rows={3} value={draft.Agreement} onChange={event => updateDraft('Agreement', event.target.value)} /></div>
                    </>
                  ) : null}
                </div>
              </details>
            ) : null}

            <div className="field">
              <div className="products-page__label-row">
                <label className="field__label" htmlFor="item-description">{behavesLikeService ? 'Description' : 'Product description'}</label>
                <div className="products-page__description-actions">
                  <button
                    type="button"
                    className="button button--ghost products-page__helper-button"
                    onClick={handleGenerateDescription}
                    disabled={isGeneratingDescription}
                  >
                    {isGeneratingDescription ? 'Generating with AI…' : 'Generate with AI'}
                  </button>
                  <button
                    type="button"
                    className="button button--ghost products-page__helper-button"
                    onClick={() => {
                      const improved = improveDescription(draft.description)
                      if (!improved) {
                        setError('Add a description first.')
                        return
                      }
                      setError('')
                      updateDraft('description', improved)
                    }}
                  >
                    Clean formatting
                  </button>
                </div>
              </div>
              <textarea id="item-description" rows={4} value={draft.description} onChange={event => updateDraft('description', event.target.value)} />
              <p className="field__hint">Use Clean formatting to remove broken AI separators, empty dash lines, and messy markdown.</p>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="item-image">Cover image URL</label>
              <input
                id="item-image"
                type="url"
                value={draft.imageUrl}
                onChange={event => updateCoverImageUrl(event.target.value)}
                onBlur={() => {
                  const normalized = normalizeItemImages(draft.imageUrl, draft.imageUrls)
                  if (normalized.length > 0 && draft.imageUrl.trim() !== normalized[0]) applyGalleryImages(normalized)
                }}
                placeholder="https://..."
              />
              <p className="field__hint">The cover image appears first on connected websites and item cards.</p>
            </div>
            <div className="field">
              <div className="products-page__label-row">
                <label className="field__label" htmlFor="item-image-file">Photos</label>
                <span className="products-page__image-count">{galleryImages.length}/{MAX_ITEM_IMAGES}</span>
              </div>
              <input
                id="item-image-file"
                type="file"
                accept="image/*"
                multiple
                disabled={imageUploadState === 'uploading'}
                onChange={async event => {
                  const selectedFiles = Array.from(event.target.files ?? [])
                  if (selectedFiles.length === 0) return
                  if (!storeId) {
                    setImageUploadState('failed')
                    setImageStatusMessage('Select a store before uploading photos.')
                    event.target.value = ''
                    return
                  }

                  const invalidFile = selectedFiles.find(file => !file.type.startsWith('image/'))
                  if (invalidFile) {
                    setImageUploadState('failed')
                    setImageStatusMessage('Please choose image files only.')
                    event.target.value = ''
                    return
                  }

                  const remainingSlots = Math.max(0, MAX_ITEM_IMAGES - galleryImages.length)
                  if (remainingSlots === 0) {
                    setImageUploadState('failed')
                    setImageStatusMessage(`You can add up to ${MAX_ITEM_IMAGES} photos per item.`)
                    event.target.value = ''
                    return
                  }

                  const filesToUpload = selectedFiles.slice(0, remainingSlots)
                  const skippedCount = selectedFiles.length - filesToUpload.length
                  const uploadedUrls: string[] = []
                  const failedUploads: string[] = []

                  setImageUploadState('uploading')
                  setImageStatusMessage(`Uploading 1 of ${filesToUpload.length}…`)

                  for (let index = 0; index < filesToUpload.length; index += 1) {
                    const file = filesToUpload[index]
                    setImageStatusMessage(`Uploading ${index + 1} of ${filesToUpload.length}…`)
                    try {
                      const { url: uploadedImageUrl } = await uploadToSharedMediaLibrary(file, storeId)
                      uploadedUrls.push(uploadedImageUrl)
                    } catch (uploadError) {
                      console.error('[products] Image upload failed', uploadError)
                      failedUploads.push(file.name)
                    }
                  }

                  if (uploadedUrls.length > 0) {
                    appendGalleryImages(uploadedUrls)
                  }

                  if (failedUploads.length > 0) {
                    setImageUploadState('failed')
                    setImageStatusMessage(
                      `${uploadedUrls.length} photo${uploadedUrls.length === 1 ? '' : 's'} uploaded. ${failedUploads.length} failed: ${failedUploads.join(', ')}.`,
                    )
                  } else {
                    setImageUploadState('success')
                    setImageStatusMessage(
                      `${uploadedUrls.length} photo${uploadedUrls.length === 1 ? '' : 's'} uploaded successfully.${skippedCount > 0 ? ` ${skippedCount} skipped because the ${MAX_ITEM_IMAGES}-photo limit was reached.` : ''}`,
                    )
                  }

                  event.target.value = ''
                }}
              />
              <MediaAssetPicker storeId={storeId} disabled={imageUploadState === 'uploading' || galleryImages.length >= MAX_ITEM_IMAGES} onSelect={url => appendGalleryImages([url])} />
              <p className="field__hint">Choose multiple photos at once. You can add up to {MAX_ITEM_IMAGES}, reorder them, or choose another cover.</p>
              {imageStatusMessage ? <p className={`products-page__upload-state products-page__upload-state--${imageUploadState}`}>{imageStatusMessage}</p> : null}
              {galleryImages.some(image => image.startsWith('data:image/')) ? <p className="products-page__upload-warning">One or more photos are still local and have not been uploaded to cloud storage.</p> : null}
            </div>
            {galleryImages.length > 0 ? (
              <div className="products-page__gallery-editor" aria-label="Item photos">
                {galleryImages.map((imageUrl, index) => (
                  <article className="products-page__gallery-item" key={imageUrl}>
                    <div className="products-page__gallery-media">
                      <SafeFirebaseImage
                        className="products-page__gallery-image"
                        src={imageUrl}
                        alt={index === 0 ? (draft.imageAlt || draft.name || 'Cover image') : `${draft.name || 'Item'} photo ${index + 1}`}
                      />
                      {index === 0 ? <span className="products-page__gallery-cover-badge">Cover</span> : null}
                    </div>
                    <div className="products-page__gallery-actions">
                      {index > 0 ? (
                        <button type="button" className="button button--ghost button--small" onClick={() => setGalleryCover(imageUrl)}>
                          Set as cover
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="button button--ghost button--small"
                        onClick={() => moveGalleryImage(imageUrl, -1)}
                        disabled={index === 0}
                        aria-label={`Move photo ${index + 1} left`}
                      >
                        ←
                      </button>
                      <button
                        type="button"
                        className="button button--ghost button--small"
                        onClick={() => moveGalleryImage(imageUrl, 1)}
                        disabled={index === galleryImages.length - 1}
                        aria-label={`Move photo ${index + 1} right`}
                      >
                        →
                      </button>
                      <button
                        type="button"
                        className="button button--ghost button--small"
                        onClick={() => removeGalleryImage(imageUrl)}
                      >
                        Remove
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : null}
            <div className="products-page__visibility-grid">
              {draft.itemType === 'service' && <label className="checkbox"><input type="checkbox" checked={draft.publicBookingEnabled} onChange={event => setDraft(current => ({ ...current, publicBookingEnabled: event.target.checked }))} /><span>Publish on Sedifex Book (calendar not required for direct services)</span></label>}
              <label className="checkbox"><input type="checkbox" checked={draft.isWebsiteVisible} onChange={event => setDraft(current => ({ ...current, isWebsiteVisible: event.target.checked }))} /><span>Show on your website</span></label>
            </div>
            <div className="products-page__list-actions">
              <button type="submit" className="button button--primary" disabled={saving || imageUploadState === 'uploading' || !canManage}>
                {imageUploadState === 'uploading' ? 'Uploading photos…' : saving ? 'Saving…' : editingId ? 'Save changes' : 'Add item'}
              </button>
              <button
                type="button"
                className="button button--ghost"
                disabled={saving || imageUploadState === 'uploading'}
                onClick={() => {
                  if (!confirmDiscard()) return
                  flushSync(() => resetForm())
                  onEditorClose?.({ saved: false })
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
        ) : null}

        <section className="card products-page__list-card products-page__list-card--main">
          <div className="products-page__list-header">
            <div className="field field--inline">
              <label className="field__label" htmlFor="items-search">Search</label>
              <input id="items-search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search products or services" />
            </div>
            {search ? <button type="button" className="button button--ghost button--small" onClick={clearSearchPreference}>Clear search</button> : null}
          </div>

          <div className="products-page__list" aria-live="polite">
            {visibleItems.map(item => {
              const itemIsCourse = item.itemType === 'course' || item.listingType === 'course'
              const itemIsTour = item.itemType === 'tour_package' || item.serviceKind === 'tour_package'
              const itemIsService = item.itemType === 'service' || item.itemType === 'made_to_order'
              const itemIsServiceLike = itemIsService || itemIsCourse || itemIsTour
              return (
                <article key={item.id} className="products-page__list-card">
                  <header className="products-page__list-card__header">
                    <div className="products-page__thumb-wrap">
                      {item.imageUrl ? <SafeFirebaseImage className="products-page__thumb" src={item.imageUrl} alt={item.imageAlt ?? item.name} /> : <div className="products-page__thumb products-page__thumb--placeholder">No image</div>}
                    </div>
                    <div className="products-page__list-title">
                      <h4>{item.name}</h4>
                      <span className="products-page__badge products-page__badge--muted">{formatItemType(item.itemType)}</span>
                      <span className="products-page__list-value">{normalizeCategory(item.category, item.itemType)}</span>
                    </div>
                    <div className="products-page__list-meta">
                      <span className="products-page__meta-label">Price</span>
                      <span>{formatMoney(item.price, item.currency || 'GHS')}</span>
                      {convertPrice(item.price, item.currency, currencyRates) ? (
                        <small className="products-page__currency-equivalent">
                          ≈ {formatMoney(convertPrice(item.price, item.currency, currencyRates)!.value, convertPrice(item.price, item.currency, currencyRates)!.currency)}
                        </small>
                      ) : null}
                    </div>
                  </header>

                  <div className="products-page__list-grid">
                    {itemIsServiceLike ? (
                      <>
                        <div className="products-page__list-field"><label className="field__label">{itemIsCourse ? 'Course category' : itemIsTour ? 'Tour category' : 'Service category'}</label><p className="products-page__list-value">{normalizeCategory(item.category, itemIsCourse ? 'course' : itemIsTour ? 'tour_package' : item.itemType)}</p></div>
                        <div className="products-page__list-field"><label className="field__label">{itemIsCourse ? 'Course item' : itemIsTour ? 'Tour package' : 'Booking / service item'}</label><p className="products-page__list-value">{itemIsTour ? 'Uses tour departures · No stock tracking' : 'No stock tracking'}</p></div>
                        {itemIsTour ? <div className="products-page__list-field"><label className="field__label">Destination</label><p className="products-page__list-value">{item.destination || '—'}</p></div> : null}
                        {itemIsTour ? <div className="products-page__list-field"><label className="field__label">Duration</label><p className="products-page__list-value">{item.durationDays ? `${item.durationDays} day${item.durationDays === 1 ? '' : 's'}${typeof item.durationNights === 'number' ? ` / ${item.durationNights} night${item.durationNights === 1 ? '' : 's'}` : ''}` : '—'}</p></div> : null}
                        {itemIsTour ? <div className="products-page__list-field"><label className="field__label">Route</label><p className="products-page__list-value">{[item.startingCity, item.endingCity].filter(Boolean).join(' → ') || '—'}</p></div> : null}
                        {itemIsTour ? <div className="products-page__list-field"><label className="field__label">Maximum travellers</label><p className="products-page__list-value">{item.capacity ?? '—'}</p></div> : null}
                        {itemIsCourse ? <div className="products-page__list-field"><label className="field__label">Duration</label><p className="products-page__list-value">{item.duration || '—'}</p></div> : null}
                        {itemIsCourse ? <div className="products-page__list-field"><label className="field__label">Branch</label><p className="products-page__list-value">{item.branch || '—'}</p></div> : null}
                        {itemIsCourse ? <div className="products-page__list-field"><label className="field__label">Preferred times</label><p className="products-page__list-value">{item.preferredTimes || '—'}</p></div> : null}
                        {itemIsCourse ? <div className="products-page__list-field"><label className="field__label">Start date</label><p className="products-page__list-value">{item.startDate ? item.startDate.toLocaleDateString() : '—'}</p></div> : null}
                        {itemIsCourse ? <div className="products-page__list-field"><label className="field__label">Registration fee</label><p className="products-page__list-value">{formatMoney(item.registrationFee, item.currency || 'GHS')}</p></div> : null}
                        {itemIsCourse ? <div className="products-page__list-field"><label className="field__label">Full fee</label><p className="products-page__list-value">{formatMoney(item.fullFee ?? item.price, item.currency || 'GHS')}</p></div> : null}
                        {itemIsCourse ? <div className="products-page__list-field"><label className="field__label">Capacity</label><p className="products-page__list-value">{item.capacity ?? '—'}</p></div> : null}
                        {itemIsCourse ? <div className="products-page__list-field"><label className="field__label">Certificate</label><p className="products-page__list-value">{item.certificateIncluded ? 'Included' : '—'}</p></div> : null}
                        {itemIsCourse ? <div className="products-page__list-field"><label className="field__label">Requirements</label><p className="products-page__list-value">{item.requirements || '—'}</p></div> : null}
                        {itemIsCourse ? <div className="products-page__list-field"><label className="field__label">Starter items</label><p className="products-page__list-value">{item.starterItems || '—'}</p></div> : null}
                        {itemIsCourse ? <div className="products-page__list-field"><label className="field__label">Agreement</label><p className="products-page__list-value">{item.Agreement || '—'}</p></div> : null}
                      </>
                    ) : (
                      <>
                        <div className="products-page__list-field"><label className="field__label">Product category</label><p className="products-page__list-value">{normalizeCategory(item.category, item.itemType)}</p></div>
                        <div className="products-page__list-field"><label className="field__label">Brand</label><p className="products-page__list-value">{item.brand || item.manufacturerName || '—'}</p></div>
                        <div className="products-page__list-field"><label className="field__label">SKU / Barcode</label><p className="products-page__list-value">{item.sku || item.barcode || '—'}</p></div>
                        <div className="products-page__list-field"><label className="field__label">On hand</label><p className="products-page__list-value">{item.stockCount ?? 0}</p></div>
                        <div className="products-page__list-field"><label className="field__label">Reorder point</label><p className="products-page__list-value">{item.reorderPoint ?? '—'}</p></div>
                        <div className="products-page__list-field"><label className="field__label">Expiry</label><p className="products-page__list-value">{item.expiryDate ? item.expiryDate.toLocaleDateString() : '—'}</p></div>
                      </>
                    )}
                    <div className="products-page__list-field"><label className="field__label">Subcategory</label><p className="products-page__list-value">{item.subcategory || '—'}</p></div>
                    <div className="products-page__list-field"><label className="field__label">Description</label><p className="products-page__list-value">{item.description || '—'}</p></div>
                  </div>

                  <div className="products-page__list-actions">
                    {itemIsTour ? <Link className="button button--primary" to={`/upcoming-events?serviceId=${encodeURIComponent(item.id)}&eventKind=trip`}>Manage departures</Link> : null}
                    {canManage ? <button type="button" className="button button--ghost" onClick={() => editItem(item)}>Edit</button> : null}
                    {canManage ? <button type="button" className="button button--danger" disabled={saving || Boolean(deletingId)} onClick={() => void deleteItem(item)}>{deletingId === item.id ? 'Deleting…' : 'Delete'}</button> : null}
                  </div>
                </article>
              )
            })}
            {visibleItems.length === 0 ? (
              <div className="empty-state products-page__empty">
                <h3 className="empty-state__title">{items.length === 0 ? 'No items yet' : 'No items match your search'}</h3>
                <p>{items.length === 0 ? 'Add your first product, service, course, or tour package to get started.' : 'Try a different search term.'}</p>
                {items.length === 0 && canManage ? (
                  <button type="button" className="button button--primary" onClick={() => { resetForm(); setIsEditorOpen(true) }}>+ Add first item</button>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
      </div>
    </div>
  )
}
