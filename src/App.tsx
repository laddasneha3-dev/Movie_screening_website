import { useCallback, useEffect, useState } from 'react';
import { Film, WifiOff } from 'lucide-react';
import type { PublicScreeningResponse } from './types';
import { BookingFlow } from './components/BookingFlow';
import { FindPassSection } from './components/FindPassSection';
import { OrganizerStudio, type AdminTabKey } from './components/OrganizerStudio';
import {
  fetchPublicScreening,
  generateUpiPaymentQr,
  subscribePublicScreening,
} from './utils/firestoreService';

export default function App() {
  const [data, setData] = useState<PublicScreeningResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [posterFailed, setPosterFailed] = useState(false);
  const [viewMode, setViewMode] = useState<'storefront' | 'admin'>('storefront');
  const [adminTab, setAdminTab] = useState<AdminTabKey>('database');
  const [isOffline, setIsOffline] = useState(!navigator.onLine);

  useEffect(() => {
    const goOnline = () => setIsOffline(false);
    const goOffline = () => setIsOffline(true);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  const loadScreening = useCallback(async () => {
    try {
      const json = await fetchPublicScreening();
      setData(json);
      setPosterFailed(false);
      setError(null);
      if (json.screening?.siteName) {
        document.title = `${json.screening.siteName} — ${json.screening.title}`;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect to cloud box office.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const unsubscribe = subscribePublicScreening(
      async ({ screening, seatsBooked, seatsRemaining }) => {
        const generatedUpiQrUrl =
          !screening.paymentQrImage && screening.upiId.trim()
            ? await generateUpiPaymentQr(
                screening.upiId,
                screening.upiDisplayName,
                screening.ticketPrice,
                screening.title,
                1,
                screening.currency
              )
            : null;
        setData({ screening, seatsBooked, seatsRemaining, generatedUpiQrUrl });
        setPosterFailed(false);
        setError(null);
        setLoading(false);
        if (screening?.siteName) {
          document.title = `${screening.siteName} — ${screening.title}`;
        }
      },
      (err) => {
        setError(err.message || 'Unable to connect to cloud box office.');
        setLoading(false);
      }
    );
    return () => unsubscribe();
  }, []);

  const navigateToSection = (id: string) => {
    setViewMode('storefront');
    requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  };

  const openAdminPortal = (tab: AdminTabKey = 'database') => {
    setAdminTab(tab);
    setViewMode('admin');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF8F3] flex items-center justify-center px-6">
        <p className="text-sm text-[#6E675F]">Loading cloud box office...</p>
      </div>
    );
  }

  if (error || !data) {
    const isQuotaError = Boolean(error && error.toLowerCase().includes('quota'));
    return (
      <div className="min-h-screen bg-[#FAF8F3] flex items-center justify-center px-6">
        <div className="max-w-lg bg-white border border-[#DFD7C8] rounded-xl p-6 text-center space-y-3">
          <p className="text-base font-semibold text-[#171513]">
            {isQuotaError ? 'Firestore Daily Read Quota Reached' : 'Box Office Unavailable'}
          </p>
          <p className="text-sm text-[#57534E] leading-relaxed">
            {isQuotaError
              ? 'This Firebase free-tier database reached its daily read limit (50,000 read units/day). Free-tier quotas reset automatically at midnight Pacific Time, or you can upgrade the database plan in the Firebase Console.'
              : error || 'Please try again shortly.'}
          </p>
          {isQuotaError && (
            <p className="text-xs text-[#6E675F] break-all">
              Database Console:{' '}
              <a
                href="https://console.firebase.google.com/project/company-star-qf900/firestore/databases/ai-studio-jncstudentcounci-997a3a8b-168d-4ee4-a44b-a1886191eec9/data?openUpgradeDialog=true"
                target="_blank"
                rel="noreferrer"
                className="text-[#9B2326] underline"
              >
                Open Firebase Upgrade &amp; Quota Details
              </a>
            </p>
          )}
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void loadScreening();
            }}
            className="px-4 py-2 bg-[#9B2326] text-white text-xs font-medium rounded-lg"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const { screening, seatsRemaining, generatedUpiQrUrl } = data;
  const paragraphs = screening.description
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <div className="min-h-screen bg-[#FAF8F3] text-[#171513] flex flex-col">
      {isOffline && (
        <div className="bg-amber-900 text-amber-50 text-xs px-4 py-2 flex items-center justify-center gap-2 no-print">
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span>
            Wi-Fi disconnected — your form progress and passes are saved safely and will sync automatically when reconnected.
          </span>
        </div>
      )}

      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-40 bg-[#FAF8F3]/95 backdrop-blur-sm border-b border-[#E4DDD0] no-print">
        <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => navigateToSection('screening')}
            className="text-xl font-display font-semibold tracking-tight text-[#143628] whitespace-nowrap shrink-0 text-left"
          >
            {screening.siteName}
          </button>

          <nav className="flex items-center gap-5 md:gap-6 text-sm font-medium text-[#57534E]">
            <button
              type="button"
              onClick={() => navigateToSection('screening')}
              className={`hidden sm:inline-block hover:text-[#171513] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'storefront' ? 'text-[#171513]' : ''
              }`}
            >
              {screening.navScreeningLabel}
            </button>
            <button
              type="button"
              onClick={() => navigateToSection('book-tickets')}
              className="hidden sm:inline-block hover:text-[#171513] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {screening.navBookLabel}
            </button>
            <button
              type="button"
              onClick={() => navigateToSection('find-pass')}
              className="hidden md:inline-block hover:text-[#171513] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              {screening.navMyTicketsLabel}
            </button>
            <button
              type="button"
              onClick={() => openAdminPortal('database')}
              className={`hover:text-[#171513] hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'admin' ? 'text-[#9B2326] font-semibold underline' : ''
              }`}
            >
              {screening.navAdminLabel}
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            {viewMode === 'admin' ? (
              <button
                type="button"
                onClick={() => navigateToSection('screening')}
                className="px-4 py-2 text-xs font-medium text-white bg-[#143628] rounded-lg hover:bg-[#0E271D] transition-colors whitespace-nowrap shrink-0"
              >
                Public Box Office
              </button>
            ) : (
              <button
                type="button"
                onClick={() => navigateToSection('book-tickets')}
                className="px-4 py-2 text-xs font-medium text-white bg-[#9B2326] rounded-lg hover:bg-[#821C1F] transition-colors whitespace-nowrap shrink-0"
              >
                {screening.navCtaLabel}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1">
        {viewMode === 'admin' ? (
          <OrganizerStudio
            onScreeningUpdated={loadScreening}
            onBackToStorefront={() => navigateToSection('screening')}
            defaultTab={adminTab}
          />
        ) : (
          <>
            {/* Hero Screening Showcase */}
            <section id="screening" className="py-12 md:py-16">
              <div className="max-w-5xl mx-auto px-6">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
                  {/* Left: Movie Poster */}
                  <div className="lg:col-span-5 flex flex-col">
                    <div className="relative w-full aspect-[3/4] lg:h-full bg-[#143628] rounded-xl overflow-hidden border border-[#DFD7C8]">
                      {!posterFailed ? (
                        <img
                          src={screening.posterUrl}
                          alt={`${screening.title} movie poster`}
                          referrerPolicy="no-referrer"
                          onError={() => setPosterFailed(true)}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center text-[#FAF8F3] bg-gradient-to-br from-[#143628] to-[#171513]">
                          <Film className="w-12 h-12 text-[#D6CEBE] mb-4" />
                          <p className="text-2xl font-display font-semibold">{screening.title}</p>
                          <p className="text-xs text-[#D6CEBE] mt-2">{screening.director}</p>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Right: Movie Description & Screening Details */}
                  <div className="lg:col-span-7 flex flex-col justify-between py-1 space-y-8">
                    <div className="space-y-5">
                      <div className="flex flex-wrap items-center gap-2 text-xs uppercase tracking-widest text-[#143628] font-medium">
                        <span>{screening.heroKicker}</span>
                        <span aria-hidden="true">·</span>
                        <span>{screening.duration}</span>
                        <span aria-hidden="true">·</span>
                        <span>{screening.language}</span>
                        <span aria-hidden="true">·</span>
                        <span>{screening.rating}</span>
                      </div>

                      <h1 className="text-4xl md:text-5xl font-display font-semibold text-[#171513] leading-[1.1] [text-wrap:balance]">
                        {screening.title}
                      </h1>

                      <p className="text-lg font-display italic text-[#57534E] leading-relaxed">
                        {screening.tagline}
                      </p>

                      <div className="border-t border-[#E4DDD0] pt-5 space-y-4 text-[15px] text-[#35312D] leading-relaxed max-w-2xl">
                        {paragraphs.map((paragraph, idx) => (
                          <p key={idx}>{paragraph}</p>
                        ))}
                      </div>

                      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-[#E4DDD0]">
                        <div>
                          <dt className="text-xs uppercase tracking-wider text-[#6E675F]">
                            {screening.directorLabel}
                          </dt>
                          <dd className="text-sm font-medium text-[#171513] mt-1">
                            {screening.director}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs uppercase tracking-wider text-[#6E675F]">
                            {screening.castLabel}
                          </dt>
                          <dd className="text-sm font-medium text-[#171513] mt-1">
                            {screening.cast}
                          </dd>
                        </div>
                      </dl>
                    </div>

                    {screening.seatingNotice && (
                      <div className="bg-white border border-[#DFD7C8] rounded-xl px-4 py-3 text-sm text-[#35312D] leading-relaxed">
                        <span className="font-semibold text-[#143628]">Seating Policy: </span>
                        {screening.seatingNotice}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-5 pt-1">
                      <button
                        type="button"
                        onClick={() => navigateToSection('book-tickets')}
                        className="px-6 py-3 bg-[#9B2326] text-white text-sm font-medium rounded-lg hover:bg-[#821C1F] transition-colors whitespace-nowrap shrink-0"
                      >
                        {screening.heroPrimaryCta}
                      </button>
                      <button
                        type="button"
                        onClick={() => navigateToSection('find-pass')}
                        className="text-sm font-medium text-[#171513] underline underline-offset-4 hover:text-[#9B2326] transition-colors whitespace-nowrap shrink-0"
                      >
                        {screening.heroSecondaryLink}
                      </button>
                    </div>
                  </div>
                </div>

                {/* 4-Column Operational Screening Strip */}
                <div className="mt-10 grid grid-cols-2 lg:grid-cols-4 border border-[#DFD7C8] bg-white rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-[#EDE7DA]">
                  <div className="p-5">
                    <p className="text-xs uppercase tracking-wider text-[#6E675F]">
                      {screening.stripDateLabel}
                    </p>
                    <p className="text-sm font-semibold text-[#171513] mt-1.5">
                      {screening.showDate}
                    </p>
                    <p className="text-xs text-[#57534E] mt-0.5">{screening.showTime}</p>
                  </div>
                  <div className="p-5">
                    <p className="text-xs uppercase tracking-wider text-[#6E675F]">
                      {screening.stripAuditoriumLabel}
                    </p>
                    <p className="text-sm font-semibold text-[#171513] mt-1.5">
                      {screening.auditorium}
                    </p>
                    {screening.collegeAddress && (
                      <p className="text-xs text-[#57534E] mt-0.5">{screening.collegeAddress}</p>
                    )}
                    {screening.venueAddress && (
                      <p className="text-xs text-[#6E675F] mt-0.5">{screening.venueAddress}</p>
                    )}
                  </div>
                  <div className="p-5">
                    <p className="text-xs uppercase tracking-wider text-[#6E675F]">
                      {screening.stripPriceLabel}
                    </p>
                    <p className="text-sm font-semibold text-[#171513] font-mono tabular-nums mt-1.5">
                      {screening.currencySymbol}
                      {screening.ticketPrice} / Guest
                    </p>
                    <p className="text-xs text-[#57534E] mt-0.5">1 to 10 individual QR passes</p>
                  </div>
                  <div className="p-5">
                    <p className="text-xs uppercase tracking-wider text-[#6E675F]">
                      {screening.stripAvailabilityLabel}
                    </p>
                    <p className="text-sm font-semibold text-[#14532D] font-mono tabular-nums mt-1.5">
                      {seatsRemaining} / {screening.totalSeats} Passes Left
                    </p>
                    <p className="text-xs text-[#57534E] mt-0.5">First-come, first-served</p>
                  </div>
                </div>
              </div>
            </section>

            {/* Step-by-Step Ticket Booking, Payment QR & Screenshot/Camera Verification */}
            <BookingFlow
              screening={screening}
              seatsRemaining={seatsRemaining}
              initialQrUrl={generatedUpiQrUrl}
              onBookingCompleted={loadScreening}
              onOpenOrganizerQrSetup={() => openAdminPortal('payment-qr')}
            />

            {/* Pass Lookup */}
            <FindPassSection screening={screening} />
          </>
        )}
      </main>

      <footer className="border-t border-[#E4DDD0] bg-[#FAF8F3] py-8 no-print">
        <div className="max-w-5xl mx-auto px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-[#6E675F]">
          <p>
            {[
              screening.siteName,
              screening.auditorium,
              screening.collegeAddress,
              screening.venueAddress,
              screening.footerNote,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => openAdminPortal('scanner')}
              className="hover:text-[#171513] underline underline-offset-4"
            >
              Gate QR Scanner
            </button>
            <button
              type="button"
              onClick={() => openAdminPortal('database')}
              className="hover:text-[#171513] underline underline-offset-4"
            >
              {screening.navAdminLabel}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
