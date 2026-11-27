'use client';

import { useEffect, useState, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import ReceiptScan from '@/components/ReceiptScan';
import SessionAttachments, { type Attachment } from '@/components/SessionAttachments';
import SessionReconcile, { type StoredReceipt } from '@/components/ReconcilePanel';
import SharingFields from '@/components/SharingFields';
import { OWN_NAME_ERROR, partySizeOf, sharingNameErrors } from '@/lib/party';
import { groupDisplayName, personKey, personTotals } from '@/lib/split';
import { parsePriceInput } from '@/lib/priceInput';

interface Session {
  id: string;
  name: string;
  tax_rate: number;
  service_rate: number;
  budget: number | null;
  is_closed: number;
  host_id: string | null;
  event_time: string | null;
  created_at: string;
}

interface Participant {
  id: string;
  session_id: string;
  name: string;
  party_size?: number;
  shared_names?: string | string[] | null;
  isHost?: boolean;
}

interface Order {
  id: string;
  session_id: string;
  participant_id: string;
  item_name: string;
  price: number;
  quantity?: number;
  unit_price?: number | null;
}

type Tab = 'orders' | 'summary';

interface BudgetPopupData {
  name: string;
  total: number;
  budget: number;
  overBy: number;
}

export default function SessionPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();

  const [session, setSession] = useState<Session | null>(null);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [receipts, setReceipts] = useState<StoredReceipt[]>([]);
  const [notFound, setNotFound] = useState(false);

  const [myParticipant, setMyParticipant] = useState<Participant | null>(null);
  const [joinNames, setJoinNames] = useState<string[]>(['']);
  const [joinMode, setJoinMode] = useState<'alone' | 'shared'>('alone');
  const [partySizeInput, setPartySizeInput] = useState('2');
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinError, setJoinError] = useState('');
  // Name already in the session with a different group: continue as it, or add another group.
  const [joinConflict, setJoinConflict] = useState<{ message: string; partySize: number } | null>(null);

  // Edit your own sharing after joining (the host's row is created with the session, so this is
  // how the host switches to sharing a menu).
  const [showShareEdit, setShowShareEdit] = useState(false);
  const [shareMode, setShareMode] = useState<'alone' | 'shared'>('alone');
  const [shareSize, setShareSize] = useState('2');
  const [shareOthers, setShareOthers] = useState<string[]>([]);
  const [shareSaving, setShareSaving] = useState(false);
  const [shareError, setShareError] = useState('');

  const [itemName, setItemName] = useState('');
  const [itemPrice, setItemPrice] = useState('');
  const [itemQty, setItemQty] = useState('1');
  const [addLoading, setAddLoading] = useState(false);
  const [addError, setAddError] = useState('');

  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [editItemName, setEditItemName] = useState('');
  const [editItemPrice, setEditItemPrice] = useState('');
  const [editItemQty, setEditItemQty] = useState('1');
  const [editLoading, setEditLoading] = useState(false);
  const [editError, setEditError] = useState('');

  const [taxInput, setTaxInput] = useState('');
  const [serviceInput, setServiceInput] = useState('');
  const [budgetInput, setBudgetInput] = useState('');
  const [eventTimeInput, setEventTimeInput] = useState('');
  const [ratesSaving, setRatesSaving] = useState(false);
  const [ratesSaved, setRatesSaved] = useState(false);

  const [closeLoading, setCloseLoading] = useState(false);
  const [showCloseConfirm, setShowCloseConfirm] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const [budgetPopup, setBudgetPopup] = useState<BudgetPopupData | null>(null);
  const [kickTarget, setKickTarget] = useState<Participant | null>(null);
  const [kickLoading, setKickLoading] = useState(false);
  const [withdrawLoading, setWithdrawLoading] = useState(false);
  const [showWithdrawConfirm, setShowWithdrawConfirm] = useState(false);

  const [tab, setTab] = useState<Tab>('orders');
  const [copied, setCopied] = useState(false);

  const isHost = !!(myParticipant && session && session.host_id === myParticipant.id);
  const isClosed = !!(session?.is_closed);

  const fetchData = useCallback(async () => {
    const res = await fetch(`/api/sessions/${id}`);
    if (res.status === 404) { setNotFound(true); return; }
    if (!res.ok) return;
    const data = await res.json();
    setSession(data.session);
    setParticipants(data.participants);
    setOrders(data.orders);
    setAttachments(Array.isArray(data.attachments) ? data.attachments : []);
    setReceipts(Array.isArray(data.receipts) ? data.receipts : []);
    setMyParticipant(prev => {
      if (!prev) return prev;
      const updated = data.participants.find((x: Participant) => x.id === prev.id);
      if (!updated) {
        localStorage.removeItem(`participant:${id}`);
        return null;
      }
      const merged = { ...prev, ...updated, party_size: updated.party_size ?? prev.party_size ?? 1 };
      localStorage.setItem(`participant:${id}`, JSON.stringify(merged));
      return merged;
    });
    setTaxInput(String(data.session.tax_rate));
    setServiceInput(String(data.session.service_rate));
    setBudgetInput(data.session.budget != null ? String(data.session.budget) : '');
    setEventTimeInput(data.session.event_time ? toLocalDatetimeInput(data.session.event_time) : '');
  }, [id]);

  useEffect(() => {
    fetchData();
    const interval = setInterval(fetchData, 5000);
    return () => clearInterval(interval);
  }, [fetchData]);

  useEffect(() => {
    const stored = localStorage.getItem(`participant:${id}`);
    if (stored) {
      try { setMyParticipant(JSON.parse(stored)); } catch {}
    }
  }, [id]);

  useEffect(() => {
    const size = joinMode === 'alone' ? 1 : Math.min(50, Math.max(2, parseInt(partySizeInput, 10) || 2));
    setJoinNames(prev => {
      if (prev.length === size) return prev;
      if (prev.length < size) return [...prev, ...Array(size - prev.length).fill('')];
      return prev.slice(0, size);
    });
  }, [joinMode, partySizeInput]);

  function parseSharedNames(p: Participant): string[] {
    if (Array.isArray(p.shared_names)) return p.shared_names.filter(Boolean);
    if (typeof p.shared_names === 'string' && p.shared_names.trim()) {
      try {
        const parsed = JSON.parse(p.shared_names);
        if (Array.isArray(parsed)) return parsed.filter((n): n is string => typeof n === 'string' && !!n.trim());
      } catch { /* ignore */ }
    }
    return p.name ? [p.name] : [];
  }

  function orderQty(o: Order) {
    return Math.max(1, Number(o.quantity ?? 1));
  }

  function orderUnitPrice(o: Order) {
    if (o.unit_price != null && !Number.isNaN(Number(o.unit_price))) return Number(o.unit_price);
    const q = orderQty(o);
    return q > 0 ? o.price / q : o.price;
  }

  function aggregateItems(allOrders: Order[]) {
    const map = new Map<string, { name: string; qty: number }>();
    for (const o of allOrders) {
      const key = o.item_name.trim().toLowerCase();
      if (!key) continue;
      const qty = orderQty(o);
      const existing = map.get(key);
      if (existing) existing.qty += qty;
      else map.set(key, { name: o.item_name.trim(), qty });
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  function toLocalDatetimeInput(iso: string) {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatDateTime(iso: string | null) {
    if (!iso) return null;
    return new Date(iso).toLocaleString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric',
      year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
  }

  function formatCurrency(n: number) {
    return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  async function joinSession(e: React.FormEvent, mode?: 'rejoin' | 'newGroup') {
    e.preventDefault();
    setJoinError('');
    setJoinConflict(null);
    const partySize = joinMode === 'alone' ? 1 : (parseInt(partySizeInput, 10) || 0);
    if (joinMode === 'shared' && (partySize < 2 || partySize > 50)) {
      setJoinError('Enter how many people share the menu (2–50, including you).');
      return;
    }
    const names = joinNames.slice(0, partySize).map(n => n.trim());
    if (names.some(n => !n)) {
      setJoinError(partySize > 1 ? 'Please enter a name for each person.' : 'Please enter your name.');
      return;
    }
    const joinNameError = partySize > 1 ? sharingNameErrors(names[0], names.slice(1)).find(Boolean) : null;
    if (joinNameError) {
      setJoinError(`${joinNameError} Fix the highlighted name so each person is listed once.`);
      return;
    }
    setJoinLoading(true);
    try {
      const res = await fetch(`/api/sessions/${id}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ names, name: names[0], partySize, ...(mode ? { mode } : {}) }),
      });
      const d = await res.json();
      if (res.status === 409 && d.conflict) {
        setJoinConflict({ message: d.error, partySize });
        return;
      }
      if (!res.ok) { setJoinError(d.error || 'Failed to join'); return; }
      const participant = {
        ...d,
        party_size: d.partySize ?? partySize,
        shared_names: d.sharedNames ?? (partySize > 1 ? names : null),
      };
      setMyParticipant(participant);
      localStorage.setItem(`participant:${id}`, JSON.stringify(participant));
      await fetchData();
    } catch { setJoinError('Network error. Try again.'); }
    finally { setJoinLoading(false); }
  }

  function openShareEdit() {
    if (!myParticipant) return;
    const size = Math.max(1, Number(myParticipant.party_size ?? 1));
    const names = parseSharedNames(myParticipant);
    setShareMode(size > 1 ? 'shared' : 'alone');
    setShareSize(String(Math.max(2, size)));
    setShareOthers(size > 1 ? names.slice(1) : []);
    setShareError('');
    setShowShareEdit(true);
  }

  async function saveShareEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!myParticipant) return;
    setShareError('');
    const partySize = partySizeOf(shareMode, shareSize);
    const others = shareOthers.slice(0, partySize - 1).map(n => n.trim());
    if (others.some(n => !n)) { setShareError('Please enter a name for each person.'); return; }
    const shareNameError = sharingNameErrors(myParticipant.name, others).find(Boolean);
    if (shareNameError) { setShareError(`${shareNameError} Fix the highlighted name so each person is listed once.`); return; }
    setShareSaving(true);
    try {
      const res = await fetch(`/api/sessions/${id}/participants/${myParticipant.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requesterId: myParticipant.id, partySize, names: [myParticipant.name, ...others] }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setShareError(d.error || 'Could not save.'); return; }
      const updated = {
        ...myParticipant,
        party_size: d.partySize ?? partySize,
        shared_names: (d.partySize ?? partySize) > 1 ? d.sharedNames : null,
      };
      setMyParticipant(updated);
      localStorage.setItem(`participant:${id}`, JSON.stringify(updated));
      setShowShareEdit(false);
      await fetchData();
    } catch { setShareError('Network error. Try again.'); }
    finally { setShareSaving(false); }
  }

  async function addOrder(e: React.FormEvent) {
    e.preventDefault();
    setAddError('');
    if (!itemName.trim()) { setAddError('Enter item name.'); return; }
    const price = parsePriceInput(itemPrice);
    if (price === null) { setAddError('Enter a valid price per item.'); return; }
    const quantity = parseInt(itemQty, 10);
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > 999) {
      setAddError('Quantity must be between 1 and 999.');
      return;
    }
    setAddLoading(true);
    try {
      const res = await fetch(`/api/sessions/${id}/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ participantId: myParticipant!.id, itemName: itemName.trim(), price, quantity }),
      });
      const d = await res.json();
      if (!res.ok) { setAddError(d.error || 'Failed to add'); return; }
      setItemName(''); setItemPrice(''); setItemQty('1');
      await fetchData();
    } catch { setAddError('Network error. Try again.'); }
    finally { setAddLoading(false); }
  }

  async function deleteOrder(orderId: string) {
    await fetch(`/api/sessions/${id}/orders/${orderId}`, { method: 'DELETE' });
    await fetchData();
  }

  function startEditOrder(o: Order) {
    setEditingOrderId(o.id);
    setEditItemName(o.item_name);
    setEditItemPrice(String(orderUnitPrice(o)));
    setEditItemQty(String(orderQty(o)));
    setEditError('');
  }

  function cancelEditOrder() {
    setEditingOrderId(null);
    setEditItemName('');
    setEditItemPrice('');
    setEditItemQty('1');
    setEditError('');
  }

  async function saveEditOrder(e: React.FormEvent) {
    e.preventDefault();
    if (!editingOrderId) return;
    setEditError('');
    if (!editItemName.trim()) { setEditError('Enter item name.'); return; }
    const price = parsePriceInput(editItemPrice);
    if (price === null) { setEditError('Enter a valid price per item.'); return; }
    const quantity = parseInt(editItemQty, 10);
    if (!Number.isFinite(quantity) || quantity < 1 || quantity > 999) {
      setEditError('Quantity must be between 1 and 999.');
      return;
    }
    setEditLoading(true);
    try {
      const res = await fetch(`/api/sessions/${id}/orders/${editingOrderId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemName: editItemName.trim(),
          price,
          quantity,
          requesterId: myParticipant?.id,
        }),
      });
      const d = await res.json();
      if (!res.ok) { setEditError(d.error || 'Failed to update'); return; }
      cancelEditOrder();
      await fetchData();
    } catch { setEditError('Network error. Try again.'); }
    finally { setEditLoading(false); }
  }

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    setRatesSaving(true);
    setRatesSaved(false);
    await fetch(`/api/sessions/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taxRate: parseFloat(taxInput) || 0,
        serviceRate: parseFloat(serviceInput) || 0,
        budget: budgetInput.trim() === '' ? null : parseFloat(budgetInput) || null,
        eventTime: eventTimeInput || null,
        requesterId: myParticipant?.id,
      }),
    });
    await fetchData();
    setRatesSaving(false);
    setRatesSaved(true);
    setTimeout(() => setRatesSaved(false), 2500);
  }

  async function toggleClose() {
    setCloseLoading(true);
    setShowCloseConfirm(false);
    await fetch(`/api/sessions/${id}/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requesterId: myParticipant!.id }),
    });
    await fetchData();
    setCloseLoading(false);
  }

  async function deleteSession() {
    setDeleteLoading(true);
    setShowDeleteConfirm(false);
    const res = await fetch(`/api/sessions/${id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requesterId: myParticipant!.id }),
    });
    if (res.ok) {
      localStorage.removeItem(`participant:${id}`);
      router.push('/events');
    }
    setDeleteLoading(false);
  }

  async function kickParticipant(p: Participant, ban: boolean) {
    setKickLoading(true);
    setKickTarget(null);
    await fetch(`/api/sessions/${id}/participants/${p.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requesterId: myParticipant!.id, ban }),
    });
    await fetchData();
    setKickLoading(false);
  }

  async function withdrawSelf() {
    setWithdrawLoading(true);
    setShowWithdrawConfirm(false);
    const res = await fetch(`/api/sessions/${id}/participants/${myParticipant!.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requesterId: myParticipant!.id }),
    });
    if (res.ok) {
      localStorage.removeItem(`participant:${id}`);
      setMyParticipant(null);
    }
    await fetchData();
    setWithdrawLoading(false);
  }

  function copyLink() {
    navigator.clipboard.writeText(window.location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  // Calculations
  const taxRate = session?.tax_rate ?? 0;
  const serviceRate = session?.service_rate ?? 0;
  const feeMultiplier = 1 + taxRate / 100 + serviceRate / 100;
  const budget = session?.budget ?? null;

  const perPerson = participants.map(p => {
    const partySize = Math.max(1, Number(p.party_size ?? 1));
    const pOrders = orders.filter(o => o.participant_id === p.id);
    const menuSubtotal = pOrders.reduce((s, o) => s + o.price, 0);
    const menuTotal = menuSubtotal * feeMultiplier;
    // Shared menu: split cost across the party; budget scales with party size
    const subtotal = menuSubtotal / partySize;
    const taxAmt = subtotal * (taxRate / 100);
    const serviceAmt = subtotal * (serviceRate / 100);
    const total = menuTotal / partySize;
    const perPersonBudget = budget;
    const effectiveBudget = perPersonBudget !== null ? perPersonBudget * partySize : null;
    const overBudget = perPersonBudget !== null && total > perPersonBudget;
    const overAmount = overBudget && perPersonBudget !== null ? total - perPersonBudget : 0;
    const budgetDelta = perPersonBudget !== null ? perPersonBudget - total : 0;
    return {
      participant: p,
      orders: pOrders,
      partySize,
      menuSubtotal,
      menuTotal,
      subtotal,
      taxAmt,
      serviceAmt,
      total,
      effectiveBudget,
      perPersonBudget,
      overBudget,
      overAmount,
      budgetDelta,
    };
  });

  const maxOverAmount = Math.max(0, ...perPerson.map(p => p.overAmount));
  const hasHighestOverBadge = (overBudget: boolean, overAmount: number) =>
    overBudget && maxOverAmount > 0 && overAmount === maxOverAmount;

  const aggregatedItems = aggregateItems(orders);
  const grandSubtotal = orders.reduce((s, o) => s + o.price, 0);
  const grandTotal = grandSubtotal * feeMultiplier;
  const grandTax = grandSubtotal * (taxRate / 100);
  const grandService = grandSubtotal * (serviceRate / 100);

  // Per person across sharing groups: one person can be listed in several groups.
  const anySharing = perPerson.some(p => p.partySize > 1);
  const people = personTotals(perPerson.map(p => ({
    id: p.participant.id,
    name: p.participant.name,
    partySize: p.partySize,
    sharedNames: parseSharedNames(p.participant),
    subtotal: p.menuSubtotal,
    total: p.menuTotal,
  })));
  const myKey = myParticipant ? personKey(myParticipant.name) : null;
  const joinNameErrors = sharingNameErrors(joinNames[0] ?? '', joinNames.slice(1));

  // Bill Summary: show the current viewer's bill first when multiple people joined
  const summaryPeople = [...perPerson].sort((a, b) => {
    if (!myParticipant) return 0;
    if (a.participant.id === myParticipant.id) return -1;
    if (b.participant.id === myParticipant.id) return 1;
    return 0;
  });

  if (notFound) {
    return (
      <main className="min-h-screen flex items-center justify-center px-4">
        <div className="text-center">
          <div className="text-6xl mb-4">🍽️</div>
          <h1 className="text-2xl font-bold text-gray-800 mb-2">Session Not Found</h1>
          <p className="text-gray-500 mb-6">This link may be invalid or has been deleted.</p>
          <a href="/" className="bg-orange-500 text-white px-6 py-3 rounded-xl font-semibold hover:bg-orange-600 transition">
            Create a New Session
          </a>
        </div>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="min-h-screen flex items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <div className="w-10 h-10 border-4 border-orange-400 border-t-transparent rounded-full animate-spin" />
          <p className="text-gray-500">Loading session...</p>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen px-4 py-8">
      <div className="max-w-2xl mx-auto space-y-6">

        {/* Header */}
        <div className={`bg-white rounded-3xl shadow-lg p-6 border ${isClosed ? 'border-red-200' : 'border-orange-100'}`}>
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <div className="flex items-center gap-2 mb-1 flex-wrap">
                <span className="text-2xl">🍽️</span>
                <a href="/" className="text-sm text-orange-500 hover:underline font-medium">FoodSplit</a>
                <span className="text-gray-300">·</span>
                <Link href="/events" className="text-sm text-gray-400 hover:text-orange-500 hover:underline transition">All Events</Link>
                {isClosed && <span className="bg-red-100 text-red-600 text-xs font-semibold px-2.5 py-1 rounded-full">🔒 Closed</span>}
              </div>
              <h1 className="text-2xl font-bold text-gray-900">{session.name}</h1>
              {session.event_time && (
                <p className="text-sm text-orange-500 font-medium mt-0.5 flex items-center gap-1">
                  <span>📅</span><span>{formatDateTime(session.event_time)}</span>
                </p>
              )}
              <p className="text-sm text-gray-400 mt-1">
                {participants.length} {participants.length === 1 ? 'person' : 'people'} joined
                {budget !== null && <span className="ml-2">· Budget: <span className="text-orange-500 font-medium">{formatCurrency(budget)}/person</span></span>}
              </p>
            </div>
            <div className="flex gap-2 flex-wrap">
              {!isClosed && (
                <button onClick={copyLink} className="flex items-center gap-2 bg-orange-50 hover:bg-orange-100 text-orange-600 font-semibold px-4 py-2 rounded-xl transition text-sm border border-orange-200">
                  {copied ? '✓ Copied!' : '🔗 Share Link'}
                </button>
              )}
              {isHost && (
                <>
                  <button
                    onClick={() => setShowCloseConfirm(true)}
                    disabled={closeLoading}
                    className={`flex items-center gap-2 font-semibold px-4 py-2 rounded-xl transition text-sm border ${isClosed ? 'bg-green-50 text-green-600 border-green-200 hover:bg-green-100' : 'bg-red-50 text-red-600 border-red-200 hover:bg-red-100'}`}
                  >
                    {closeLoading ? '...' : isClosed ? '🔓 Reopen' : '🔒 Close'}
                  </button>
                  <button
                    onClick={() => setShowDeleteConfirm(true)}
                    disabled={deleteLoading}
                    className="flex items-center gap-2 bg-gray-100 hover:bg-red-50 text-gray-500 hover:text-red-600 font-semibold px-4 py-2 rounded-xl transition text-sm border border-gray-200 hover:border-red-200"
                  >
                    🗑️ Delete
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Closed banner */}
        {isClosed && (
          <div className="bg-red-50 border border-red-200 rounded-2xl px-5 py-4 flex items-center gap-3">
            <span className="text-2xl">🔒</span>
            <div>
              <p className="font-semibold text-red-700">This session is closed</p>
              <p className="text-sm text-red-500">No new orders can be added.</p>
            </div>
          </div>
        )}

        {/* Identity */}
        {!myParticipant ? (
          <div className="bg-white rounded-3xl shadow-lg p-6 border border-orange-100">
            <h2 className="text-lg font-semibold text-gray-800 mb-4">
              {isClosed ? 'View this session' : 'Join this session'}
            </h2>
            <form onSubmit={joinSession} className="space-y-4">
              {!isClosed && (
                <div className="space-y-3">
                  <p className="text-sm font-medium text-gray-600">Are you ordering alone or sharing a menu?</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button type="button" onClick={() => setJoinMode('alone')}
                      className={`px-3 py-3 rounded-xl border text-sm font-semibold transition ${joinMode === 'alone' ? 'bg-orange-50 border-orange-400 text-orange-700' : 'bg-white border-gray-200 text-gray-600 hover:border-orange-200'}`}>
                      🧍 On my own
                    </button>
                    <button type="button" onClick={() => setJoinMode('shared')}
                      className={`px-3 py-3 rounded-xl border text-sm font-semibold transition ${joinMode === 'shared' ? 'bg-orange-50 border-orange-400 text-orange-700' : 'bg-white border-gray-200 text-gray-600 hover:border-orange-200'}`}>
                      👥 Sharing a menu
                    </button>
                  </div>
                  {joinMode === 'shared' && (
                    <div>
                      <label className="block text-sm text-gray-600 mb-1.5">
                        How many people share this menu? <span className="text-gray-400">(including you)</span>
                      </label>
                      <input type="number" min={2} max={50} value={partySizeInput} onChange={e => setPartySizeInput(e.target.value)}
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-900" />
                      {budget !== null && (
                        <p className="text-xs text-orange-600 mt-2">
                          Budget for this shared menu: {formatCurrency(budget * Math.max(2, parseInt(partySizeInput, 10) || 2))}
                          <span className="text-gray-400"> ({formatCurrency(budget)} × {Math.max(2, parseInt(partySizeInput, 10) || 2)} people)</span>
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2">
                <p className="text-sm font-medium text-gray-600">
                  {joinMode === 'shared' ? 'Names of everyone sharing this menu' : 'Your name'}
                </p>
                {joinNames.map((name, idx) => {
                  const nameErr = idx > 0 && joinMode === 'shared' ? joinNameErrors[idx - 1] : null;
                  return (
                    <div key={idx}>
                      <input
                        type="text"
                        value={name}
                        onChange={e => setJoinNames(prev => prev.map((n, i) => (i === idx ? e.target.value : n)))}
                        placeholder={joinMode === 'shared' ? (idx === 0 ? 'Your name' : `Person ${idx + 1} name`) : 'Your name'}
                        aria-invalid={!!nameErr}
                        className={`w-full px-4 py-3 rounded-xl border focus:outline-none focus:ring-2 text-gray-900 placeholder-gray-400 ${nameErr ? 'border-red-400 focus:ring-red-300' : 'border-gray-200 focus:ring-orange-400'}`}
                      />
                      {nameErr && (
                        <p className="text-xs text-red-600 mt-1">
                          {nameErr === OWN_NAME_ERROR ? `That's you (same as the first name), you're already counted. Enter someone else here.` : `${nameErr} Each person goes in once.`}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              <button type="submit" disabled={joinLoading}
                className="w-full bg-orange-500 hover:bg-orange-600 disabled:bg-orange-300 text-white font-semibold px-6 py-3 rounded-xl transition">
                {joinLoading ? '...' : isClosed ? 'View' : 'Join'}
              </button>
            </form>
            {joinError && <p className="text-red-500 text-sm mt-2">{joinError}</p>}
            {joinConflict && (
              <div className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2">
                <p className="text-sm text-amber-800">{joinConflict.message}</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <button type="button" disabled={joinLoading} onClick={e => joinSession(e, 'rejoin')}
                    className="px-3 py-2.5 rounded-xl border border-amber-300 bg-white text-sm font-medium text-amber-800">
                    Continue as that
                  </button>
                  {joinConflict.partySize > 1 && (
                    <button type="button" disabled={joinLoading} onClick={e => joinSession(e, 'newGroup')}
                      className="px-3 py-2.5 rounded-xl bg-orange-500 text-white text-sm font-semibold">
                      ➕ Add as another sharing group
                    </button>
                  )}
                </div>
                <p className="text-xs text-amber-700">
                  Someone can be in more than one sharing group; the Bill Summary adds up their share from each group.
                </p>
              </div>
            )}
          </div>
        ) : (
          <div className={`rounded-3xl p-4 border ${isHost ? 'bg-amber-50 border-amber-200' : 'bg-orange-50 border-orange-200'}`}>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className={`w-10 h-10 rounded-full flex items-center justify-center text-white font-bold text-lg ${isHost ? 'bg-amber-500' : 'bg-orange-500'}`}>
                {myParticipant.name[0].toUpperCase()}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <p className="font-semibold text-gray-800">{myParticipant.name}</p>
                  {isHost && <span className="text-xs bg-amber-200 text-amber-800 px-2 py-0.5 rounded-full font-medium">👑 Host</span>}
                </div>
                <p className="text-sm text-gray-500">
                  {isHost ? 'You created this session' : "You're in this session"}
                  {(myParticipant.party_size ?? 1) > 1
                    ? ` · Sharing menu with ${groupDisplayName(myParticipant.name, Number(myParticipant.party_size ?? 1), parseSharedNames(myParticipant))}`
                    : ' · Ordering alone'}
                </p>
              </div>
            </div>
            {myParticipant && !isClosed && (
              <div className="flex flex-col sm:flex-row gap-2 shrink-0">
                <button type="button" onClick={() => (showShareEdit ? setShowShareEdit(false) : openShareEdit())}
                  className="text-sm text-orange-600 hover:text-orange-700 font-medium border border-orange-200 hover:bg-orange-100 px-3 py-1.5 rounded-xl transition">
                  👥 Sharing
                </button>
                <button onClick={() => setShowWithdrawConfirm(true)} disabled={withdrawLoading}
                  className="text-sm text-red-500 hover:text-red-700 font-medium border border-red-200 hover:bg-red-50 px-3 py-1.5 rounded-xl transition">
                  Leave
                </button>
              </div>
            )}
          </div>
          {showShareEdit && !isClosed && (
            <form onSubmit={saveShareEdit} className="mt-4 pt-4 border-t border-orange-200 space-y-3">
              <SharingFields
                mode={shareMode}
                setMode={setShareMode}
                sizeInput={shareSize}
                setSizeInput={setShareSize}
                otherNames={shareOthers}
                setOtherNames={setShareOthers}
                ownName={myParticipant.name}
                budget={budget}
                formatCurrency={formatCurrency}
              />
              <div className="grid grid-cols-2 gap-2">
                <button type="button" onClick={() => setShowShareEdit(false)}
                  className="px-4 py-2.5 rounded-xl border border-gray-200 bg-white text-sm text-gray-600">
                  Cancel
                </button>
                <button type="submit" disabled={shareSaving}
                  className="px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:bg-orange-300 text-white text-sm font-semibold">
                  {shareSaving ? 'Saving…' : 'Save'}
                </button>
              </div>
              {shareError && <p className="text-red-500 text-sm">{shareError}</p>}
            </form>
          )}
          </div>
        )}

        {/* Tabs */}
        <div className="flex bg-gray-100 rounded-2xl p-1 gap-1">
          {(['orders', 'summary'] as Tab[]).map(t => (
            <button key={t} onClick={() => setTab(t)}
              className={`flex-1 py-2.5 rounded-xl font-semibold text-sm transition ${tab === t ? 'bg-white shadow text-orange-600' : 'text-gray-500 hover:text-gray-700'}`}>
              {t === 'orders' ? '📋 Orders' : '💰 Bill Summary'}
            </button>
          ))}
        </div>

        {/* ORDERS TAB */}
        {tab === 'orders' && (
          <>
            {myParticipant && !isClosed && (
              <div className="bg-white rounded-3xl shadow-lg p-6 border border-orange-100">
                <h2 className="text-lg font-semibold text-gray-800 mb-4">Add your order</h2>
                <form onSubmit={addOrder} className="space-y-3">
                  <input type="text" value={itemName} onChange={e => setItemName(e.target.value)} placeholder="Item name (e.g. Nasi Goreng)"
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-900 placeholder-gray-400" />
                  <div className="grid grid-cols-[minmax(0,1fr)_4.5rem] gap-2">
                    <input type="text" inputMode="decimal" autoComplete="off" value={itemPrice} onChange={e => setItemPrice(e.target.value)} placeholder="Price/item"
                      className="min-w-0 px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-900 placeholder-gray-400" />
                    <input type="number" value={itemQty} onChange={e => setItemQty(e.target.value)} placeholder="Qty" min="1" max="999" step="1"
                      className="w-full px-2 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-900 placeholder-gray-400 text-center" title="Number of items" />
                  </div>
                  <button type="submit" disabled={addLoading}
                    className="w-full bg-orange-500 hover:bg-orange-600 disabled:bg-orange-300 text-white font-semibold px-6 py-3 rounded-xl transition">
                    {addLoading ? '...' : '+ Add'}
                  </button>
                  {(() => {
                    const unit = parsePriceInput(itemPrice);
                    const qty = parseInt(itemQty, 10) || 1;
                    if (unit !== null && qty >= 1) {
                      return (
                        <p className="text-xs text-gray-500">
                          Line total: <span className="font-semibold text-orange-600">{formatCurrency(unit * qty)}</span>
                          {qty > 1 ? ` (${formatCurrency(unit)} × ${qty})` : ''}
                        </p>
                      );
                    }
                    return null;
                  })()}
                  {addError && <p className="text-red-500 text-sm">{addError}</p>}
                </form>
              </div>
            )}

            {myParticipant && !isClosed && (
              <ReceiptScan
                sessionId={id}
                requesterId={myParticipant.id}
                participants={participants}
                formatCurrency={formatCurrency}
                taxRate={taxRate}
                serviceRate={serviceRate}
                onSaved={fetchData}
              />
            )}

            {myParticipant && (
              <SessionAttachments
                sessionId={id}
                requesterId={myParticipant.id}
                isHost={isHost}
                isClosed={isClosed}
                attachments={attachments}
                onChanged={fetchData}
              />
            )}

            {receipts.length > 0 && (
              <SessionReconcile
                sessionId={id}
                requesterId={myParticipant?.id ?? null}
                isHost={isHost}
                receipts={receipts}
                orders={orders}
                taxRate={taxRate}
                serviceRate={serviceRate}
                formatCurrency={formatCurrency}
                onChanged={fetchData}
              />
            )}

            {isHost && aggregatedItems.length > 0 && (
              <div className="bg-white rounded-3xl shadow-lg p-6 border border-amber-100">
                <div className="flex items-center gap-2 mb-4">
                  <span className="text-lg">📦</span>
                  <h2 className="text-lg font-semibold text-gray-800">Total items ordered</h2>
                </div>
                <div className="space-y-2">
                  {aggregatedItems.map(item => (
                    <div key={item.name.toLowerCase()} className="flex items-center justify-between bg-amber-50 rounded-xl px-4 py-2.5">
                      <span className="text-gray-800 font-medium">{item.qty} {item.name}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {participants.length === 0 ? (
              <div className="bg-white rounded-3xl shadow p-8 text-center text-gray-400 border border-gray-100">
                <p className="text-4xl mb-3">🪑</p>
                <p>No one has joined yet. Share the link!</p>
              </div>
            ) : (
              perPerson.map(({ participant: p, orders: pOrders, partySize, menuTotal, subtotal, taxAmt, serviceAmt, total, effectiveBudget, perPersonBudget, overBudget, overAmount, budgetDelta }) => {
                const isMe = myParticipant?.id === p.id;
                const pIsHost = session.host_id === p.id;
                const hasFees = taxRate > 0 || serviceRate > 0;
                const sharedNames = parseSharedNames(p);
                const displayName = groupDisplayName(p.name, partySize, sharedNames);
                const isHighestOver = hasHighestOverBadge(overBudget, overAmount);

                return (
                  <div key={p.id} className={`bg-white rounded-3xl shadow-lg border p-6 ${isHighestOver ? 'border-red-400 ring-2 ring-red-100' : isMe ? 'border-orange-300' : 'border-gray-100'}`}>
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-3">
                        <div className={`w-9 h-9 rounded-full flex items-center justify-center text-white font-bold ${pIsHost ? 'bg-amber-500' : isMe ? 'bg-orange-500' : 'bg-gray-400'}`}>
                          {p.name[0].toUpperCase()}
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-gray-800">{displayName}</span>
                            {pIsHost && <span className="text-xs bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">👑 Host</span>}
                            {isMe && <span className="text-xs bg-orange-100 text-orange-600 px-2 py-0.5 rounded-full">You</span>}
                            {partySize > 1 && <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">👥 ×{partySize}</span>}
                            {isHighestOver && (
                              <span className="text-xs bg-red-600 text-white px-2 py-0.5 rounded-full font-semibold animate-pulse">
                                🔥 Highest over budget
                              </span>
                            )}
                          </div>
                          {partySize > 1 && sharedNames.length > 1 && (
                            <p className="text-xs text-gray-400 mt-0.5">Sharing one menu</p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {budget !== null && perPersonBudget !== null && (
                          <button
                            onClick={() => setBudgetPopup({ name: p.name, total, budget: perPersonBudget, overBy: total - perPersonBudget })}
                            className={`text-xs font-semibold px-3 py-1.5 rounded-xl border transition ${overBudget ? 'bg-red-50 text-red-600 border-red-200 hover:bg-red-100' : 'bg-green-50 text-green-700 border-green-200 hover:bg-green-100'}`}
                          >
                            {overBudget ? '⚠️' : '✅'} Budget
                          </button>
                        )}
                        {isHost && !pIsHost && (
                          <button onClick={() => setKickTarget(p)} className="text-xs text-gray-400 hover:text-red-500 border border-gray-200 hover:border-red-200 px-2 py-1.5 rounded-xl transition">
                            Kick
                          </button>
                        )}
                      </div>
                    </div>

                    {pOrders.length === 0 ? (
                      <p className="text-sm text-gray-400 italic">No orders yet.</p>
                    ) : (
                      <>
                        <div className="space-y-2 mb-3">
                          {pOrders.map(o => (
                            <div key={o.id} className="bg-gray-50 rounded-xl px-4 py-2.5">
                              {editingOrderId === o.id && isMe ? (
                                <form onSubmit={saveEditOrder} className="space-y-2">
                                  <input type="text" value={editItemName} onChange={e => setEditItemName(e.target.value)}
                                    className="w-full px-3 py-2 rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-sm text-gray-900" />
                                  <div className="flex gap-2">
                                    <input type="text" inputMode="decimal" autoComplete="off" value={editItemPrice} onChange={e => setEditItemPrice(e.target.value)} placeholder="Price/item"
                                      className="flex-1 px-3 py-2 rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-sm text-gray-900" />
                                    <input type="number" value={editItemQty} onChange={e => setEditItemQty(e.target.value)} min="1" max="999" step="1" title="Qty"
                                      className="w-16 px-2 py-2 rounded-lg border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-sm text-gray-900 text-center" />
                                    <button type="submit" disabled={editLoading} className="bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold px-3 py-2 rounded-lg">{editLoading ? '...' : 'Save'}</button>
                                    <button type="button" onClick={cancelEditOrder} className="text-xs text-gray-500 px-2">Cancel</button>
                                  </div>
                                  {editError && <p className="text-red-500 text-xs">{editError}</p>}
                                </form>
                              ) : (
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-gray-700 text-sm">
                                    {o.item_name}
                                    {orderQty(o) > 1 && (
                                      <span className="text-gray-400 ml-1">×{orderQty(o)}</span>
                                    )}
                                  </span>
                                  <div className="flex items-center gap-2 shrink-0">
                                    <span className="text-gray-800 font-medium text-sm">{formatCurrency(o.price)}</span>
                                    {isMe && !isClosed && (
                                      <>
                                        <button onClick={() => startEditOrder(o)} className="text-orange-500 hover:text-orange-700 transition text-xs font-semibold">Edit</button>
                                        <button onClick={() => deleteOrder(o.id)} className="text-red-400 hover:text-red-600 transition text-xs">✕</button>
                                      </>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>

                        {/* Per-person totals breakdown */}
                        <div className={`rounded-xl px-4 py-3 space-y-1 text-sm ${overBudget && budget !== null ? 'bg-red-50' : 'bg-orange-50'}`}>
                          {partySize > 1 && (
                            <div className="flex justify-between text-xs text-orange-700 font-medium pb-1">
                              <span>Shared menu ({partySize} people)</span>
                              <span>Menu total {formatCurrency(menuTotal)}</span>
                            </div>
                          )}
                          <div className="flex justify-between text-gray-600">
                            <span>{partySize > 1 ? 'Your share (subtotal)' : 'Subtotal'}</span>
                            <span>{formatCurrency(subtotal)}</span>
                          </div>
                          {hasFees && taxRate > 0 && (
                            <div className="flex justify-between text-gray-500">
                              <span>Tax ({taxRate}%)</span>
                              <span>+{formatCurrency(taxAmt)}</span>
                            </div>
                          )}
                          {hasFees && serviceRate > 0 && (
                            <div className="flex justify-between text-gray-500">
                              <span>Service ({serviceRate}%)</span>
                              <span>+{formatCurrency(serviceAmt)}</span>
                            </div>
                          )}
                          <div className={`flex justify-between font-bold pt-1 border-t border-orange-100 ${overBudget && budget !== null ? 'text-red-600 border-red-200' : 'text-orange-600'}`}>
                            <span>{partySize > 1 ? 'You pay' : 'Total to pay'}</span>
                            <span>{formatCurrency(total)}</span>
                          </div>
                          {budget !== null && perPersonBudget !== null && (
                            <div className={`flex justify-between text-xs font-medium ${overBudget ? 'text-red-500' : 'text-green-600'}`}>
                              <span>{overBudget ? '⚠️ Over budget by' : '✅ Under budget by'}</span>
                              <span>{formatCurrency(Math.abs(budgetDelta))}</span>
                            </div>
                          )}
                          {budget !== null && partySize > 1 && (
                            <div className="flex justify-between text-xs text-gray-500">
                              <span>Shared budget limit</span>
                              <span>{formatCurrency(effectiveBudget!)} ({formatCurrency(budget)} × {partySize})</span>
                            </div>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })
            )}
          </>
        )}

        {/* SUMMARY TAB */}
        {tab === 'summary' && (
          <>
            {isHost && (
              <div className="bg-white rounded-3xl shadow-lg p-6 border border-amber-100">
                <div className="flex items-center gap-2 mb-4">
                  <span className="text-lg">👑</span>
                  <h2 className="text-lg font-semibold text-gray-800">Host Settings</h2>
                </div>
                <form onSubmit={saveSettings} className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-600 mb-1.5">Event date & time</label>
                    <input type="datetime-local" value={eventTimeInput} onChange={e => setEventTimeInput(e.target.value)}
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-900" />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-600 mb-1.5">Tax (%)</label>
                      <input type="number" value={taxInput} onChange={e => setTaxInput(e.target.value)} min="0" max="100" step="0.1"
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-900" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-600 mb-1.5">Service charge (%)</label>
                      <input type="number" value={serviceInput} onChange={e => setServiceInput(e.target.value)} min="0" max="100" step="0.1"
                        className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-900" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-600 mb-1.5">Budget per person <span className="text-gray-400 font-normal">(leave empty for no limit)</span></label>
                    <input type="number" value={budgetInput} onChange={e => setBudgetInput(e.target.value)} placeholder="e.g. 150000" min="0" step="0.01"
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-900 placeholder-gray-400" />
                  </div>
                  <button type="submit" disabled={ratesSaving}
                    className="w-full bg-amber-500 hover:bg-amber-600 disabled:bg-amber-300 text-white font-semibold py-3 rounded-xl transition">
                    {ratesSaving ? 'Saving...' : ratesSaved ? '✓ Saved!' : 'Save Settings'}
                  </button>
                </form>
              </div>
            )}

            {receipts.length > 0 && (
              <SessionReconcile
                sessionId={id}
                requesterId={myParticipant?.id ?? null}
                isHost={isHost}
                receipts={receipts}
                orders={orders}
                taxRate={taxRate}
                serviceRate={serviceRate}
                formatCurrency={formatCurrency}
                onChanged={fetchData}
              />
            )}

            {/* Grand totals */}
            <div className="bg-white rounded-3xl shadow-lg p-6 border border-orange-100">
              <h2 className="text-lg font-semibold text-gray-800 mb-5">Bill Summary</h2>
              {orders.length === 0 ? (
                <p className="text-gray-400 text-center py-6">No orders yet.</p>
              ) : (
                <>
                  <div className="space-y-3 mb-6">
                    {summaryPeople.map(({ participant, orders: pOrders, partySize, menuTotal, subtotal, taxAmt, serviceAmt, total, effectiveBudget, perPersonBudget, overBudget, overAmount, budgetDelta }) => {
                      const pIsHost = session.host_id === participant.id;
                      const hasFees = taxRate > 0 || serviceRate > 0;
                      const sharedNames = parseSharedNames(participant);
                      const displayName = groupDisplayName(participant.name, partySize, sharedNames);
                      const isHighestOver = hasHighestOverBadge(overBudget, overAmount);
                      return (
                        <div key={participant.id} className={`rounded-2xl p-4 ${isHighestOver ? 'bg-red-100 ring-2 ring-red-300' : overBudget && budget !== null ? 'bg-red-50' : 'bg-gray-50'}`}>
                          <div className="flex justify-between items-center mb-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <div className={`w-8 h-8 rounded-full flex items-center justify-center text-white text-sm font-bold ${pIsHost ? 'bg-amber-500' : 'bg-orange-400'}`}>
                                {participant.name[0].toUpperCase()}
                              </div>
                              <span className="font-semibold text-gray-800">{displayName}</span>
                              {pIsHost && <span className="text-xs bg-amber-100 text-amber-700 px-2 py-0.5 rounded-full">👑</span>}
                              {myParticipant?.id === participant.id && <span className="text-xs bg-orange-100 text-orange-600 px-2 py-0.5 rounded-full">You</span>}
                              {partySize > 1 && <span className="text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">👥 ×{partySize}</span>}
                              {isHighestOver && (
                                <span className="text-xs bg-red-600 text-white px-2 py-0.5 rounded-full font-semibold animate-pulse">
                                  🔥 Highest over budget
                                </span>
                              )}
                            </div>
                            <div className="text-right">
                              <p className={`font-bold ${overBudget && budget !== null ? 'text-red-600' : 'text-orange-600'}`}>{formatCurrency(total)}</p>
                              <p className="text-xs text-gray-400">{partySize > 1 ? `share of ${formatCurrency(menuTotal)}` : hasFees ? `subtotal: ${formatCurrency(subtotal)}` : ''}</p>
                            </div>
                          </div>
                          <div className="space-y-1">
                            {pOrders.map(o => (
                              <div key={o.id} className="flex justify-between text-sm text-gray-600">
                                <span>{o.item_name}{orderQty(o) > 1 ? ` ×${orderQty(o)}` : ''}</span>
                                <span>{formatCurrency(o.price)}</span>
                              </div>
                            ))}
                          </div>
                          {hasFees && (
                            <div className="mt-2 pt-2 border-t border-gray-200 space-y-0.5 text-xs text-gray-500">
                              {taxRate > 0 && <div className="flex justify-between"><span>Tax ({taxRate}%)</span><span>+{formatCurrency(taxAmt)}</span></div>}
                              {serviceRate > 0 && <div className="flex justify-between"><span>Service ({serviceRate}%)</span><span>+{formatCurrency(serviceAmt)}</span></div>}
                            </div>
                          )}
                          {budget !== null && perPersonBudget !== null && (
                            <div className={`mt-1 text-xs font-medium ${overBudget ? 'text-red-500' : 'text-green-600'}`}>
                              {overBudget
                                ? `⚠️ Over budget by ${formatCurrency(Math.abs(budgetDelta))} (you pay ${formatCurrency(total)}, limit ${formatCurrency(perPersonBudget)})`
                                : `✅ Under budget by ${formatCurrency(Math.abs(budgetDelta))} (you pay ${formatCurrency(total)}, limit ${formatCurrency(perPersonBudget)})`}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {anySharing && people.length > 0 && (
                    <div className="mb-6">
                      <h3 className="text-sm font-semibold text-gray-700 mb-1">Per person</h3>
                      <p className="text-xs text-gray-400 mb-2">Each person&apos;s share from every group they&apos;re in. These add up to the grand total.</p>
                      <ul className="divide-y divide-gray-100 rounded-2xl border border-gray-100">
                        {people.map(person => {
                          const over = budget !== null && person.total > budget + 0.005;
                          return (
                            <li key={person.key} className="px-3 py-2">
                              <div className="flex justify-between items-center gap-2 text-sm">
                                <span className="font-medium text-gray-800 min-w-0 break-words">
                                  {person.name}
                                  {myKey === person.key && <span className="ml-1.5 text-xs bg-orange-100 text-orange-600 px-2 py-0.5 rounded-full">You</span>}
                                  {person.shares.length > 1 && <span className="ml-1.5 text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">{person.shares.length} groups</span>}
                                </span>
                                <span className={`font-semibold shrink-0 ${over ? 'text-red-600' : 'text-orange-600'}`}>{formatCurrency(person.total)}</span>
                              </div>
                              {person.shares.length > 1 && (
                                <ul className="mt-1 space-y-0.5 text-xs text-gray-500">
                                  {person.shares.map(sh => (
                                    <li key={sh.groupId} className="flex justify-between gap-2">
                                      <span className="min-w-0 break-words">{sh.partySize > 1 ? `1/${sh.partySize} of ${sh.groupLabel}` : sh.groupLabel}</span>
                                      <span className="shrink-0">{formatCurrency(sh.total)}</span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                              {over && budget !== null && (
                                <p className="mt-0.5 text-xs text-red-500">Over budget by {formatCurrency(person.total - budget)}</p>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  <div className="border-t border-gray-100 pt-4 space-y-2">
                    <div className="flex justify-between text-sm text-gray-600"><span>Subtotal</span><span>{formatCurrency(grandSubtotal)}</span></div>
                    {taxRate > 0 && <div className="flex justify-between text-sm text-gray-600"><span>Tax ({taxRate}%)</span><span>{formatCurrency(grandTax)}</span></div>}
                    {serviceRate > 0 && <div className="flex justify-between text-sm text-gray-600"><span>Service charge ({serviceRate}%)</span><span>{formatCurrency(grandService)}</span></div>}
                    {budget !== null && <div className="flex justify-between text-sm font-medium text-gray-500"><span>Budget per person</span><span>{formatCurrency(budget)}</span></div>}
                    <div className="flex justify-between font-bold text-lg text-gray-900 pt-2 border-t border-gray-200">
                      <span>Grand Total</span>
                      <span className="text-orange-600">{formatCurrency(grandTotal)}</span>
                    </div>
                  </div>
                </>
              )}
            </div>
          </>
        )}

        <p className="text-center text-xs text-gray-400 pb-4">Auto-refreshes every 5 seconds · Share the URL to let others join</p>
      </div>

      {/* Budget popup (per person) */}
      {budgetPopup && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 px-4" onClick={() => setBudgetPopup(null)}>
          <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-sm w-full" onClick={e => e.stopPropagation()}>
            <div className="text-center">
              <div className="text-6xl mb-2">{budgetPopup.total > budgetPopup.budget ? '🚨' : '🎉'}</div>
              <p className="text-sm text-gray-500 mb-1">{budgetPopup.name}</p>
              <h3 className={`text-2xl font-bold mb-2 ${budgetPopup.total > budgetPopup.budget ? 'text-red-600' : 'text-green-600'}`}>
                {budgetPopup.total > budgetPopup.budget ? 'Over Budget!' : 'Within Budget!'}
              </h3>
              <div className="bg-gray-50 rounded-2xl p-4 space-y-2 text-sm mb-6">
                <div className="flex justify-between text-gray-600">
                  <span>Total to pay</span>
                  <span className={`font-bold ${budgetPopup.total > budgetPopup.budget ? 'text-red-600' : 'text-gray-800'}`}>{formatCurrency(budgetPopup.total)}</span>
                </div>
                <div className="flex justify-between text-gray-600">
                  <span>Budget limit</span>
                  <span className="font-bold">{formatCurrency(budgetPopup.budget)}</span>
                </div>
                <div className={`flex justify-between font-bold pt-2 border-t border-gray-200 ${budgetPopup.total > budgetPopup.budget ? 'text-red-600' : 'text-green-600'}`}>
                  <span>{budgetPopup.total > budgetPopup.budget ? 'Over by' : 'Remaining'}</span>
                  <span>{formatCurrency(Math.abs(budgetPopup.budget - budgetPopup.total))}</span>
                </div>
              </div>
              <button onClick={() => setBudgetPopup(null)} className="w-full bg-orange-500 hover:bg-orange-600 text-white font-semibold py-3 rounded-xl transition">Got it</button>
            </div>
          </div>
        </div>
      )}

      {/* Kick confirm */}
      {kickTarget && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 px-4" onClick={() => setKickTarget(null)}>
          <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-sm w-full" onClick={e => e.stopPropagation()}>
            <div className="text-center">
              <div className="text-5xl mb-4">👢</div>
              <h3 className="text-xl font-bold text-gray-900 mb-2">Remove {kickTarget.name}?</h3>
              <p className="text-gray-500 text-sm mb-6">
                Kick lets them rejoin with a new name. Ban blocks them from this session permanently.
              </p>
              <div className="flex flex-col gap-2">
                <button onClick={() => kickParticipant(kickTarget, false)} disabled={kickLoading}
                  className="w-full bg-orange-500 hover:bg-orange-600 text-white font-semibold py-3 rounded-xl transition">
                  {kickLoading ? '...' : 'Kick (can rejoin)'}
                </button>
                <button onClick={() => kickParticipant(kickTarget, true)} disabled={kickLoading}
                  className="w-full bg-red-600 hover:bg-red-700 text-white font-semibold py-3 rounded-xl transition">
                  {kickLoading ? '...' : 'Ban (cannot rejoin)'}
                </button>
                <button onClick={() => setKickTarget(null)} className="w-full border border-gray-200 text-gray-600 font-semibold py-3 rounded-xl hover:bg-gray-50 transition">
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Leave confirm */}
      {showWithdrawConfirm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 px-4" onClick={() => setShowWithdrawConfirm(false)}>
          <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-sm w-full" onClick={e => e.stopPropagation()}>
            <div className="text-center">
              <div className="text-5xl mb-4">🚪</div>
              <h3 className="text-xl font-bold text-gray-900 mb-2">Leave this session?</h3>
              <p className="text-gray-500 text-sm mb-6">
                {isHost && participants.length > 1
                  ? 'Your orders will be removed and host role passes to another participant. You can rejoin with a new name.'
                  : 'Your name and orders will be removed. You can rejoin with a new name.'}
              </p>
              <div className="flex gap-3">
                <button onClick={() => setShowWithdrawConfirm(false)} className="flex-1 border border-gray-200 text-gray-600 font-semibold py-3 rounded-xl hover:bg-gray-50 transition">Cancel</button>
                <button onClick={withdrawSelf} disabled={withdrawLoading} className="flex-1 bg-red-500 hover:bg-red-600 text-white font-semibold py-3 rounded-xl transition">
                  {withdrawLoading ? '...' : 'Leave'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Close confirm */}
      {showCloseConfirm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 px-4" onClick={() => setShowCloseConfirm(false)}>
          <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-sm w-full" onClick={e => e.stopPropagation()}>
            <div className="text-center">
              <div className="text-5xl mb-4">{isClosed ? '🔓' : '🔒'}</div>
              <h3 className="text-xl font-bold text-gray-900 mb-2">{isClosed ? 'Reopen this session?' : 'Close this session?'}</h3>
              <p className="text-gray-500 text-sm mb-6">
                {isClosed ? 'Participants will be able to add orders again.' : 'No new orders after closing. You can reopen later.'}
              </p>
              <div className="flex gap-3">
                <button onClick={() => setShowCloseConfirm(false)} className="flex-1 border border-gray-200 text-gray-600 font-semibold py-3 rounded-xl hover:bg-gray-50 transition">Cancel</button>
                <button onClick={toggleClose} className={`flex-1 font-semibold py-3 rounded-xl transition text-white ${isClosed ? 'bg-green-500 hover:bg-green-600' : 'bg-red-500 hover:bg-red-600'}`}>
                  {isClosed ? 'Reopen' : 'Close'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete confirm */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 px-4" onClick={() => setShowDeleteConfirm(false)}>
          <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-sm w-full" onClick={e => e.stopPropagation()}>
            <div className="text-center">
              <div className="text-5xl mb-4">🗑️</div>
              <h3 className="text-xl font-bold text-gray-900 mb-2">Delete this event?</h3>
              <p className="text-gray-500 text-sm mb-6">This will permanently delete the session, all participants, and all orders. This cannot be undone.</p>
              <div className="flex gap-3">
                <button onClick={() => setShowDeleteConfirm(false)} className="flex-1 border border-gray-200 text-gray-600 font-semibold py-3 rounded-xl hover:bg-gray-50 transition">Cancel</button>
                <button onClick={deleteSession} disabled={deleteLoading} className="flex-1 bg-red-600 hover:bg-red-700 text-white font-semibold py-3 rounded-xl transition">
                  {deleteLoading ? 'Deleting...' : 'Delete Forever'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
