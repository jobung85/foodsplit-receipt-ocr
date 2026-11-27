'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import SharingFields from '@/components/SharingFields';
import { partySizeOf, sharingNameErrors } from '@/lib/party';

export default function HomePage() {
  const router = useRouter();
  const [sessionName, setSessionName] = useState('');
  const [hostName, setHostName] = useState('');
  const [eventTime, setEventTime] = useState('');
  const [taxRate, setTaxRate] = useState('11');
  const [serviceRate, setServiceRate] = useState('5');
  const [budget, setBudget] = useState('60000');
  const [shareMode, setShareMode] = useState<'alone' | 'shared'>('alone');
  const [shareSize, setShareSize] = useState('2');
  const [otherNames, setOtherNames] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function createSession(e: React.FormEvent) {
    e.preventDefault();
    setError('');

    if (!sessionName.trim()) {
      setError('Please enter a session name.');
      return;
    }
    if (!hostName.trim()) {
      setError('Please enter your name.');
      return;
    }

    const partySize = partySizeOf(shareMode, shareSize);
    const others = otherNames.slice(0, partySize - 1).map((n) => n.trim());
    if (partySize > 1 && others.some((n) => !n)) {
      setError('Please enter a name for each person sharing your menu.');
      return;
    }
    const nameError = partySize > 1 ? sharingNameErrors(hostName, others).find(Boolean) : null;
    if (nameError) {
      setError(`${nameError} Fix the highlighted name so each person is listed once.`);
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: sessionName.trim(),
          hostName: hostName.trim(),
          partySize,
          names: [hostName.trim(), ...others],
          taxRate: parseFloat(taxRate) || 0,
          serviceRate: parseFloat(serviceRate) || 0,
          budget: budget.trim() ? parseFloat(budget) : null,
          eventTime: eventTime || null,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        setError(data.error || 'Failed to create session');
        return;
      }

      const data = await res.json();
      if (data.host) {
        localStorage.setItem(`participant:${data.id}`, JSON.stringify({
          ...data.host,
          party_size: data.host.partySize ?? 1,
          shared_names: (data.host.partySize ?? 1) > 1 ? data.host.sharedNames : null,
        }));
      }
      router.push(`/session/${data.id}`);
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="min-h-screen flex flex-col items-center justify-center px-4 py-16">
      <div className="w-full max-w-md">

        {/* Header */}
        <div className="text-center mb-10">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-orange-500 rounded-2xl mb-4 shadow-lg">
            <span className="text-3xl">🍽️</span>
          </div>
          <h1 className="text-4xl font-bold text-gray-900 tracking-tight">FoodSplit</h1>
          <p className="mt-2 text-gray-500 text-lg">Split the bill, not the fun.</p>
        </div>

        {/* Card */}
        <div className="bg-white rounded-3xl shadow-xl p-8 border border-orange-100">
          <h2 className="text-xl font-semibold text-gray-800 mb-6">Create a new session</h2>

          <form onSubmit={createSession} className="space-y-5">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Session name <span className="text-orange-500">*</span>
              </label>
              <input
                type="text"
                value={sessionName}
                onChange={e => setSessionName(e.target.value)}
                placeholder="e.g. Team Lunch at Nasi Padang"
                className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 focus:border-transparent text-gray-900 placeholder-gray-400 transition"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Your name <span className="text-orange-500">*</span>
              </label>
              <input
                type="text"
                value={hostName}
                onChange={e => setHostName(e.target.value)}
                placeholder="e.g. Jonathan"
                className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 focus:border-transparent text-gray-900 placeholder-gray-400 transition"
              />
            </div>

            <SharingFields
              mode={shareMode}
              setMode={setShareMode}
              sizeInput={shareSize}
              setSizeInput={setShareSize}
              otherNames={otherNames}
              ownName={hostName}
              setOtherNames={setOtherNames}
              budget={budget.trim() && Number.isFinite(parseFloat(budget)) ? parseFloat(budget) : null}
            />

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">Event date & time</label>
              <input
                type="datetime-local"
                value={eventTime}
                onChange={e => setEventTime(e.target.value)}
                className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 focus:border-transparent text-gray-900 transition"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Tax (%)</label>
                <input
                  type="number"
                  value={taxRate}
                  onChange={e => setTaxRate(e.target.value)}
                  placeholder="11"
                  min="0" max="100" step="0.1"
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 focus:border-transparent text-gray-900 placeholder-gray-400 transition"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Service charge (%)</label>
                <input
                  type="number"
                  value={serviceRate}
                  onChange={e => setServiceRate(e.target.value)}
                  placeholder="5"
                  min="0" max="100" step="0.1"
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 focus:border-transparent text-gray-900 placeholder-gray-400 transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1.5">
                Budget per person <span className="text-gray-400 font-normal">(optional)</span>
              </label>
              <input
                type="number"
                value={budget}
                onChange={e => setBudget(e.target.value)}
                placeholder="60000"
                min="0" step="0.01"
                className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 focus:border-transparent text-gray-900 placeholder-gray-400 transition"
              />
            </div>

            {error && (
              <p className="text-red-500 text-sm bg-red-50 rounded-xl px-4 py-3">{error}</p>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-orange-500 hover:bg-orange-600 disabled:bg-orange-300 text-white font-semibold py-3.5 px-6 rounded-xl transition shadow-md hover:shadow-lg active:scale-95"
            >
              {loading ? 'Creating...' : 'Create Session & Get Link'}
            </button>
          </form>

          <p className="mt-4 text-center text-sm text-gray-400">
            You can always change these settings later in the session.
          </p>
        </div>

        <Link
          href="/events"
          className="mt-6 flex items-center justify-center gap-2 w-full bg-white hover:bg-orange-50 text-gray-600 hover:text-orange-600 font-semibold py-3.5 px-6 rounded-xl transition border border-gray-200 hover:border-orange-200 shadow-sm"
        >
          <span>📋</span>
          <span>View All Events</span>
        </Link>
      </div>
    </main>
  );
}
