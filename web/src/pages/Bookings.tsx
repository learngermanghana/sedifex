import { BOOKING_EMAIL_SETTINGS_URL } from '../lib/bookingEmailSettingsRoute'
import { hasAttendanceConfirmation } from '../lib/bookingAttendance';
import { bookingPresentation, paymentPresentation, recordAmounts, formatRecordAmount } from '../lib/recordStatus';
import { useStorePreferenceSync } from '../hooks/useStorePreferenceSync';
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  collection,
  runTransaction,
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
import { useMemberships } from "../hooks/useMemberships";
import StatusBadge from "../components/StatusBadge";
import "./Bookings.css";
import BookingPublicSettings from "./BookingPublicSettings";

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

function BookingIcon({ name }: { name: string }) {
  const paths: Record<string, React.ReactNode> = {
    warning: <><path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 9v5m0 3h.01"/></>,
    payments: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h4"/></>,
    balances: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h4"/></>,
    reschedules: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/></>,
    unassigned: <><circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/></>,
    email: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 6 9 7 9-7"/></>,
    verification: <path d="m5 12 4 4L19 6"/>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5"/><path d="M4.8 8a8 8 0 0 1 13.7-3L20 12M4 12l1.5 7A8 8 0 0 0 19.2 16"/></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/></>,
  };
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[name] || paths.calendar}</svg>;
}

