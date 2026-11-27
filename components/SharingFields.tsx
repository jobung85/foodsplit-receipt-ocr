'use client';

import { useEffect } from 'react';
import { partySizeOf, resizeNames, sharingNameErrors } from '@/lib/party';

/**
 * "On my own / Sharing a menu" choice plus the names of the other people sharing.
 * Used when the host creates a session and when anyone (host included) edits their sharing
 * after joining. `otherNames` excludes the participant's own name.
 */
export default function SharingFields({
  mode,
  setMode,
  sizeInput,
  setSizeInput,
  otherNames,
  setOtherNames,
  ownName = '',
  budget = null,
  formatCurrency = (n) => n.toLocaleString('en-US'),
}: {
  mode: 'alone' | 'shared';
  setMode: (m: 'alone' | 'shared') => void;
  sizeInput: string;
  setSizeInput: (s: string) => void;
  otherNames: string[];
  setOtherNames: (f: (prev: string[]) => string[]) => void;
  /** The participant's own name, so typing it again in "who else" is flagged. */
  ownName?: string;
  budget?: number | null;
  formatCurrency?: (n: number) => string;
}) {
  const size = partySizeOf(mode, sizeInput);
  useEffect(() => {
    setOtherNames((prev) => resizeNames(prev, size - 1));
  }, [size, setOtherNames]);

  const nameErrors = sharingNameErrors(ownName, otherNames);

  const btn = (active: boolean) =>
    `px-3 py-3 rounded-xl border text-sm font-semibold transition ${active ? 'bg-orange-50 border-orange-400 text-orange-700' : 'bg-white border-gray-200 text-gray-600 hover:border-orange-200'}`;

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium text-gray-600">Are you ordering alone or sharing a menu?</p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => setMode('alone')} className={btn(mode === 'alone')}>
          🧍 On my own
        </button>
        <button type="button" onClick={() => setMode('shared')} className={btn(mode === 'shared')}>
          👥 Sharing a menu
        </button>
      </div>
      {mode === 'shared' && (
        <div className="space-y-2">
          <label className="block text-sm text-gray-600">
            How many people share this menu? <span className="text-gray-400">(including you)</span>
          </label>
          <input
            type="number"
            inputMode="numeric"
            min={2}
            max={50}
            value={sizeInput}
            onChange={(e) => setSizeInput(e.target.value)}
            className="w-full px-4 py-3 rounded-xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-orange-400 text-gray-900"
          />
          {budget !== null && (
            <p className="text-xs text-orange-600">
              Budget for this shared menu: {formatCurrency(budget * size)}
              <span className="text-gray-400"> ({formatCurrency(budget)} × {size} people)</span>
            </p>
          )}
          <p className="text-sm text-gray-600">Who else is sharing with you?</p>
          {otherNames.map((name, idx) => (
            <div key={idx}>
              <input
                type="text"
                value={name}
                onChange={(e) => setOtherNames((prev) => prev.map((n, i) => (i === idx ? e.target.value : n)))}
                placeholder={`Person ${idx + 2} name`}
                aria-invalid={!!nameErrors[idx]}
                className={`w-full px-4 py-3 rounded-xl border focus:outline-none focus:ring-2 text-gray-900 placeholder-gray-400 ${nameErrors[idx] ? 'border-red-400 focus:ring-red-300' : 'border-gray-200 focus:ring-orange-400'}`}
              />
              {nameErrors[idx] && (
                <p className="text-xs text-red-600 mt-1">
                  {nameErrors[idx]} {nameErrors[idx]!.startsWith("That's you") ? 'Enter someone else here.' : 'Each person goes in once.'}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
