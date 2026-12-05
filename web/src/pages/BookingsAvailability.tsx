import SafeFirebaseImage from '../components/SafeFirebaseImage'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Timestamp, addDoc, collection, deleteDoc, doc, getDoc, getDocs, limit, query, setDoc, updateDoc, where } from 'firebase/firestore'
import { db } from '../firebase'
import { useActiveStore } from '../hooks/useActiveStore'
import { ProductImageUploadError, uploadProductImage } from '../api/productImageUpload'
import './BookingsAvailability.css'

type ServiceRecord = {
  id: string
  name: string
  itemType?: 'product' | 'service' | 'course' | 'programme'
  sourceItemType?: string | null
  price?: number | null
  currency?: string | null
  capacity?: number | null
  allowDepositPayment?: boolean
  depositAmount?: number | null
  destination?: string | null
  startingCity?: string | null
  endingCity?: string | null
  shortSummary?: string | null
  imageUrl?: string | null
  imageAlt?: string | null
  source?: string
}

type EventKind = 'intake' | 'class' | 'workshop' | 'event' | 'trip'
type RegistrationMode = 'free' | 'paid' | 'deposit' | 'enquiry'
type ScheduleStatus = 'scheduled' | 'time_tba' | 'date_tba'

type SlotRecord = {
  id: string
  serviceId: string
  serviceName: string
  linkedCourseId?: string
  eventKind: EventKind
  registrationMode: RegistrationMode
  price?: number
  currency?: string
  depositAmount?: number
  location?: string
  description?: string
  scheduleStatus: ScheduleStatus
  startAt: Date | null
  endAt: Date | null
  eventDate: string | null
  displayDateText: string | null
  displayTimeText: string | null
  timezone: string
  capacity: number
  seatsBooked: number
  status: 'open' | 'closed'
  imageUrl?: string
  imageAlt?: string
}

function toLocalInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function toDateInputValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function defaultStartValue() {
  return toLocalInputValue(new Date(Date.now() + 60 * 60 * 1000))
}

function defaultEndValue() {
  return toLocalInputValue(new Date(Date.now() + 2 * 60 * 60 * 1000))
}

function defaultEventDateValue() {
  return toDateInputValue(new Date(Date.now() + 60 * 60 * 1000))
}

function isScheduleStatus(value: unknown): value is ScheduleStatus {
  return value === 'scheduled' || value === 'time_tba' || value === 'date_tba'
}

function inferScheduleStatus(data: Record<string, unknown>, start: Date | null, end: Date | null): ScheduleStatus {
  if (isScheduleStatus(data.scheduleStatus)) return data.scheduleStatus
  if (start && end) return 'scheduled'
  if (typeof data.eventDate === 'string' && data.eventDate.trim()) return 'time_tba'
  return 'date_tba'
}

