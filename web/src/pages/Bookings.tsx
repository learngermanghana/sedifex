import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import { hasAttendanceConfirmation } from '../lib/bookingAttendance';
import { bookingPresentation, paymentPresentation, payoutPresentation, recordAmounts, formatRecordAmount } from '../lib/recordStatus';
import { useStorePreferenceSync } from '../hooks/useStorePreferenceSync';
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  startAfter,
  type QueryDocumentSnapshot,
  query,
  Timestamp,
  where,
} from "firebase/firestore";
import { Link, useLocation } from "react-router-dom";
import { db } from "../firebase";
import { useActiveStore } from "../hooks/useActiveStore";
import StatusBadge from "../components/StatusBadge";
import "./Bookings.css";

type BookingRecord = {
  sourceRecord: Record<string, unknown>;
  id: string;
  serviceId: string;
  serviceName: string;
  bookingDate: string | null;
  bookingTime: string | null;
  preferredBranch: string | null;
  paymentAmount: string | null;
  paymentMethod: string | null;
  paymentCollectionMode: string | null;
  status: string;
  bookingStatus: string;
  syncStatus: string;
  paymentStatus: string;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  customerEmail: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  sourceLabel: string;
  reference: string | null;
  bookingId: string | null;
  paymentReference: string | null;
  duplicateMerged: boolean;
  sourcePath: "store" | "root" | "order";
  payment: Record<string, unknown>;
  assignedStaffName: string | null;
};

function pickString(
  data: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const key of keys) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value))
      return String(value);
  }
  return null;
}

function pickTimestamp(
  data: Record<string, unknown>,
  keys: string[],
): Date | null {
  for (const key of keys) {
    const value = data[key];
    if (
      value &&
      typeof value === "object" &&
      typeof (value as Timestamp).toDate === "function"
    ) {
      return (value as Timestamp).toDate();
    }
  }
  return null;
}

const normalizeStatus = (value: unknown, fallback = "pending") =>
  typeof value === "string" && value.trim()
    ? value.trim().toLowerCase()
    : fallback;

const normalizePaymentStatus = (value: unknown) => {
  const normalized = normalizeStatus(value, "pending");
  if (["success", "confirmed", "paid"].includes(normalized)) return "paid";
  if (["payment_pending", "pending"].includes(normalized))
    return "payment_pending";
  return normalized;
};

const normalizeSource = (raw: unknown) => {
  const value = typeof raw === "string" ? raw.toLowerCase() : "";
  if (value.includes("market")) return "Retired online channel";
  if (value.includes("website")) return "Website";
  if (value.includes("manual")) return "Manual";
  return "Website";
};

