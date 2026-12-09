import React, { useState } from 'react';
import { Search } from 'lucide-react';
import type { PublicBookingPass, ScreeningConfig } from '../types';
import { lookupPassesByQuery } from '../utils/firestoreService';
import { EntryPassCard } from './EntryPassCard';

interface FindPassSectionProps {
  screening: ScreeningConfig;
}

export const FindPassSection: React.FC<FindPassSectionProps> = ({ screening }) => {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passes, setPasses] = useState<PublicBookingPass[] | null>(null);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setError(
        `Enter your Pass Code, Booking ID, ${screening.registerNumberLabel || 'Register Number'}, email, or phone.`
      );
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const results = await lookupPassesByQuery(trimmed);
      setPasses(results);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to search passes.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <section id="find-pass" className="py-16 border-t border-[#E4DDD0]">
      <div className="max-w-5xl mx-auto px-6">
        <div className="max-w-2xl">
          <p className="text-xs uppercase tracking-widest text-[#6E675F]">
            {screening.findPassKicker}
          </p>
          <h2 className="text-3xl font-display font-semibold text-[#171513] mt-2">
            {screening.findPassHeading}
          </h2>
          <p className="text-sm text-[#57534E] mt-2 leading-relaxed">
            {screening.findPassDescription}
          </p>
        </div>

        <form onSubmit={handleSearch} className="mt-6 flex flex-col sm:flex-row gap-3 max-w-2xl">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#78716C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Pass code (XMAS-...), Booking ID, ${screening.registerNumberLabel}, email, or phone`}
              className="w-full pl-10 pr-4 py-2.5 bg-white border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:border-[#9B2326]"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="px-6 py-2.5 bg-[#171513] text-[#FAF8F3] text-sm font-medium rounded-lg hover:bg-[#2C2825] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {loading ? 'Searching...' : screening.findPassButtonLabel}
          </button>
        </form>

        {error && <p className="mt-3 text-sm text-rose-700">{error}</p>}

        {passes !== null && (
          <div className="mt-8 space-y-6">
            {passes.length === 0 ? (
              <div className="bg-white border border-[#E4DDD0] rounded-xl p-6 text-sm text-[#57534E]">
                No matching reservation found for{' '}
                <span className="font-mono text-[#171513]">"{query}"</span>. Double-check your Pass Code, Booking ID, Register Number, email, or phone number.
              </div>
            ) : (
              passes.map((pass) => (
                <EntryPassCard
                  key={pass.id}
                  pass={pass}
                  screening={screening}
                  onPassUpdated={(updated) =>
                    setPasses((prev) =>
                      prev ? prev.map((p) => (p.id === updated.id ? updated : p)) : [updated]
                    )
                  }
                />
              ))
            )}
          </div>
        )}
      </div>
    </section>
  );
};
