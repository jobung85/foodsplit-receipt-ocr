'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

interface SessionSummary {
  id: string;
  name: string;
  tax_rate: number;
  service_rate: number;
  budget: number | null;
  is_closed: number;
  host_id: string | null;
  event_time: string | null;
  created_at: string;
  participant_count: number;
  order_count: number;
  subtotal: number;
}

type Filter = 'all' | 'open' | 'closed';

export default function EventsPage() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter>('all');
  const [deleteTarget, setDeleteTarget] = useState<SessionSummary | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  useEffect(() => {
    fetch('/api/sessions')
      .then(r => r.json())
      .then(d => { setSessions(d.sessions ?? []); setLoading(false); });
    const interval = setInterval(() => {
      fetch('/api/sessions').then(r => r.json()).then(d => setSessions(d.sessions ?? []));
    }, 10000);
    return () => clearInterval(interval);
  }, []);

  async function deleteSession(s: SessionSummary) {
    setDeleteLoading(true);
    const stored = localStorage.getItem(`participant:${s.id}`);
    const requesterId = stored ? JSON.parse(stored).id : undefined;
    const res = await fetch(`/api/sessions/${s.id}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requesterId }),
    });
    if (res.ok) {
      localStorage.removeItem(`participant:${s.id}`);
      setSessions(prev => prev.filter(x => x.id !== s.id));
    }
    setDeleteTarget(null);
    setDeleteLoading(false);
  }

  function getMyParticipantId(sessionId: string): string | null {
    const stored = localStorage.getItem(`participant:${sessionId}`);
    if (!stored) return null;
    try { return JSON.parse(stored).id; } catch { return null; }
  }

  function formatDateTime(iso: string | null) {
    if (!iso) return null;
    return new Date(iso).toLocaleString('en-US', {
      weekday: 'short', month: 'short', day: 'numeric',
      year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
  }

  function formatDate(iso: string) {
    return new Date(iso).toLocaleString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
  }

  function formatCurrency(n: number) {
    return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function isUpcoming(eventTime: string | null) {
    if (!eventTime) return false;
    return new Date(eventTime) > new Date();
  }

  function isToday(eventTime: string | null) {
    if (!eventTime) return false;
    const d = new Date(eventTime);
    const now = new Date();
    return d.toDateString() === now.toDateString();
  }

  const filtered = sessions.filter(s => {
    if (filter === 'open') return !s.is_closed;
    if (filter === 'closed') return s.is_closed;
    return true;
  });

  const openCount = sessions.filter(s => !s.is_closed).length;
  const closedCount = sessions.filter(s => s.is_closed).length;

  return (
    <main className="min-h-screen px-4 py-8">
      <div className="max-w-2xl mx-auto space-y-6">

        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-2xl">🍽️</span>
              <Link href="/" className="text-sm text-orange-500 hover:underline font-medium">FoodSplit</Link>
            </div>
            <h1 className="text-3xl font-bold text-gray-900">All Events</h1>
            <p className="text-gray-500 mt-1 text-sm">Overview of all food sessions</p>
          </div>
          <Link
            href="/"
            className="bg-orange-500 hover:bg-orange-600 text-white font-semibold px-4 py-2.5 rounded-xl transition text-sm shadow"
          >
            + New Session
          </Link>
        </div>

        {/* Stats row */}
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-white rounded-2xl p-4 shadow border border-gray-100 text-center">
            <p className="text-3xl font-bold text-gray-800">{sessions.length}</p>
            <p className="text-xs text-gray-500 mt-1">Total</p>
          </div>
          <div className="bg-green-50 rounded-2xl p-4 shadow border border-green-100 text-center">
            <p className="text-3xl font-bold text-green-600">{openCount}</p>
            <p className="text-xs text-green-500 mt-1">Open</p>
          </div>
          <div className="bg-red-50 rounded-2xl p-4 shadow border border-red-100 text-center">
            <p className="text-3xl font-bold text-red-500">{closedCount}</p>
            <p className="text-xs text-red-400 mt-1">Closed</p>
          </div>
        </div>

        {/* Filter tabs */}
        <div className="flex bg-gray-100 rounded-2xl p-1 gap-1">
          {([
            { key: 'all', label: 'All' },
            { key: 'open', label: '🟢 Open' },
            { key: 'closed', label: '🔴 Closed' },
          ] as { key: Filter; label: string }[]).map(f => (
            <button
              key={f.key}
              onClick={() => setFilter(f.key)}
              className={`flex-1 py-2.5 rounded-xl font-semibold text-sm transition ${
                filter === f.key ? 'bg-white shadow text-orange-600' : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* Sessions list */}
        {loading ? (
          <div className="flex flex-col items-center gap-3 py-16">
            <div className="w-10 h-10 border-4 border-orange-400 border-t-transparent rounded-full animate-spin" />
            <p className="text-gray-500">Loading events...</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="bg-white rounded-3xl shadow p-12 text-center border border-gray-100">
            <p className="text-5xl mb-3">🍽️</p>
            <p className="text-gray-500 font-medium">No {filter !== 'all' ? filter : ''} events yet.</p>
            <Link href="/" className="inline-block mt-4 text-orange-500 hover:underline text-sm font-medium">
              Create the first one →
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map(s => {
              const grandTotal = s.subtotal * (1 + s.tax_rate / 100 + s.service_rate / 100);
              const today = isToday(s.event_time);
              const upcoming = isUpcoming(s.event_time);
              const overBudget = s.budget !== null && grandTotal > s.budget;

              const myId = getMyParticipantId(s.id);
              const amHost = myId !== null && myId === s.host_id;

              return (
                <div key={s.id} className="relative">
                <Link href={`/session/${s.id}`}>
                  <div className={`bg-white rounded-3xl shadow border p-5 hover:shadow-md transition cursor-pointer group ${
                    s.is_closed ? 'border-gray-200' : today ? 'border-orange-300' : 'border-gray-100'
                  }`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        {/* Name row */}
                        <div className="flex items-center gap-2 flex-wrap mb-2">
                          <h3 className="font-bold text-gray-900 text-base group-hover:text-orange-600 transition truncate">
                            {s.name}
                          </h3>
                          {s.is_closed ? (
                            <span className="shrink-0 bg-red-100 text-red-600 text-xs font-semibold px-2.5 py-0.5 rounded-full">🔒 Closed</span>
                          ) : (
                            <span className="shrink-0 bg-green-100 text-green-700 text-xs font-semibold px-2.5 py-0.5 rounded-full">🟢 Open</span>
                          )}
                          {today && !s.is_closed && (
                            <span className="shrink-0 bg-orange-100 text-orange-600 text-xs font-semibold px-2.5 py-0.5 rounded-full animate-pulse">Today!</span>
                          )}
                        </div>

                        {/* Event time */}
                        {s.event_time ? (
                          <div className={`flex items-center gap-1.5 text-sm mb-2 ${upcoming && !s.is_closed ? 'text-orange-600 font-medium' : 'text-gray-500'}`}>
                            <span>📅</span>
                            <span>{formatDateTime(s.event_time)}</span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 text-sm mb-2 text-gray-400 italic">
                            <span>📅</span>
                            <span>No event time set</span>
                          </div>
                        )}

                        {/* Created at */}
                        <div className="flex items-center gap-1.5 text-xs text-gray-400 mb-3">
                          <span>🕐</span>
                          <span>Created {formatDate(s.created_at)}</span>
                        </div>

                        {/* Stats row */}
                        <div className="flex items-center gap-4 flex-wrap text-sm text-gray-600">
                          <span className="flex items-center gap-1">
                            <span>👥</span>
                            <span>{s.participant_count} {Number(s.participant_count) === 1 ? 'person' : 'people'}</span>
                          </span>
                          <span className="flex items-center gap-1">
                            <span>🍜</span>
                            <span>{s.order_count} items</span>
                          </span>
                          {s.budget !== null && (
                            <span className={`flex items-center gap-1 font-medium ${overBudget ? 'text-red-500' : 'text-green-600'}`}>
                              <span>{overBudget ? '⚠️' : '✅'}</span>
                              <span>Budget: {formatCurrency(s.budget)}</span>
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Total */}
                      <div className="text-right shrink-0">
                        <p className={`text-lg font-bold ${overBudget ? 'text-red-500' : 'text-orange-600'}`}>
                          {formatCurrency(grandTotal)}
                        </p>
                        {s.subtotal > 0 && (s.tax_rate > 0 || s.service_rate > 0) && (
                          <p className="text-xs text-gray-400">incl. fees</p>
                        )}
                      </div>
                    </div>
                  </div>
                </Link>
                {amHost && (
                  <button
                    onClick={e => { e.preventDefault(); setDeleteTarget(s); }}
                    className="absolute top-4 right-4 text-gray-300 hover:text-red-500 transition text-lg leading-none z-10"
                    title="Delete event"
                  >
                    🗑️
                  </button>
                )}
                </div>
              );
            })}
          </div>
        )}

        <p className="text-center text-xs text-gray-400 pb-4">Auto-refreshes every 10 seconds</p>
      </div>

      {deleteTarget && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 px-4" onClick={() => setDeleteTarget(null)}>
          <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-sm w-full" onClick={e => e.stopPropagation()}>
            <div className="text-center">
              <div className="text-5xl mb-4">🗑️</div>
              <h3 className="text-xl font-bold text-gray-900 mb-2">Delete &quot;{deleteTarget.name}&quot;?</h3>
              <p className="text-gray-500 text-sm mb-6">This will permanently delete the session and all its orders. This cannot be undone.</p>
              <div className="flex gap-3">
                <button onClick={() => setDeleteTarget(null)} className="flex-1 border border-gray-200 text-gray-600 font-semibold py-3 rounded-xl hover:bg-gray-50 transition">Cancel</button>
                <button onClick={() => deleteSession(deleteTarget)} disabled={deleteLoading} className="flex-1 bg-red-600 hover:bg-red-700 text-white font-semibold py-3 rounded-xl transition">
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