const normalizePaymentClassifierValue = (value: string | null) =>
  (value || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");

const DIRECT_PAYMENT_METHODS = new Set([
  "pay_later",
  "momo",
  "mobile_money",
  "cash",
  "transfer",
  "bank",
  "bank_transfer",
  "manual",
  "direct",
  "direct_payment",
  "store_payment",
]);

const DIRECT_PAYMENT_COLLECTION_MODES = new Set([
  "pay_later",
  "momo",
  "mobile_money",
  "cash",
  "transfer",
  "bank_transfer",
  "manual",
  "direct",
  "direct_payment",
  "store",
  "store_direct",
  "store_payment",
  "offline",
  "offline_payment",
]);

const isDirectPaymentBooking = (booking: BookingRecord) => {
  const paymentMethod = normalizePaymentClassifierValue(booking.paymentMethod);
  const paymentCollectionMode = normalizePaymentClassifierValue(
    booking.paymentCollectionMode,
  );

  return (
    DIRECT_PAYMENT_METHODS.has(paymentMethod) ||
    DIRECT_PAYMENT_COLLECTION_MODES.has(paymentCollectionMode)
  );
};

type BookingView = "needs_attention" | "confirmed" | "all";

const BOOKING_VIEW_KEY_PREFIX = "sedifex-bookings-view-";

export default function Bookings() {
  const { storeId } = useActiveStore();
  const location = useLocation();
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deletingIds, setDeletingIds] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<BookingView>("needs_attention");

  const hydrateBooking = useCallback(
    (
      id: string,
      data: Record<string, unknown>,
      serviceMap: Map<string, string>,
      sourcePath: "store" | "root" | "order",
    ) => {
      const nestedData =
        data.data && typeof data.data === "object"
          ? (data.data as Record<string, unknown>)
          : {};
      const customer =
        data.customer && typeof data.customer === "object"
          ? (data.customer as Record<string, unknown>)
          : {};
      const booking =
        data.booking && typeof data.booking === "object"
          ? (data.booking as Record<string, unknown>)
          : {};
      const payment =
        data.payment && typeof data.payment === "object"
          ? (data.payment as Record<string, unknown>)
          : {};
      const metadata =
        data.metadata && typeof data.metadata === "object"
          ? (data.metadata as Record<string, unknown>)
          : {};
      const firstItem =
        Array.isArray(data.items) &&
        data.items[0] &&
        typeof data.items[0] === "object"
          ? (data.items[0] as Record<string, unknown>)
          : {};
      const serviceId =
        pickString(data, ["serviceId"]) ??
        pickString(booking, ["serviceId"]) ??
        pickString(metadata, ["serviceId", "slotId", "itemId"]) ??
        pickString(firstItem, ["serviceId", "slotId", "itemId", "item_id"]) ??
        "—";
      const snapshotA =
        data.pricingSnapshot && typeof data.pricingSnapshot === "object"
          ? (data.pricingSnapshot as Record<string, unknown>)
          : {};
      const snapshotB =
        data.pricing_snapshot && typeof data.pricing_snapshot === "object"
          ? (data.pricing_snapshot as Record<string, unknown>)
          : {};
      const pickSnapshotName = (snapshot: Record<string, unknown>) => {
        const items = snapshot.items;
        if (
          !Array.isArray(items) ||
          !items.length ||
          typeof items[0] !== "object" ||
          !items[0]
        )
          return null;
        const first = items[0] as Record<string, unknown>;
        return typeof first.name === "string" && first.name.trim()
          ? first.name.trim()
          : null;
      };
      const serviceName =
        pickString(data, [
          "serviceName",
          "internalServiceName",
          "itemName",
          "productName",
        ]) ??
        pickString(booking, ["serviceName"]) ??
        pickString(nestedData, ["serviceName", "itemName"]) ??
        pickString(metadata, ["serviceName", "itemName"]) ??
        pickString(firstItem, ["serviceName", "name", "itemName"]) ??
        pickSnapshotName(snapshotA) ??
        pickSnapshotName(snapshotB) ??
        serviceMap.get(serviceId) ??
        "Service not named";

      return {
        id,
        serviceId,
        serviceName,
        bookingDate:
          pickString(data, ["bookingDate", "date"]) ??
          pickString(booking, ["preferredDate", "date"]) ??
          pickString(metadata, ["bookingDate", "eventDate"]),
        bookingTime:
          pickString(data, ["bookingTime", "time"]) ??
          pickString(booking, ["preferredTime", "time"]),
        preferredBranch: pickString(data, [
          "preferredBranch",
          "branch",
          "branchLocationName",
          "location",
        ]) ?? pickString(metadata, ["preferredBranch", "branchLocationName"]),
        paymentAmount:
          pickString(data, ["paymentAmount", "amount", "total", "price"]) ??
          pickString(payment, ["amount"]),
        paymentMethod:
          pickString(data, ["paymentMethod", "payment_method"]) ??
          pickString(payment, ["method", "paymentMethod", "payment_method"]) ??
          pickString(metadata, ["paymentMethod", "payment_method"]),
        paymentCollectionMode:
          pickString(data, [
            "paymentCollectionMode",
            "payment_collection_mode",
            "paymentOption",
            "payment_option",
          ]) ??
          pickString(payment, [
            "collectionMode",
            "collection_mode",
            "paymentCollectionMode",
            "payment_collection_mode",
          ]) ??
          pickString(metadata, [
            "paymentCollectionMode",
            "payment_collection_mode",
            "paymentOption",
            "payment_option",
          ]),
        sourceRecord: { ...nestedData, ...data, payment, booking },
        bookingStatus: bookingPresentation(data).state,
        status: normalizeStatus(data.status),
        syncStatus: normalizeStatus(
          data.syncStatus ?? data.sync_status,
          "not_ready",
        ),
        paymentStatus: paymentPresentation({ ...data, payment }).state,
        customerId:
          pickString(data, ["customerId"]) ??
          pickString(customer, ["id", "customerId"]) ??
          pickString(metadata, ["customerId"]),
        customerName:
          pickString(data, ["customerName", "name"]) ??
          pickString(customer, ["name"]),
        customerPhone:
          pickString(data, ["customerPhone", "phone"]) ??
          pickString(customer, ["phone"]),
        customerEmail:
          pickString(data, ["customerEmail", "email"]) ??
          pickString(customer, ["email"]),
        createdAt: pickTimestamp(data, [
          "createdAt",
          "createdAtServer",
          "updatedAt",
          "syncRequestedAt",
        ]),
        updatedAt: pickTimestamp(data, ["updatedAt"]),
        sourceLabel: normalizeSource(
          data.sourceChannel ??
            data.source_channel ??
            data.source ??
            data.channel,
        ),
        reference:
          pickString(data, ["reference"]) ?? pickString(payment, ["reference"]),
        bookingId: pickString(data, ["bookingId"]),
        paymentReference:
          pickString(data, ["paymentReference"]) ??
          pickString(payment, ["reference"]),
        assignedStaffName: pickString(data, ["assignedStaffName"]),
        duplicateMerged: false,
        sourcePath,
        payment,
      } satisfies BookingRecord;
    },
    [],
  );

  const cursors = useRef<(QueryDocumentSnapshot | null | undefined)[]>([])
  const catalog = useRef(new Map<string, string>())
  const activeStore = useRef(storeId)
  activeStore.current = storeId
  const [hasMore, setHasMore] = useState(false)
  const [filters, setFilters] = useState({
    from: "", to: "", branch: "", staff: "", service: "", payment: "", status: "", source: "",
  })

  const loadBookings = useCallback(async (append = false) => {
    if (!storeId) return;
    setLoading(true);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      if (!append) {
        cursors.current = []
        catalog.current = new Map()
        const collections = ["services", "integrationServices"]
        const pages = await Promise.all(collections.map(name =>
          getDocs(query(collection(db, "stores", storeId, name), limit(30))),
        ))
        if (activeStore.current !== storeId) return
        for (const page of pages) {
          for (const docSnap of page.docs) {
            const data = docSnap.data()
            const name = pickString(data, ["name", "title", "serviceName"])
            if (name) catalog.current.set(docSnap.id, name)
          }
        }
      }
      const serviceMap = catalog.current
      const sources = [
        query(collection(db, "stores", storeId, "integrationBookings"), orderBy("createdAt", "desc")),
        query(collection(db, "integrationBookings"), where("storeId", "==", storeId), orderBy("createdAt", "desc")),
        query(collection(db, "stores", storeId, "integrationOrders"), orderBy("createdAt", "desc")),
        query(collection(db, "integrationOrders"), where("storeId", "==", storeId), orderBy("createdAt", "desc")),
      ]
      const pageSize = 25
      const pages = await Promise.all(sources.map((source, index) => {
        const cursor = cursors.current[index]
        if (cursor === null) return null
        return getDocs(cursor ? query(source, startAfter(cursor), limit(pageSize)) : query(source, limit(pageSize)))
      }))
      if (activeStore.current !== storeId) return
      cursors.current = pages.map(page => page?.size === pageSize ? page.docs[pageSize - 1] : null)
      setHasMore(cursors.current.some(Boolean))
      const [storeSnapshot, rootSnapshot, storeOrderSnapshot, rootOrderSnapshot] = pages
      const merged = new Map<string, BookingRecord>();
      const makeKey = (b: BookingRecord) =>
        b.bookingId ||
        b.reference ||
        b.paymentReference ||
        `${(b.customerPhone || b.customerEmail || "unknown").toLowerCase()}|${b.serviceId}|${b.bookingDate || ""}|${b.bookingTime || ""}`;

      storeSnapshot?.forEach((docSnap) => {
        const booking = hydrateBooking(
          docSnap.id,
          docSnap.data() as Record<string, unknown>,
          serviceMap,
          "store",
        );
        merged.set(makeKey(booking), booking);
      });
      rootSnapshot?.forEach((docSnap) => {
        const booking = hydrateBooking(
          docSnap.id,
          docSnap.data() as Record<string, unknown>,
          serviceMap,
          "root",
        );
        const key = makeKey(booking);
        if (merged.has(key)) {
          const kept = merged.get(key);
          if (kept) merged.set(key, { ...kept, duplicateMerged: true });
          return;
        }
        merged.set(key, booking);
      });

      const mergeOrderBooking = (id: string, data: Record<string, unknown>) => {
        const recordType = normalizeStatus(
          data.recordType ?? data.orderType ?? data.order_type,
          "",
        );
        const metadata =
          data.metadata && typeof data.metadata === "object"
            ? (data.metadata as Record<string, unknown>)
            : {};
        const accountingType = normalizeStatus(
          data.accountingType ??
            data.accounting_type ??
            metadata.accountingType,
          "",
        );
        const quickPayType = pickString(metadata, [
          "quickPayType",
          "itemType",
        ])?.toLowerCase();
        if (
          recordType !== "service_booking" &&
          accountingType !== "booking" &&
          quickPayType !== "booking"
        )
          return;
        const booking = hydrateBooking(id, data, serviceMap, "order");
        const key = makeKey(booking);
        if (merged.has(key)) {
          const kept = merged.get(key);
          if (kept) merged.set(key, { ...kept, duplicateMerged: true });
          return;
        }
        merged.set(key, booking);
      };
      storeOrderSnapshot?.forEach((docSnap) =>
        mergeOrderBooking(
          docSnap.id,
          docSnap.data() as Record<string, unknown>,
        ),
      );
      rootOrderSnapshot?.forEach((docSnap) =>
        mergeOrderBooking(
          docSnap.id,
          docSnap.data() as Record<string, unknown>,
        ),
      );

      setBookings(current => {
        if (append) {
          for (const booking of current) {
            const key = makeKey(booking)
            const incoming = merged.get(key)
            if (!incoming || booking.sourcePath === "store" && incoming.sourcePath !== "store") merged.set(key, booking)
          }
        }
        return [...merged.values()].sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0))
      })

    } catch (error) {
      console.error(error);
      setErrorMessage("Unable to load bookings right now. Please try again.");
    } finally {
      if (activeStore.current === storeId) setLoading(false);
    }
  }, [hydrateBooking, storeId]);

  useEffect(() => {
    setBookings([]);
    setSelectedIds([]);
    setFilters({ from: "", to: "", branch: "", staff: "", service: "", payment: "", status: "", source: "" });
    void loadBookings();
  }, [loadBookings]);

  useStorePreferenceSync<BookingView>({
    storeId,
    keyPrefix: BOOKING_VIEW_KEY_PREFIX,
    value: activeTab,
    defaultValue: 'needs_attention',
    apply: setActiveTab,
    serialize: value => value,
    deserialize: value => value === 'confirmed' || value === 'all' ? value : 'needs_attention',
    debugName: 'bookings',
  });

  useEffect(() => {
    const state = location.state as { returnScroll?: unknown } | null;
    if (loading || typeof state?.returnScroll !== 'number' || !Number.isFinite(state.returnScroll)) return;
    const top = Math.max(0, state.returnScroll);
    const frame = requestAnimationFrame(() => window.scrollTo({ top }));
    return () => cancelAnimationFrame(frame);
  }, [loading, location.state]);

  function bookingAmounts(booking: BookingRecord) {
    return recordAmounts({ ...booking.sourceRecord, paymentAmount: booking.paymentAmount });
  }

  function bookingPayout(booking: BookingRecord) {
    return payoutPresentation(booking.sourceRecord).label;
  }

  const needsAttention = useCallback((booking: BookingRecord) => {
    if (["cancelled", "deleted", "completed"].includes(booking.bookingStatus || booking.status)) return false;
    const directPaymentNeedsReview =
      isDirectPaymentBooking(booking) &&
      ["pending", "payment_pending", "manual_review"].includes(booking.paymentStatus);
    const paidNeedsConfirmation =
      booking.paymentStatus === "paid" && booking.bookingStatus !== "confirmed";
    return directPaymentNeedsReview || paidNeedsConfirmation || ["pending", "pending_approval"].includes(booking.bookingStatus);
  }, []);

  const [issue, setIssue] = useState('')
  const [emailFailures, setEmailFailures] = useState<string[] | null>(null)
  const [emailIssueError, setEmailIssueError] = useState('')
  const [checkingEmail, setCheckingEmail] = useState(false)

  useEffect(() => {
    setIssue('')
    setEmailFailures(null)
    setEmailIssueError('')
    setCheckingEmail(false)
  }, [storeId])

  async function checkEmailFailures() {
    if (!storeId || checkingEmail) return
    setCheckingEmail(true)
    setEmailIssueError('')
    try {
      const load = httpsCallable<{ storeId: string; action: 'emailIssues' }, { bookingIds: string[] }>(functions, 'manageBookingCollaboration')
      const { data } = await load({ storeId, action: 'emailIssues' })
      if (activeStore.current === storeId) setEmailFailures(data.bookingIds)
    } catch {
      if (activeStore.current === storeId) setEmailIssueError('Unable to check recent email deliveries.')
    } finally {
      if (activeStore.current === storeId) setCheckingEmail(false)
    }
  }

  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Accra" })
  const active = bookings.filter(booking => booking.status !== "deleted")
  const paymentIssues = (booking: BookingRecord) =>
    ["failed", "awaiting_verification"].includes(paymentPresentation(booking.sourceRecord).state)
    || booking.sourceRecord.paymentInitializationStatus === "failed"
  const summary = {
    needsAttention: active.filter(needsAttention).length,
    confirmed: active.filter(booking => booking.bookingStatus === "confirmed").length,
    all: active.length,
    unpaid: active.filter(booking => !["cancelled", "completed"].includes(booking.bookingStatus)
      && recordAmounts(booking.sourceRecord).outstanding > 0).length,
    issues: active.filter(paymentIssues).length,
    upcoming: active.filter(booking => booking.bookingStatus === "confirmed" && Boolean(booking.bookingDate && booking.bookingDate >= today)).length,
    completed: active.filter(booking => booking.bookingStatus === "completed").length,
    cancelled: active.filter(booking => booking.bookingStatus === "cancelled").length,
  }
  const filterOptions = [
    { key: "branch", label: "Branch", values: active.map(booking => booking.preferredBranch || "Main branch") },
    { key: "staff", label: "Assigned staff", values: active.map(booking => booking.assignedStaffName || "Unassigned") },
    { key: "service", label: "Service", values: active.map(booking => booking.serviceName) },
    { key: "payment", label: "Payment status", values: active.map(booking => paymentPresentation(booking.sourceRecord).label) },
    { key: "status", label: "Booking status", values: active.map(booking => bookingPresentation(booking.sourceRecord).label) },
    { key: "source", label: "Source", values: active.map(booking => booking.sourceLabel) },
  ] as const
  const openBooking = (booking: BookingRecord) => !['cancelled', 'canceled', 'completed'].includes(booking.bookingStatus)
  const issues = [
    { key: 'payments', label: 'Failed payments', match: (b: BookingRecord) => openBooking(b) && paymentIssues(b) && paymentPresentation(b.sourceRecord).state !== 'awaiting_verification' },
    { key: 'balances', label: 'Outstanding balances', match: (b: BookingRecord) => openBooking(b) && (bookingAmounts(b).outstanding ?? 0) > 0 },
    { key: 'reschedules', label: 'Reschedule requests', match: (b: BookingRecord) => {
      const request = b.sourceRecord.customerPortalRequest as { type?: string; status?: string } | undefined
      return openBooking(b) && request?.type === 'reschedule' && request.status === 'pending'
    } },
    { key: 'unassigned', label: 'Unassigned bookings', match: (b: BookingRecord) => openBooking(b) && !b.sourceRecord.assignedStaffUid },
    { key: 'email', label: 'Failed email deliveries', match: (b: BookingRecord) => Boolean(emailFailures?.includes(b.bookingId || b.id)) },
    { key: 'verification', label: 'Payments requiring verification', match: (b: BookingRecord) => ['awaiting_verification'].includes(paymentPresentation(b.sourceRecord).state)
      || (b.paymentStatus === 'paid' && !b.sourceRecord.paymentConfirmedAt && !b.sourceRecord.payment_confirmed_at) },
  ]
  const activeIssue = issues.find(item => item.key === issue)
  const visible = active.filter(booking => {
    if (activeIssue && !activeIssue.match(booking)) return false
    if (activeTab === "needs_attention" && !needsAttention(booking) && !paymentIssues(booking)) return false
    if (activeTab === "confirmed" && booking.bookingStatus !== "confirmed") return false
    const date = booking.bookingDate || ""
    return (!filters.from || date >= filters.from) && (!filters.to || Boolean(date && date <= filters.to))
      && (!filters.branch || (booking.preferredBranch || "Main branch") === filters.branch)
      && (!filters.staff || (booking.assignedStaffName || "Unassigned") === filters.staff)
      && (!filters.service || booking.serviceName === filters.service)
      && (!filters.payment || paymentPresentation(booking.sourceRecord).label === filters.payment)
      && (!filters.status || bookingPresentation(booking.sourceRecord).label === filters.status)
      && (!filters.source || booking.sourceLabel === filters.source)
  })

  const deleteBookingRecords = useCallback(
    async (booking: BookingRecord) => {
      if (!storeId) return;
      const collectionName =
        booking.sourcePath === "order"
          ? "integrationOrders"
          : "integrationBookings";
      await Promise.all([
        deleteDoc(doc(db, "stores", storeId, collectionName, booking.id)),
        deleteDoc(doc(db, collectionName, booking.id)),
      ]);
    },
    [storeId],
  );

  const handleDeleteBooking = useCallback(
    async (booking: BookingRecord) => {
      const label = booking.serviceName || booking.reference || "this booking";
      if (!window.confirm(`Delete ${label}? This cannot be undone.`)) return;

      setDeletingIds((current) => [...new Set([...current, booking.id])]);
      setErrorMessage(null);
      setSuccessMessage(null);
      try {
        await deleteBookingRecords(booking);
        setBookings((current) =>
          current.filter((item) => item.id !== booking.id),
        );
        setSelectedIds((current) => current.filter((id) => id !== booking.id));
        setSuccessMessage("Booking deleted successfully.");
      } catch (error) {
        console.error(error);
        setErrorMessage("Unable to delete booking right now. Please try again.");
      } finally {
        setDeletingIds((current) => current.filter((id) => id !== booking.id));
      }
    },
    [deleteBookingRecords],
  );

  const handleBulkDelete = useCallback(async () => {
    const selected = bookings.filter((booking) =>
      selectedIds.includes(booking.id),
    );
    if (!selected.length) return;
    if (
      !window.confirm(
        `Delete ${selected.length} selected booking${
          selected.length === 1 ? "" : "s"
        }? This cannot be undone.`,
      )
    ) {
      return;
    }

    setDeletingIds((current) => [
      ...new Set([...current, ...selected.map((booking) => booking.id)]),
    ]);
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      await Promise.all(
        selected.map((booking) => deleteBookingRecords(booking)),
      );
      setBookings((current) =>
        current.filter((booking) => !selectedIds.includes(booking.id)),
      );
      setSelectedIds([]);
      setSuccessMessage(
        `${selected.length} booking${
          selected.length === 1 ? "" : "s"
        } deleted successfully.`,
      );
    } catch (error) {
      console.error(error);
      setErrorMessage(
        "Unable to delete selected bookings right now. Please try again.",
      );
    } finally {
      setDeletingIds((current) =>
        current.filter((id) => !selected.some((booking) => booking.id === id)),
      );
    }
  }, [bookings, deleteBookingRecords, selectedIds]);

  return (
    <main className="page bookings-page">
      <section className="card stack gap-4 bookings-board">
        <header className="bookings-page__header">
          <div className="stack gap-2">
            <h1>Booking Control Centre</h1>
            <p className="bookings-page__intro">
              Focus first on bookings that need confirmation or payment review.
            </p>
          </div>
          <div className="bookings-page__header-actions">
            <Link to="/bookings/new" className="button button--primary">+ Add booking</Link>
            <button type="button" className="btn btn-secondary" disabled={loading} onClick={() => void loadBookings()}>Refresh</button>
          </div>
        </header>

        <section className="stack gap-2" aria-label="Action required">
          <h2>Action Required</h2>
          <p>Counts cover the loaded bookings. Email failures use the latest 75 delivery records for this store.</p>
          <div className="booking-control-summary">
            {issues.map(item => (
              <button key={item.key} type="button" className="btn btn-secondary" aria-pressed={issue === item.key}
                onClick={() => {
                  setActiveTab('all')
                  setIssue(previous => previous === item.key ? '' : item.key)
                  if (item.key === 'email' && emailFailures === null) void checkEmailFailures()
                }}>
                {item.label} <strong>{item.key === 'email' && emailFailures === null ? 'Check' : active.filter(item.match).length}</strong>
              </button>
            ))}
          </div>
          {issue && <button type="button" className="btn btn-secondary" onClick={() => setIssue('')}>Clear issue filter</button>}
          {issue === 'email' && <button type="button" className="btn btn-secondary" disabled={checkingEmail} onClick={() => void checkEmailFailures()}>Refresh email failures</button>}
          {checkingEmail && <p role="status">Checking email deliveries…</p>}
          {emailIssueError && <p role="alert">{emailIssueError}</p>}
        </section>
        <div className="booking-control-summary" aria-label="Summary of loaded bookings">
          {[
            ["Loaded bookings", summary.all], ["Awaiting payment", summary.unpaid], ["Payment issues", summary.issues],
            ["Confirmed", summary.confirmed], ["Upcoming", summary.upcoming], ["Completed", summary.completed],
            ["Cancelled", summary.cancelled],
          ].map(([label, count]) => <div key={label}><strong>{count}</strong><span>{label}</span></div>)}
        </div>
        <div className="booking-control-filters" aria-label="Filter loaded bookings">
          <label>From <input type="date" value={filters.from} onChange={event => setFilters(previous => ({ ...previous, from: event.target.value }))} /></label>
          <label>To <input type="date" value={filters.to} onChange={event => setFilters(previous => ({ ...previous, to: event.target.value }))} /></label>
          {filterOptions.map(({ key, label, values }) => (
            <label key={key}>{label}
              <select value={filters[key]} onChange={event => setFilters(previous => ({ ...previous, [key]: event.target.value }))}>
                <option value="">All</option>
                {[...new Set(values)].sort().map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
          ))}
        </div>

        <div className="bookings-page__tabs" role="tablist" aria-label="Booking views">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "needs_attention"}
            className={`bookings-page__tab ${activeTab === "needs_attention" ? "is-active" : ""}`}
            onClick={() => setActiveTab("needs_attention")}
          >
            Needs attention ({summary.needsAttention})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "confirmed"}
            className={`bookings-page__tab ${activeTab === "confirmed" ? "is-active" : ""}`}
            onClick={() => setActiveTab("confirmed")}
          >
            Confirmed ({summary.confirmed})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "all"}
            className={`bookings-page__tab ${activeTab === "all" ? "is-active" : ""}`}
            onClick={() => setActiveTab("all")}
          >
            All ({summary.all})
          </button>
        </div>

        {!loading && !errorMessage ? (
          <div className="bookings-page__bulk-actions">
            <span>{selectedIds.length} selected</span>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                setSelectedIds(visible.map((booking) => booking.id))
              }
              disabled={!visible.length}
            >
              Select visible
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setSelectedIds([])}
              disabled={!selectedIds.length}
            >
              Clear selection
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => void handleBulkDelete()}
              disabled={!selectedIds.length || deletingIds.length > 0}
            >
              {deletingIds.length > 0 ? "Deleting…" : "Delete selected"}
            </button>
          </div>
        ) : null}

        {successMessage ? (
          <p className="form__success">{successMessage}</p>
        ) : null}

        {loading ? (
          <p>Loading bookings…</p>
        ) : errorMessage ? (
          <p className="form__error">{errorMessage}</p>
        ) : visible.length === 0 ? (
          <div className="empty-state bookings-page__empty">
            <h3 className="empty-state__title">
              {activeTab === "needs_attention" ? "Nothing needs attention" : activeTab === "confirmed" ? "No confirmed bookings yet" : "No bookings yet"}
            </h3>
            <p>{activeTab === "needs_attention" ? "Bookings needing review or confirmation will appear here." : "New bookings will appear here when they are created."}</p>
            {activeTab === "all" ? <Link to="/bookings/new" className="button button--primary">+ Add booking</Link> : null}
          </div>
        ) : (
          <div className="bookings-table-wrap">
            <table className="table bookings-table">
              <thead>
                <tr>
                  <th className="bookings-table__select">
                    <input
                      type="checkbox"
                      aria-label="Select all visible bookings"
                      checked={
                        visible.length > 0 &&
                        visible.every((booking) =>
                          selectedIds.includes(booking.id),
                        )
                      }
                      onChange={(event) =>
                        setSelectedIds(
                          event.target.checked
                            ? Array.from(
                                new Set([
                                  ...selectedIds,
                                  ...visible.map((booking) => booking.id),
                                ]),
                              )
                            : selectedIds.filter(
                                (id) =>
                                  !visible.some((booking) => booking.id === id),
                              ),
                        )
                      }
                    />
                  </th>
                  <th>Booking</th>
                  <th>Customer</th>
                  <th>Schedule</th>
                  <th>Source</th>
                  <th>Payment</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((b) => {
                  return (
                    <tr key={b.id}>
                      <td className="bookings-table__select">
                        <input
                          type="checkbox"
                          aria-label={`Select ${b.serviceName}`}
                          checked={selectedIds.includes(b.id)}
                          onChange={(event) =>
                            setSelectedIds((current) =>
                              event.target.checked
                                ? Array.from(new Set([...current, b.id]))
                                : current.filter((id) => id !== b.id),
                            )
                          }
                        />
                      </td>
                      <td>
                        <strong>{b.serviceName}</strong>
                        <small>
                          {b.reference || b.bookingId || "No reference"}
                        </small>
                        {b.serviceName === "Service not named" ? (
                          <small className="muted">
                            Service ID: {b.serviceId}
                          </small>
                        ) : null}
                        {b.duplicateMerged ? (
                          <span className="bookings-badge">
                            Duplicate records merged
                          </span>
                        ) : null}
                      </td>
                      <td>
                        {b.customerId ? (
                          <Link className="bookings-page__customer-link" to={`/customers/${encodeURIComponent(b.customerId)}`}>
                            {b.customerName || "Customer"}
                          </Link>
                        ) : (
                          <strong>{b.customerName || "Customer"}</strong>
                        )}
                        <small>
                          {b.customerPhone || b.customerEmail || "No contact"}
                        </small>
                      </td>
                      <td>
                        <strong>{b.bookingDate || "Date not set"}</strong>
                        <small>{b.bookingTime || "Time not set"}</small>
                        <small>{b.preferredBranch || "Main branch"}</small>
                        <small>{b.assignedStaffName || "Unassigned"}</small>
                      </td>
                      <td>
                        <span className="bookings-badge">{b.sourceLabel}</span>
                        <small>
                          {b.sourcePath === "order"
                            ? "Payment order"
                            : b.sourcePath === "root"
                              ? "Root booking"
                              : "Store booking"}
                        </small>
                      </td>
                      <td>
                        <strong>{formatRecordAmount(bookingAmounts(b).total, bookingAmounts(b).currency)}</strong>
                        <StatusBadge status={b.paymentStatus} kind="payment" />
                        <small>Received: {formatRecordAmount(bookingAmounts(b).received, bookingAmounts(b).currency)} · Balance: {formatRecordAmount(bookingAmounts(b).outstanding, bookingAmounts(b).currency)}</small>
                        <small>Payout: {bookingPayout(b)}</small>
                        <small>{b.paymentMethod || b.paymentCollectionMode || "Method not set"}</small>
                      </td>
                      <td>
                        <StatusBadge status={b.bookingStatus} kind="booking" />
                        {hasAttendanceConfirmation(b.sourceRecord || {}) && <small>Customer attendance confirmed</small>}
                        <small>
                          {b.paymentStatus === "paid" &&
                          b.bookingStatus === "pending"
                            ? "Paid - waiting for store confirmation"
                            : ""}
                        </small>
                        <small>
                          {b.syncStatus === "pending"
                            ? "Sync pending"
                            : b.syncStatus === "synced"
                              ? "Synced"
                              : ""}
                        </small>
                      </td>
                      <td>
                        <div className="bookings-page__row-actions">
                          <Link
                            className="btn btn-secondary"
                            to={`/bookings/${b.id}`}
                            state={{ returnTo: `${location.pathname}${location.search}`, returnScroll: window.scrollY }}
                          >
                            Open
                          </Link>
                          <button
                            type="button"
                            className="btn btn-danger"
                            onClick={() => void handleDeleteBooking(b)}
                            disabled={deletingIds.includes(b.id)}
                          >
                            {deletingIds.includes(b.id)
                              ? "Deleting…"
                              : "Delete"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="bookings-cards">
              {visible.map((b) => (
                <article key={`${b.id}-card`} className="bookings-card">
                  <h3>{b.serviceName}</h3>
                  <p>
                    {b.customerId ? (
                      <Link className="bookings-page__customer-link" to={`/customers/${encodeURIComponent(b.customerId)}`}>
                        {b.customerName || "Customer"}
                      </Link>
                    ) : (b.customerName || "Customer")} •{" "}
                    {b.bookingDate || "Date not set"} {b.bookingTime || ""}
                  </p>
                  <div className="bookings-card__statuses">
                    <StatusBadge status={b.bookingStatus || b.status} kind="booking" />
                    {hasAttendanceConfirmation(b.sourceRecord || {}) && <small>Customer attendance confirmed</small>}
                    <StatusBadge status={b.paymentStatus} kind="payment" />
                        <small>Received: {formatRecordAmount(bookingAmounts(b).received, bookingAmounts(b).currency)} · Balance: {formatRecordAmount(bookingAmounts(b).outstanding, bookingAmounts(b).currency)}</small>
                        <small>Payout: {bookingPayout(b)}</small>
                  </div>
                  <label className="bookings-card__select">
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(b.id)}
                      onChange={(event) =>
                        setSelectedIds((current) =>
                          event.target.checked
                            ? Array.from(new Set([...current, b.id]))
                            : current.filter((id) => id !== b.id),
                        )
                      }
                    />
                    Select
                  </label>
                  <div className="bookings-page__row-actions">
                    <Link
                      className="btn btn-secondary"
                      to={`/bookings/${b.id}`}
                            state={{ returnTo: `${location.pathname}${location.search}`, returnScroll: window.scrollY }}
                    >
                      Open
                    </Link>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => void handleDeleteBooking(b)}
                      disabled={deletingIds.includes(b.id)}
                    >
                      {deletingIds.includes(b.id) ? "Deleting…" : "Delete"}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}
        {hasMore && !errorMessage && (
          <button type="button" className="btn btn-secondary" disabled={loading} onClick={() => void loadBookings(true)}>Load older bookings</button>
        )}
      </section>
    </main>
  );
}