function formatDateLabel(value: string | null) {
  if (!value) return 'Date to be announced'
  const parsed = new Date(`${value}T00:00:00`)
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function formatSlotDate(slot: SlotRecord) {
  return slot.displayDateText || (slot.startAt ? slot.startAt.toLocaleDateString() : formatDateLabel(slot.eventDate))
}

function formatSlotTime(slot: SlotRecord) {
  return slot.displayTimeText || (slot.startAt && slot.endAt ? `${slot.startAt.toLocaleTimeString()} - ${slot.endAt.toLocaleTimeString()}` : 'Time to be announced')
}

function slugify(value: string) {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'event'
}

export default function BookingsAvailability() {
  const { storeId } = useActiveStore()
  const [searchParams] = useSearchParams()
  const [directoryMode, setDirectoryMode] = useState<'auto' | 'enabled' | 'disabled'>('auto')
  const [directoryReady, setDirectoryReady] = useState(false)
  const [directorySaving, setDirectorySaving] = useState(false)
  useEffect(() => {
    let active = true
    setDirectoryReady(false)
    setDirectoryMode('auto')
    if (storeId) void getDoc(doc(db, 'storeSettings', storeId)).then(snapshot => {
      if (!active) return
      const enabled = snapshot.data()?.publicBooking?.enabled
      setDirectoryMode(enabled === true ? 'enabled' : enabled === false ? 'disabled' : 'auto')
      setDirectoryReady(true)
    }).catch(() => { if (active) setDirectoryReady(false) })
    return () => { active = false }
  }, [storeId])
  async function saveDirectoryMode(enabled: boolean) {
    if (!storeId || directorySaving || !directoryReady) return
    setDirectorySaving(true)
    try {
      await setDoc(doc(db, 'storeSettings', storeId), { publicBooking: { enabled } }, { merge: true })
      setDirectoryMode(enabled ? 'enabled' : 'disabled')
      setInfoMessage(enabled ? 'Your business is listed on Sedifex Book.' : 'Your Sedifex Book page is hidden. Existing bookings and payment links are unchanged.')
    } catch { setErrorMessage('Unable to change public booking settings.') }
    finally { setDirectorySaving(false) }
  }
  const requestedServiceId = searchParams.get('serviceId')?.trim() || ''
  const requestedEventKind = searchParams.get('eventKind')?.trim().toLowerCase() || ''
  const [services, setServices] = useState<ServiceRecord[]>([])
  const [slots, setSlots] = useState<SlotRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [infoMessage, setInfoMessage] = useState<string | null>(null)
  const [photoStatus, setPhotoStatus] = useState<'idle' | 'selected' | 'uploading' | 'uploaded' | 'failed'>('idle')
  const [editingSlotId, setEditingSlotId] = useState('')
  const [serviceMode, setServiceMode] = useState<'catalog' | 'manual'>('catalog')
  const [serviceId, setServiceId] = useState('')
  const [manualServiceName, setManualServiceName] = useState('')
  const [scheduleStatus, setScheduleStatus] = useState<ScheduleStatus>('scheduled')
  const [startAt, setStartAt] = useState(defaultStartValue)
  const [endAt, setEndAt] = useState(defaultEndValue)
  const [eventDate, setEventDate] = useState(defaultEventDateValue)
  const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Accra')
  const [capacity, setCapacity] = useState('20')
  const [eventKind, setEventKind] = useState<EventKind>('intake')
  const [registrationMode, setRegistrationMode] = useState<RegistrationMode>('paid')
  const [linkedCourseId, setLinkedCourseId] = useState('')
  const [price, setPrice] = useState('')
  const [currency, setCurrency] = useState('GHS')
  const [depositAmount, setDepositAmount] = useState('')
  const [location, setLocation] = useState('')
  const [description, setDescription] = useState('')
  const [imageUrl, setImageUrl] = useState('')
  const [imageAlt, setImageAlt] = useState('')
  const [autoLoadedImageItemId, setAutoLoadedImageItemId] = useState('')
  const [photoFile, setPhotoFile] = useState<File | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const queryPrefillAppliedRef = useRef('')

  const serviceMap = useMemo(() => new Map(services.map(service => [service.id, service])), [services])
  const selectedService = serviceMap.get(serviceId)
  const previewUrl = useMemo(() => (photoFile ? URL.createObjectURL(photoFile) : ''), [photoFile])

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    }
  }, [previewUrl])

  useEffect(() => {
    if (!requestedServiceId || editingSlotId || services.length === 0) return
    if (queryPrefillAppliedRef.current === requestedServiceId) return
    const requestedService = serviceMap.get(requestedServiceId)
    if (!requestedService) return

    setServiceMode('catalog')
    setServiceId(requestedService.id)
    if (requestedEventKind === 'trip' || requestedService.sourceItemType === 'tour_package') {
      setEventKind('trip')
      if (typeof requestedService.capacity === 'number' && requestedService.capacity > 0) setCapacity(String(requestedService.capacity))
      if (typeof requestedService.price === 'number') setPrice(String(requestedService.price))
      setCurrency(requestedService.currency === 'USD' ? 'USD' : 'GHS')
      if (requestedService.allowDepositPayment && typeof requestedService.depositAmount === 'number') {
        setRegistrationMode('deposit')
        setDepositAmount(String(requestedService.depositAmount))
      }
      const route = [requestedService.startingCity, requestedService.endingCity].filter(Boolean).join(' → ')
      setLocation(route || requestedService.destination || '')
      setDescription(requestedService.shortSummary || '')
      setInfoMessage('Tour selected. Add the departure date, confirm the capacity and price, then save.')
    }
    queryPrefillAppliedRef.current = requestedServiceId
  }, [editingSlotId, requestedEventKind, requestedServiceId, serviceMap, services.length])

  useEffect(() => {
    if (editingSlotId) return
    if (serviceMode !== 'catalog' || !selectedService || photoFile) return
    const selectedImageUrl = selectedService.imageUrl?.trim() || ''
    if (!selectedImageUrl) return
    const canAutoReplace = !imageUrl.trim() || Boolean(autoLoadedImageItemId)
    if (!canAutoReplace) return
    setImageUrl(selectedImageUrl)
    setImageAlt(selectedService.imageAlt?.trim() || `${selectedService.name} photo`)
    setAutoLoadedImageItemId(selectedService.id)
  }, [autoLoadedImageItemId, editingSlotId, imageUrl, photoFile, selectedService, serviceMode])

  const resetForm = useCallback(() => {
    setEditingSlotId('')
    setServiceMode('catalog')
    setServiceId('')
    setManualServiceName('')
    setScheduleStatus('scheduled')
    setStartAt(defaultStartValue())
    setEndAt(defaultEndValue())
    setEventDate(defaultEventDateValue())
    setCapacity('20')
    setEventKind('intake')
    setRegistrationMode('paid')
    setLinkedCourseId('')
    setPrice('')
    setCurrency('GHS')
    setDepositAmount('')
    setLocation('')
    setDescription('')
    setImageUrl('')
    setImageAlt('')
    setAutoLoadedImageItemId('')
    setPhotoFile(null)
    setPhotoStatus('idle')
    if (fileInputRef.current) fileInputRef.current.value = ''
  }, [])

  const loadServices = useCallback(async (activeStoreId: string) => {
    const map = new Map<string, ServiceRecord>()
    const addService = (docId: string, data: Record<string, unknown>, source: string, fallbackType: ServiceRecord['itemType']) => {
      const nameCandidate = [data.name, data.title, data.productName, data.serviceName].find(value => typeof value === 'string' && value.trim()) as string | undefined
      if (!nameCandidate) return
      map.set(docId, {
        id: docId,
        name: nameCandidate.trim(),
        itemType: data.itemType === 'course' ? 'course' : data.itemType === 'programme' ? 'programme' : data.itemType === 'service' || data.itemType === 'tour_package' ? 'service' : fallbackType,
        sourceItemType: typeof data.itemType === 'string' ? data.itemType : null,
        price: typeof data.price === 'number' && Number.isFinite(data.price) ? data.price : null,
        currency: typeof data.currency === 'string' && data.currency.trim() ? data.currency.trim().toUpperCase() : null,
        capacity: typeof data.capacity === 'number' && Number.isFinite(data.capacity) ? data.capacity : null,
        allowDepositPayment: data.allowDepositPayment === true,
        depositAmount: typeof data.depositAmount === 'number' && Number.isFinite(data.depositAmount) ? data.depositAmount : null,
        destination: typeof data.destination === 'string' ? data.destination : null,
        startingCity: typeof data.startingCity === 'string' ? data.startingCity : null,
        endingCity: typeof data.endingCity === 'string' ? data.endingCity : null,
        shortSummary: typeof data.shortSummary === 'string' ? data.shortSummary : null,
        imageUrl: typeof data.imageUrl === 'string' ? data.imageUrl : null,
        imageAlt: typeof data.imageAlt === 'string' ? data.imageAlt : null,
        source,
      })
    }

    const topLevelProducts = await getDocs(query(collection(db, 'products'), where('storeId', '==', activeStoreId), limit(500)))
    topLevelProducts.forEach(productDoc => addService(productDoc.id, productDoc.data() as Record<string, unknown>, 'products', 'product'))

    const legacyCollections = ['services', 'integrationServices', 'products', 'programmes', 'programs', 'integrationProgrammes', 'integrationPrograms']
    for (const collectionName of legacyCollections) {
      const snapshot = await getDocs(collection(db, 'stores', activeStoreId, collectionName))
      snapshot.forEach(serviceDoc => {
        const inferredType: ServiceRecord['itemType'] = collectionName.includes('program') ? 'programme' : collectionName.includes('service') ? 'service' : 'product'
        addService(serviceDoc.id, serviceDoc.data() as Record<string, unknown>, `stores/${activeStoreId}/${collectionName}`, inferredType)
      })
    }

    const nextServices = Array.from(map.values()).sort((left, right) => left.name.localeCompare(right.name))
    setServices(nextServices)
    setServiceId(previous => (previous && map.has(previous) ? previous : ''))
    return map
  }, [])

  const loadSlots = useCallback(async (activeStoreId: string, serviceLookup: Map<string, ServiceRecord>) => {
    const snapshot = await getDocs(collection(db, 'stores', activeStoreId, 'integrationAvailabilitySlots'))
    const nextSlots: SlotRecord[] = snapshot.docs.map(slotDoc => {
      const data = slotDoc.data() as Record<string, unknown>
      const start = data.startAt && typeof (data.startAt as Timestamp).toDate === 'function' ? (data.startAt as Timestamp).toDate() : null
      const end = data.endAt && typeof (data.endAt as Timestamp).toDate === 'function' ? (data.endAt as Timestamp).toDate() : null
      const normalizedScheduleStatus = inferScheduleStatus(data, start, end)
      const normalizedServiceId = typeof data.serviceId === 'string' && data.serviceId.trim() ? data.serviceId.trim() : 'unknown'
      const attributes = data.attributes && typeof data.attributes === 'object' ? data.attributes as Record<string, unknown> : {}
      return {
        id: slotDoc.id,
        serviceId: normalizedServiceId,
        serviceName: (typeof data.serviceName === 'string' && data.serviceName.trim()) || serviceLookup.get(normalizedServiceId)?.name || normalizedServiceId,
        scheduleStatus: normalizedScheduleStatus,
        startAt: start,
        endAt: end,
        eventDate: typeof data.eventDate === 'string' && data.eventDate.trim() ? data.eventDate.trim() : start ? toDateInputValue(start) : null,
        displayDateText: typeof data.displayDateText === 'string' && data.displayDateText.trim() ? data.displayDateText.trim() : null,
        displayTimeText: typeof data.displayTimeText === 'string' && data.displayTimeText.trim() ? data.displayTimeText.trim() : null,
        timezone: typeof data.timezone === 'string' && data.timezone.trim() ? data.timezone.trim() : 'Africa/Accra',
        capacity: typeof data.capacity === 'number' && Number.isFinite(data.capacity) ? Math.max(1, Math.floor(data.capacity)) : 1,
        seatsBooked: typeof data.seatsBooked === 'number' && Number.isFinite(data.seatsBooked) ? Math.max(0, Math.floor(data.seatsBooked)) : 0,
        status: data.status === 'closed' ? 'closed' : 'open',
        linkedCourseId: typeof data.linkedCourseId === 'string' ? data.linkedCourseId : undefined,
        eventKind: (typeof data.eventKind === 'string' ? data.eventKind : 'event') as EventKind,
        registrationMode: (typeof data.registrationMode === 'string' ? data.registrationMode : 'paid') as RegistrationMode,
        price: typeof data.price === 'number' ? data.price : undefined,
        currency: typeof data.currency === 'string' ? data.currency : undefined,
        depositAmount: typeof data.depositAmount === 'number' ? data.depositAmount : undefined,
        location: typeof data.location === 'string' ? data.location : undefined,
        description: typeof data.description === 'string' ? data.description : undefined,
        imageUrl: typeof data.imageUrl === 'string' ? data.imageUrl : typeof attributes.imageUrl === 'string' ? attributes.imageUrl : undefined,
        imageAlt: typeof data.imageAlt === 'string' ? data.imageAlt : typeof attributes.imageAlt === 'string' ? attributes.imageAlt : undefined,
      } as SlotRecord
    }).sort((left, right) => {
      const leftDate = left.startAt?.getTime() ?? (left.eventDate ? new Date(`${left.eventDate}T00:00:00`).getTime() : Number.MAX_SAFE_INTEGER)
      const rightDate = right.startAt?.getTime() ?? (right.eventDate ? new Date(`${right.eventDate}T00:00:00`).getTime() : Number.MAX_SAFE_INTEGER)
      return leftDate - rightDate || left.serviceName.localeCompare(right.serviceName)
    })
    setSlots(nextSlots)
  }, [])

  const reload = useCallback(async () => {
    if (!storeId) {
      setErrorMessage('Select a workspace before managing events.')
      setLoading(false)
      return
    }
    setLoading(true)
    setErrorMessage(null)
    try {
      const lookup = await loadServices(storeId)
      await loadSlots(storeId, lookup)
    } catch (error) {
      console.error('[availability] Failed to load', error)
      setErrorMessage('Unable to load upcoming events right now. Please try again.')
    } finally {
      setLoading(false)
    }
  }, [loadServices, loadSlots, storeId])

  useEffect(() => { void reload() }, [reload])

  const uploadPhoto = useCallback(async (resolvedServiceName: string) => {
    const pastedImageUrl = imageUrl.trim()
    if (!photoFile) return pastedImageUrl
    if (!photoFile.type.startsWith('image/')) throw new Error('The selected file must be an image.')
    if (!storeId) throw new Error('No active store selected.')

    setPhotoStatus('uploading')
    setInfoMessage('Uploading photo…')
    try {
      const uploadedUrl = await uploadProductImage(photoFile, {
        storagePath: `stores/${storeId}/availability/${slugify(resolvedServiceName)}`,
      })
      setPhotoStatus('uploaded')
      setInfoMessage('Photo uploaded successfully.')
      return uploadedUrl
    } catch (error) {
      console.error('[availability] Photo upload failed; saving event without uploaded photo', error)
      setPhotoStatus('failed')
      setInfoMessage(error instanceof ProductImageUploadError || error instanceof Error ? `${error.message} Event will still be saved without the uploaded photo.` : 'Photo upload failed. Event will still be saved without the uploaded photo.')
      return pastedImageUrl
    }
  }, [imageUrl, photoFile, storeId])

  const startEditingSlot = useCallback((slot: SlotRecord) => {
    const isManual = slot.serviceId.startsWith('manual:') || !serviceMap.has(slot.serviceId)
    setEditingSlotId(slot.id)
    setServiceMode(isManual ? 'manual' : 'catalog')
    setServiceId(isManual ? '' : slot.serviceId)
    setManualServiceName(isManual ? slot.serviceName : '')
    setScheduleStatus(slot.scheduleStatus)
    setStartAt(slot.startAt ? toLocalInputValue(slot.startAt) : defaultStartValue())
    setEndAt(slot.endAt ? toLocalInputValue(slot.endAt) : defaultEndValue())
    setEventDate(slot.eventDate || (slot.startAt ? toDateInputValue(slot.startAt) : defaultEventDateValue()))
    setTimezone(slot.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Accra')
    setCapacity(String(slot.capacity || 1))
    setEventKind(slot.eventKind || 'event')
    setRegistrationMode(slot.registrationMode || 'paid')
    setLinkedCourseId(slot.linkedCourseId || '')
    setPrice(typeof slot.price === 'number' ? String(slot.price) : '')
    setCurrency(slot.currency?.trim().toUpperCase() === 'USD' ? 'USD' : 'GHS')
    setDepositAmount(typeof slot.depositAmount === 'number' ? String(slot.depositAmount) : '')
    setLocation(slot.location || '')
    setDescription(slot.description || '')
    setImageUrl(slot.imageUrl || '')
    setImageAlt(slot.imageAlt || '')
    setAutoLoadedImageItemId('')
    setPhotoFile(null)
    setPhotoStatus('idle')
    setInfoMessage('Editing event. Save changes when you are done.')
    setErrorMessage(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [serviceMap])

  const handleSaveSlot = useCallback(async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!storeId || saving) return
    const startDate = scheduleStatus === 'scheduled' ? new Date(startAt) : null
    const endDate = scheduleStatus === 'scheduled' ? new Date(endAt) : null
    const normalizedEventDate = scheduleStatus === 'scheduled' && startDate ? toDateInputValue(startDate) : scheduleStatus === 'time_tba' ? eventDate.trim() : null
    const nextCapacity = Math.max(1, Math.floor(Number(capacity) || 1))
    if (scheduleStatus === 'scheduled' && (!startDate || Number.isNaN(startDate.getTime()))) return setErrorMessage('Enter a valid start date/time.')
    if (scheduleStatus === 'scheduled' && (!endDate || !startDate || Number.isNaN(endDate.getTime()) || endDate <= startDate)) return setErrorMessage('End date/time must be after start date/time.')
    if (scheduleStatus === 'time_tba' && !/^\d{4}-\d{2}-\d{2}$/.test(normalizedEventDate || '')) return setErrorMessage('Enter a valid event date.')
    const manualName = manualServiceName.trim()
    const resolvedServiceName = serviceMode === 'manual' ? manualName : selectedService?.name?.trim() ?? ''
    const resolvedServiceId = serviceMode === 'manual' ? `manual:${slugify(manualName)}` : serviceId

    if (!resolvedServiceName) return setErrorMessage(serviceMode === 'manual' ? 'Enter an event, service, class, or product name.' : 'Choose a service, product, or programme first.')
    if (serviceMode === 'catalog' && !serviceId) return setErrorMessage('Choose a service, product, or programme first.')

    setSaving(true)
    setErrorMessage(null)
    setInfoMessage(null)
    try {
      const uploadedImageUrl = await uploadPhoto(resolvedServiceName)
      const resolvedImageUrl = uploadedImageUrl || imageUrl.trim()
      const fallbackImageAlt = selectedService?.imageAlt?.trim() || `${resolvedServiceName} photo`
      const resolvedImageAlt = imageAlt.trim() || (resolvedImageUrl ? fallbackImageAlt : '')
      const payload = {
        storeId,
        serviceId: resolvedServiceId,
        serviceName: resolvedServiceName,
        sourceItemId: selectedService?.id || null,
        sourceItemType: selectedService?.itemType || null,
        sourceItemCollection: selectedService?.source || null,
        source: selectedService?.source || null,
        scheduleStatus,
        startAt: startDate ? Timestamp.fromDate(startDate) : null,
        endAt: endDate ? Timestamp.fromDate(endDate) : null,
        eventDate: normalizedEventDate,
        displayDateText: scheduleStatus === 'date_tba' ? 'Date to be announced' : scheduleStatus === 'time_tba' ? formatDateLabel(normalizedEventDate) : null,
        displayTimeText: scheduleStatus === 'scheduled' ? null : 'Time to be announced',
        timezone,
        capacity: nextCapacity,
        listingType: 'event',
        enrollmentMode: 'scheduled',
        eventKind,
        registrationMode,
        linkedCourseId: linkedCourseId.trim() || null,
        price: price.trim() ? Number(price) : null,
        currency,
        depositAmount: depositAmount.trim() ? Number(depositAmount) : null,
        location: location.trim() || null,
        description: description.trim() || null,
        isPublic: true,
        visibleOnWebsite: true,
        imageUrl: resolvedImageUrl || null,
        imageAlt: resolvedImageAlt || null,
        attributes: { imageUrl: resolvedImageUrl || null, imageAlt: resolvedImageAlt || null },
        updatedAt: Timestamp.now(),
      }

      if (editingSlotId) {
        await updateDoc(doc(db, 'stores', storeId, 'integrationAvailabilitySlots', editingSlotId), payload)
      } else {
        await addDoc(collection(db, 'stores', storeId, 'integrationAvailabilitySlots'), {
          ...payload,
          seatsBooked: 0,
          status: 'open',
          createdAt: Timestamp.now(),
        })
      }

      const wasEditing = Boolean(editingSlotId)
      resetForm()
      setInfoMessage(previous => previous?.includes('failed') || previous?.includes('Upload') || previous?.includes('Network') ? `${previous} Event ${wasEditing ? 'updated' : 'saved'} successfully.` : `Event ${wasEditing ? 'updated' : 'saved'} successfully.`)
      await loadSlots(storeId, serviceMap)
    } catch (error) {
      console.error('[availability] Failed to save event', error)
      setErrorMessage(error instanceof Error ? error.message : 'Failed to save event. Please try again.')
    } finally {
      setSaving(false)
    }
  }, [capacity, currency, depositAmount, description, editingSlotId, endAt, eventDate, eventKind, imageAlt, imageUrl, linkedCourseId, loadSlots, location, manualServiceName, price, registrationMode, resetForm, saving, scheduleStatus, selectedService, serviceId, serviceMap, serviceMode, startAt, storeId, timezone, uploadPhoto])

  const toggleStatus = useCallback(async (slot: SlotRecord) => {
    if (!storeId) return
    try {
      await updateDoc(doc(db, 'stores', storeId, 'integrationAvailabilitySlots', slot.id), {
        status: slot.status === 'open' ? 'closed' : 'open',
        visibleOnWebsite: slot.status !== 'open',
        updatedAt: Timestamp.now(),
      })
      await loadSlots(storeId, serviceMap)
    } catch (error) {
      console.error('[availability] Failed to update event status', error)
      setErrorMessage('Failed to update event status.')
    }
  }, [loadSlots, serviceMap, storeId])

  const deleteSlot = useCallback(async (slotId: string) => {
    if (!storeId) return
    try {
      await deleteDoc(doc(db, 'stores', storeId, 'integrationAvailabilitySlots', slotId))
      if (editingSlotId === slotId) resetForm()
      await loadSlots(storeId, serviceMap)
    } catch (error) {
      console.error('[availability] Failed to delete event', error)
      setErrorMessage('Failed to delete event.')
    }
  }, [editingSlotId, loadSlots, resetForm, serviceMap, storeId])

  return (
    <main className="page availability-page">
      <section className="card stack gap-4">
        <header className="stack gap-1"><h1>Upcoming events</h1><p className="bookings-page__intro">Create public events, classes, service sessions, intakes, or programmes that your connected website can display automatically.</p></header>
        <section className="stack gap-2" aria-label="Sedifex Book listing">
          <strong>Public booking directory</strong>
          <p>{directoryMode === 'auto' ? 'Automatic: listed when a website or eligible paid appointment is published.' : directoryMode === 'enabled' ? 'Your business is listed publicly.' : 'Your public booking page is hidden.'}</p>
          <div className="availability-photo-actions">
            <button type="button" className="btn btn-secondary" disabled={!directoryReady || directorySaving || directoryMode === 'enabled'} onClick={() => void saveDirectoryMode(true)}>Enable listing</button>
            <button type="button" className="btn btn-secondary" disabled={!directoryReady || directorySaving || directoryMode === 'disabled'} onClick={() => void saveDirectoryMode(false)}>Hide listing</button>
            {storeId && directoryMode !== 'disabled' && <a href={`https://book.sedifex.com/book/~${encodeURIComponent(storeId)}`} target="_blank" rel="noreferrer">View booking page</a>}
          </div>
        </section>
        <form className="availability-form" onSubmit={handleSaveSlot}>
          <div className="availability-form__banner" style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center' }}>
            <strong>{editingSlotId ? 'Editing existing event' : 'Add new event'}</strong>
            {editingSlotId ? <button type="button" className="btn btn-secondary" onClick={() => { resetForm(); setInfoMessage('New event form is ready.') }} disabled={saving}>Cancel edit / New event</button> : <button type="button" className="btn btn-secondary" onClick={() => { resetForm(); setInfoMessage('New event form cleared.') }} disabled={saving}>Clear form</button>}
          </div>
          <label><span>Event source</span><select value={serviceMode} onChange={event => { setServiceMode(event.target.value === 'manual' ? 'manual' : 'catalog'); setServiceId(''); setManualServiceName(''); setImageUrl(''); setImageAlt(''); setAutoLoadedImageItemId('') }}><option value="catalog">Select existing service/product</option><option value="manual">Manual event/class name</option></select></label>
          {serviceMode === 'catalog' ? <label><span>Service, product, or programme</span><select value={serviceId} onChange={event => { setServiceId(event.target.value); setImageUrl(''); setImageAlt(''); setAutoLoadedImageItemId('') }}><option value="">Select item</option>{services.map(service => <option key={service.id} value={service.id}>{service.name}</option>)}</select></label> : <label><span>Event, class, or programme name</span><input value={manualServiceName} onChange={event => setManualServiceName(event.target.value)} placeholder="e.g. Hair Braiding" required={serviceMode === 'manual'} /></label>}
          <label><span>Event schedule</span><select value={scheduleStatus} onChange={event => setScheduleStatus(event.target.value as ScheduleStatus)}><option value="scheduled">Date and time confirmed</option><option value="time_tba">Date confirmed, time not confirmed</option><option value="date_tba">Date not confirmed yet</option></select></label>
          {scheduleStatus === 'scheduled' && <><label><span>Start</span><input type="datetime-local" value={startAt} onChange={event => setStartAt(event.target.value)} required /></label><label><span>End</span><input type="datetime-local" value={endAt} onChange={event => setEndAt(event.target.value)} required /></label></>}
          {scheduleStatus === 'time_tba' && <label><span>Event date</span><input type="date" value={eventDate} onChange={event => setEventDate(event.target.value)} required /></label>}
          <label><span>Timezone</span><input value={timezone} onChange={event => setTimezone(event.target.value)} required /></label>
          <label><span>Event kind</span><select value={eventKind} onChange={event => setEventKind(event.target.value as EventKind)}><option value="intake">Intake</option><option value="class">Class</option><option value="workshop">Workshop</option><option value="event">Event</option><option value="trip">Trip</option></select></label>
          <label><span>Registration mode</span><select value={registrationMode} onChange={event => setRegistrationMode(event.target.value as RegistrationMode)}><option value="paid">Paid</option><option value="free">Free</option><option value="deposit">Deposit</option><option value="enquiry">Enquiry</option></select></label>
          <label><span>Linked course ID (optional)</span><input value={linkedCourseId} onChange={event => setLinkedCourseId(event.target.value)} placeholder="e.g. german-b1-course" /></label>
          <label><span>Capacity / limit</span><input type="number" min={1} value={capacity} onChange={event => setCapacity(event.target.value)} required /></label>
          <label><span>Price (optional)</span><input type="number" min={0} step="0.01" value={price} onChange={event => setPrice(event.target.value)} /></label>
          <label><span>Currency</span><select value={currency} onChange={event => setCurrency(event.target.value === 'USD' ? 'USD' : 'GHS')}><option value="GHS">GHS — Ghana cedi</option><option value="USD">USD — US dollar</option></select></label>
          <label><span>Deposit amount (optional)</span><input type="number" min={0} step="0.01" value={depositAmount} onChange={event => setDepositAmount(event.target.value)} /></label>
          <label><span>Location (optional)</span><input value={location} onChange={event => setLocation(event.target.value)} /></label>
          <label><span>Description (optional)</span><input value={description} onChange={event => setDescription(event.target.value)} /></label>
          <div className="availability-photo-picker"><span>Photo upload</span><input ref={fileInputRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={event => { const nextFile = event.target.files?.[0] ?? null; setPhotoFile(nextFile); setPhotoStatus(nextFile ? 'selected' : 'idle'); setInfoMessage(nextFile ? 'Photo selected. It will upload when you save the event.' : null) }} /><div className="availability-photo-actions"><button type="button" className="btn btn-secondary" onClick={() => fileInputRef.current?.click()} disabled={saving || photoStatus === 'uploading'}>{photoFile ? 'Change photo' : 'Upload photo'}</button>{photoFile && <button type="button" className="btn btn-secondary" onClick={() => { setPhotoFile(null); setPhotoStatus('idle'); setInfoMessage(null); if (fileInputRef.current) fileInputRef.current.value = '' }} disabled={saving || photoStatus === 'uploading'}>Remove photo</button>}</div><p className="availability-photo-name">{photoStatus === 'uploading' ? 'Uploading photo…' : photoFile ? `Selected: ${photoFile.name}` : imageUrl.trim() ? 'Using image from selected item or image URL.' : 'No file selected yet.'}</p>{previewUrl && <SafeFirebaseImage className="availability-photo-preview" src={previewUrl} alt="Selected upload preview" />}{!previewUrl && imageUrl.trim() && <SafeFirebaseImage className="availability-photo-preview" src={imageUrl.trim()} alt={imageAlt.trim() || selectedService?.name || 'Event image preview'} />}</div>
          <label><span>Or image URL</span><input value={imageUrl} onChange={event => { setImageUrl(event.target.value); setAutoLoadedImageItemId('') }} placeholder="https://..." /></label>
          <label><span>Image alt text</span><input value={imageAlt} onChange={event => setImageAlt(event.target.value)} placeholder="Short photo description" /></label>
          <button className="btn btn-secondary" type="submit" disabled={saving}>{saving ? photoStatus === 'uploading' ? 'Uploading photo…' : 'Saving…' : editingSlotId ? 'Save changes' : 'Add event'}</button>
        </form>
        {loading && <p className="form__hint">Loading events…</p>}{infoMessage && <p className="form__hint">{infoMessage}</p>}{errorMessage && <p className="form__error">{errorMessage}</p>}
        {!loading && <div className="table-wrap"><table className="table"><thead><tr><th>Photo</th><th>Event</th><th>Date</th><th>Time</th><th>Status</th><th>Limit</th><th>Booked</th><th>Actions</th></tr></thead><tbody>{slots.map(slot => <tr key={slot.id}><td>{slot.imageUrl ? <SafeFirebaseImage src={slot.imageUrl} alt={slot.imageAlt || slot.serviceName} style={{ width: 58, height: 46, objectFit: 'cover', borderRadius: 10 }} /> : '—'}</td><td>{slot.serviceName}</td><td>{formatSlotDate(slot)}</td><td>{formatSlotTime(slot)}</td><td>{slot.status}</td><td>{slot.capacity}</td><td>{slot.seatsBooked}</td><td><div className="availability-page__row-actions"><button type="button" className="btn btn-secondary" onClick={() => startEditingSlot(slot)}>Edit</button><button type="button" className="btn btn-secondary" onClick={() => void toggleStatus(slot)}>{slot.status === 'open' ? 'Close' : 'Open'}</button><button type="button" className="btn btn-secondary" onClick={() => void deleteSlot(slot.id)}>Delete</button></div></td></tr>)}</tbody></table></div>}
      </section>
    </main>
  )
}