export default function Bookings() {
  const { storeId } = useActiveStore();
  const { memberships } = useMemberships();
  const canManageNotifications = memberships.some(member => member.storeId === storeId && member.role === 'owner');
  const location = useLocation();
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [section, setSection] = useState<"bookings" | "settings" | "share">("bookings");
  const sectionNav = useRef<HTMLElement>(null);
  const [search, setSearch] = useState("");
  const [copyMessage, setCopyMessage] = useState("");
  const [deletingIds, setDeletingIds] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<BookingView>("all");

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

      const hidden = (data: Record<string, unknown>) => data.requireVerifiedOnlinePayment === true && !data.verifiedOnlinePaymentAt;
      storeSnapshot?.forEach((docSnap) => {
        if (hidden(docSnap.data())) return;
        const booking = hydrateBooking(
          docSnap.id,
          docSnap.data() as Record<string, unknown>,
          serviceMap,
          "store",
        );
        merged.set(makeKey(booking), booking);
      });
      rootSnapshot?.forEach((docSnap) => {
        if (hidden(docSnap.data())) return;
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
        // The canonical booking is released only after verification; no order shadow.
        if (data.requireVerifiedOnlinePayment === true) return;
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

  const needsAttention = useCallback((booking: BookingRecord) => {
    if (["cancelled", "deleted", "completed"].includes(booking.bookingStatus || booking.status)) return false;
    const directPaymentNeedsReview =
      isDirectPaymentBooking(booking) &&
      ["pending", "payment_pending", "manual_review"].includes(booking.paymentStatus);
    const paidNeedsConfirmation =
      booking.paymentStatus === "paid" && booking.bookingStatus !== "confirmed";
    return directPaymentNeedsReview || paidNeedsConfirmation || ["pending", "pending_approval"].includes(booking.bookingStatus);
  }, []);

  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Accra" })
  const active = bookings.filter(booking => booking.status !== "deleted")
  const paymentIssues = (booking: BookingRecord) =>
    ["failed", "awaiting_verification"].includes(paymentPresentation(booking.sourceRecord).state)
    || booking.sourceRecord.paymentInitializationStatus === "failed"
  const summary = {
    needsAttention: active.filter(booking => needsAttention(booking) || paymentIssues(booking)).length,
    confirmed: active.filter(booking => booking.bookingStatus === "confirmed").length,
    all: active.length,
    unpaid: active.filter(booking => !["cancelled", "completed"].includes(booking.bookingStatus)
      && (recordAmounts(booking.sourceRecord).outstanding ?? (paymentPresentation(booking.sourceRecord).state === 'pending' ? recordAmounts(booking.sourceRecord).total ?? 0 : 0)) > 0).length,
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
  const visible = active.filter(booking => {
    if (search.trim() && ![booking.serviceName, booking.customerName, booking.customerEmail, booking.customerPhone, booking.reference].some(value => value?.toLowerCase().includes(search.trim().toLowerCase()))) return false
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

  const hasFilters = Object.values(filters).some(Boolean) || Boolean(search.trim());
  const clearFilters = () => {
    setFilters({ from: "", to: "", branch: "", staff: "", service: "", payment: "", status: "", source: "" });
    setSearch('');
  };

  const timeReleased = (booking: BookingRecord) =>
    booking.sourceRecord.onlineBookingTimeReleased === true
    && booking.sourceRecord.releasedBookingDate === booking.bookingDate
    && booking.sourceRecord.releasedBookingTime === booking.bookingTime
    && booking.bookingStatus !== "confirmed";
  const mayDelete = (booking: BookingRecord) => booking.sourcePath !== "order" && !booking.paymentReference && !booking.duplicateMerged && ["payment_pending", "pending", "unpaid", "failed"].includes(booking.paymentStatus) && (recordAmounts(booking.sourceRecord).received ?? 0) === 0 && !booking.sourceRecord.payment && !booking.sourceRecord.paymentInitializationStatus && !booking.sourceRecord.paymentConfirmedAt && !booking.sourceRecord.payment_confirmed_at;
  const handleDeleteBooking = async (booking: BookingRecord) => {
    if (!storeId || !mayDelete(booking) || !window.confirm("Permanently delete this unpaid booking? This cannot be undone.")) return;
    setDeletingIds(current => [...current, booking.id]);
    setErrorMessage(null);
    try {
      const refs = [doc(db, "stores", storeId, "integrationBookings", booking.id), doc(db, "integrationBookings", booking.id)];
      await runTransaction(db, async transaction => {
        const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)));
        for (const snapshot of snapshots) {
          if (!snapshot.exists()) continue;
          const data = snapshot.data();
          if (snapshot.ref.path === refs[1].path && data.storeId !== storeId) throw new Error("Booking ownership could not be verified.");
          const status = paymentPresentation(data).state;
          if (!["pending", "unpaid", "failed", "payment_pending"].includes(status) || (recordAmounts(data).received ?? 0) !== 0 || data.paymentReference || data.payment_reference || data.paymentConfirmedAt || data.payment_confirmed_at || data.payment || data.paymentInitializationStatus) throw new Error("Payment history exists or cannot be verified. Cancel the booking instead.");
        }
        snapshots.forEach(snapshot => { if (snapshot.exists()) transaction.delete(snapshot.ref); });
      });
      setBookings(current => current.filter(item => item.id !== booking.id));
      setSuccessMessage("Booking deleted.");
    } catch { setErrorMessage("Unable to safely delete this booking. Open the booking to cancel it instead."); }
    finally { setDeletingIds(current => current.filter(id => id !== booking.id)); }
  };
  const bookingUrl = storeId ? "https://book.sedifex.com/book/~" + encodeURIComponent(storeId) : "";
  const showBookingSetup = !hasFilters && !active.length && !hasMore && Boolean(bookingUrl);
  const openSetupSection = (value: "settings" | "share") => {
    setSection(value);
    sectionNav.current?.querySelector<HTMLButtonElement>(`button[data-booking-section="${value}"]`)?.focus();
  };
  const actions = (b: BookingRecord) => <details className="booking-row-menu"><summary aria-label={"Actions for " + b.serviceName}>⋯</summary><div className="booking-row-menu-items"><Link to={`/bookings/${b.id}`} state={{ returnTo: location.pathname + location.search, returnScroll: window.scrollY }}>View / manage booking</Link>{mayDelete(b) && <button type="button" className="booking-delete-action" disabled={deletingIds.includes(b.id)} onClick={() => void handleDeleteBooking(b)}>Delete booking</button>}</div></details>;
  return (
    <main className="page bookings-page">
      <section className="bookings-board">
        <header className="bookings-page__header">
          <div className="stack gap-2">
            <h1>Bookings</h1>
            <p className="bookings-page__intro">
              Manage appointments and receive bookings online.
            </p>
          </div>
          {section === "bookings" && <div className="bookings-page__header-actions">
            <button type="button" className="btn btn-secondary booking-refresh" disabled={loading} onClick={() => void loadBookings()}><BookingIcon name="refresh" /> {loading ? "Refreshing…" : "Refresh"}</button>
            {canManageNotifications && <Link to={BOOKING_EMAIL_SETTINGS_URL} className="btn btn-secondary">Notification settings</Link>}
            <Link to="/bookings/new" className="button button--primary booking-add">+ Add booking</Link>
          </div>}
        </header>

        <nav ref={sectionNav} className="booking-main-tabs" aria-label="Booking sections">{(["bookings","settings","share"] as const).map(value => <button type="button" key={value} data-booking-section={value} aria-pressed={section === value} onClick={() => setSection(value)}>{value === "bookings" ? "Bookings" : value === "settings" ? "Settings" : "Share link"}</button>)}<Link to="/bookings/new" className="booking-manual-tab">Add booking</Link></nav>
        {section === "settings" && <BookingPublicSettings canManagePaymentVisibility={canManageNotifications} />}
        {section === "share" && <section className="booking-share-panel"><h2>Your booking link</h2><p>Share this link so customers can select a service and book directly.</p><input aria-label="Your booking link" readOnly value={bookingUrl}/><div className="booking-share-actions"><button type="button" className="btn btn-secondary" disabled={!bookingUrl} onClick={async () => { try { await navigator.clipboard.writeText(bookingUrl); setCopyMessage("Link copied."); } catch { setCopyMessage("Select and copy the link manually."); } }}>Copy link</button>{bookingUrl && <><a className="btn btn-secondary" href={bookingUrl} target="_blank" rel="noreferrer">Preview page</a><a className="btn btn-secondary" href={"https://wa.me/?text=" + encodeURIComponent(bookingUrl)} target="_blank" rel="noreferrer">WhatsApp</a></>}</div><p role="status">{copyMessage}</p></section>}
        {section === "bookings" && <>
        <div className="booking-control-summary" aria-label="Summary of loaded bookings">
          {[
            ["Upcoming", summary.upcoming], ["Pending confirmation / review", summary.needsAttention], ["Confirmed", summary.confirmed], ["Unpaid", summary.unpaid],
          ].map(([label, count]) => <div key={label}><span>{label}</span><strong>{loading ? "—" : count}</strong></div>)}
        </div>
        <section className="booking-list-panel" aria-label="Booking list">
        <input className="booking-search" aria-label="Search bookings" placeholder="Search customer, service or reference" value={search} onChange={event => setSearch(event.target.value)} />
        <details className="booking-filter-disclosure"><summary>Filters</summary><div className="booking-control-filters" aria-label="Filter loaded bookings">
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

        </details>
        {hasFilters && <div className="booking-filter-tools"><button type="button" onClick={clearFilters}>Clear filters</button><span>{visible.length} matching loaded bookings</span></div>}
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

        {successMessage ? (
          <p className="form__success">{successMessage}</p>
        ) : null}

        {loading ? (
          <p className="booking-list-message" role="status">Loading bookings…</p>
        ) : errorMessage ? (
          <div className="booking-list-message" role="alert"><p className="form__error">{errorMessage}</p><button type="button" className="btn btn-secondary" onClick={() => void loadBookings()}>Try again</button></div>
        ) : visible.length === 0 ? (
          <div className="empty-state bookings-page__empty">
            <span className="booking-empty-icon"><BookingIcon name="calendar" /></span>
            <h3 className="empty-state__title">
              {hasFilters ? "No matching bookings" : !active.length ? "No bookings yet" : activeTab === "needs_attention" ? "Nothing needs attention" : activeTab === "confirmed" ? "No confirmed bookings yet" : "No bookings yet"}
            </h3>
            <p>{hasFilters ? "Try clearing the filters to see more bookings." : showBookingSetup ? "Set your hours, see what customers will see, then share your booking link." : active.length && activeTab === "needs_attention" ? "Bookings needing review or confirmation will appear here." : "New bookings will appear here when they are created."}</p>
            {showBookingSetup && (
              <ol className="booking-setup-actions" role="list" aria-label="Get your first online booking">
                <li><button type="button" className="button button--primary" onClick={() => openSetupSection("settings")}>Set availability</button></li>
                <li><a className="button button--neutral" href={bookingUrl} target="_blank" rel="noreferrer" aria-label="Preview booking page (opens in a new tab)">Preview booking page</a></li>
                <li><button type="button" className="button button--neutral" onClick={() => openSetupSection("share")}>Share link</button></li>
              </ol>
            )}
            {hasFilters ? <button type="button" className="btn btn-secondary" onClick={clearFilters}>Clear filters</button> : !active.length || activeTab === "all" ? <Link to="/bookings/new" className="btn btn-secondary">+ Add booking</Link> : <button type="button" className="btn btn-secondary" onClick={() => setActiveTab('all')}>View all bookings</button>}
          </div>
        ) : (
          <div className="bookings-table-wrap">
            <table className="table bookings-table">
              <thead>
                <tr>

                  <th>Booking</th>
                  <th>Customer</th>
                  <th>Schedule</th>

                  <th>Payment</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((b) => {
                  return (
                    <tr key={b.id}>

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
                        {b.assignedStaffName && <small>{b.assignedStaffName}</small>}
                      </td>

                      <td>
                        <strong>{formatRecordAmount(bookingAmounts(b).total, bookingAmounts(b).currency)}</strong>
                        <StatusBadge status={b.paymentStatus} kind="payment" />
                        <small>Received: {formatRecordAmount(bookingAmounts(b).received, bookingAmounts(b).currency)} · Balance: {formatRecordAmount(bookingAmounts(b).outstanding, bookingAmounts(b).currency)}</small>
                        
                        <small>{b.paymentMethod || b.paymentCollectionMode || "Method not set"}</small>
                      </td>
                      <td>
                        <StatusBadge status={b.bookingStatus} kind="booking" />
                        {hasAttendanceConfirmation(b.sourceRecord || {}) && <small>Customer attendance confirmed</small>}
                        <small>
                          {timeReleased(b)
                            ? "Paid after hold expired · arrange a time"
                            : b.paymentStatus === "paid" && ["pending", "pending_approval"].includes(b.bookingStatus)
                              ? "Paid · awaiting confirmation" : ""}
                        </small>

                      </td>
                      <td>
                        {actions(b)}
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
                  {timeReleased(b) && <p>Paid after hold expired · arrange a time</p>}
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
                        
                  </div>

                  {actions(b)}
                </article>
              ))}
            </div>
          </div>
        )}
        {hasMore && !errorMessage && (
          <div className="booking-load-more"><button type="button" className="btn btn-secondary" disabled={loading} onClick={() => void loadBookings(true)}>Load older bookings</button></div>
        )}
        </section>
        </>}
      </section>
    </main>
  );
}
