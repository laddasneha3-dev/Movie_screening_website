import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  Copy,
  ImagePlus,
  QrCode,
  Ticket,
  Upload,
} from 'lucide-react';
import type { ParticipantInfo, PublicBookingPass, ScreeningConfig } from '../types';
import {
  createCloudBooking,
  fetchPassByLookupToken,
  generateUpiPaymentQr,
} from '../utils/firestoreService';
import { fileToOptimizedDataUrl } from '../utils/imageUtils';
import { CameraCaptureModal } from './CameraCaptureModal';
import { EntryPassCard } from './EntryPassCard';

const DRAFT_STORAGE_KEY = 'jnc_booking_draft_v1';
const ACTIVE_PASS_STORAGE_KEY = 'jnc_active_pass_v1';

interface SavedDraft {
  step: 'participants' | 'payment';
  ticketCount: number;
  participants: ParticipantInfo[];
  upiReference: string;
}

interface BookingFlowProps {
  screening: ScreeningConfig;
  seatsRemaining: number;
  initialQrUrl: string | null;
  onBookingCompleted: () => void;
  onOpenOrganizerQrSetup: () => void;
}

function createEmptyParticipant(participantNumber: number): ParticipantInfo {
  return {
    participantNumber,
    fullName: '',
    registerNumber: '',
    email: '',
    phone: '',
  };
}

function loadSavedDraft(): SavedDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedDraft;
    if (
      parsed &&
      typeof parsed.ticketCount === 'number' &&
      Array.isArray(parsed.participants) &&
      parsed.participants.length > 0
    ) {
      return parsed;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export const BookingFlow: React.FC<BookingFlowProps> = ({
  screening,
  seatsRemaining,
  initialQrUrl,
  onBookingCompleted,
  onOpenOrganizerQrSetup,
}) => {
  const initialDraft = loadSavedDraft();

  const [step, setStep] = useState<'participants' | 'payment' | 'pass'>(
    initialDraft?.step || 'participants'
  );
  const [ticketCount, setTicketCount] = useState<number>(initialDraft?.ticketCount || 1);
  const [participants, setParticipants] = useState<ParticipantInfo[]>(
    initialDraft?.participants || [createEmptyParticipant(1)]
  );
  const [upiReference, setUpiReference] = useState(initialDraft?.upiReference || '');
  const [screenshotDataUrl, setScreenshotDataUrl] = useState<string | null>(null);
  const [screenshotName, setScreenshotName] = useState<string>('');
  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [dynamicUpiQr, setDynamicUpiQr] = useState<string | null>(initialQrUrl);
  const [copiedUpi, setCopiedUpi] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issuedPass, setIssuedPass] = useState<PublicBookingPass | null>(null);

  const maxBookable = Math.min(10, Math.max(0, seatsRemaining));
  const totalAmount = ticketCount * screening.ticketPrice;

  // Restore submitted pass on reload (Wi-Fi switch / refresh resilience)
  useEffect(() => {
    let cancelled = false;
    try {
      const saved = localStorage.getItem(ACTIVE_PASS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { lookupToken?: string };
        if (parsed?.lookupToken) {
          fetchPassByLookupToken(parsed.lookupToken)
            .then((pass) => {
              if (!cancelled && pass) {
                setIssuedPass(pass);
                setStep('pass');
              }
            })
            .catch(() => {});
        }
      }
    } catch {
      // Ignore storage errors
    }
    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-save form draft so Wi-Fi reconnect / page reloads never lose typed details
  useEffect(() => {
    if (step === 'pass') return;
    try {
      const payload: SavedDraft = {
        step,
        ticketCount,
        participants,
        upiReference,
      };
      localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore quota errors
    }
  }, [step, ticketCount, participants, upiReference]);

  useEffect(() => {
    if (maxBookable > 0 && ticketCount > maxBookable) {
      setTicketCount(maxBookable);
    }
  }, [maxBookable, ticketCount]);

  useEffect(() => {
    setParticipants((prev) => {
      const next: ParticipantInfo[] = [];
      for (let i = 0; i < ticketCount; i++) {
        next.push(
          prev[i]
            ? { ...prev[i], participantNumber: i + 1 }
            : createEmptyParticipant(i + 1)
        );
      }
      return next;
    });
  }, [ticketCount]);

  useEffect(() => {
    if (screening.paymentQrImage) {
      setDynamicUpiQr(screening.paymentQrImage);
      return;
    }
    if (!screening.upiId) {
      setDynamicUpiQr(null);
      return;
    }
    let cancelled = false;
    generateUpiPaymentQr(
      screening.upiId,
      screening.upiDisplayName,
      totalAmount,
      screening.title,
      ticketCount,
      screening.currency
    )
      .then((qrImage) => {
        if (!cancelled) setDynamicUpiQr(qrImage);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    ticketCount,
    totalAmount,
    screening.paymentQrImage,
    screening.upiId,
    screening.upiDisplayName,
    screening.title,
    screening.currency,
  ]);

  const updateParticipant = (
    index: number,
    field: keyof Omit<ParticipantInfo, 'participantNumber'>,
    value: string
  ) => {
    setParticipants((prev) =>
      prev.map((p, idx) => (idx === index ? { ...p, [field]: value } : p))
    );
  };

  const handleContinueToPayment = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (maxBookable === 0) {
      setError('This screening is currently sold out.');
      return;
    }
    for (let i = 0; i < participants.length; i++) {
      const p = participants[i];
      const label = participants.length === 1 ? 'your' : `Participant ${i + 1}'s`;
      if (p.fullName.trim().length < 2) {
        setError(`Please enter ${label} ${screening.guestNameLabel || 'full name'}.`);
        return;
      }
      if (screening.requireRegisterNumber && p.registerNumber.trim().length < 2) {
        setError(`Please enter ${label} ${screening.registerNumberLabel || 'Register Number'}.`);
        return;
      }
      if (!p.email.trim() || !p.phone.trim()) {
        setError(`Please enter ${label} email ID and phone number.`);
        return;
      }
    }
    setStep('payment');
  };

  const handleScreenshotSelected = async (file: File) => {
    setError(null);
    try {
      const optimized = await fileToOptimizedDataUrl(file, { maxDimension: 1200 });
      setScreenshotDataUrl(optimized);
      setScreenshotName(file.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read image file.');
    }
  };

  const handleCopyUpi = () => {
    if (!screening.upiId) return;
    navigator.clipboard.writeText(screening.upiId);
    setCopiedUpi(true);
    setTimeout(() => setCopiedUpi(false), 2000);
  };

  const handleSubmitBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!screenshotDataUrl) {
      setError('Please upload a payment screenshot or take a camera photo first.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const cleanedParticipants = participants.map((p, idx) => ({
        participantNumber: idx + 1,
        fullName: p.fullName.trim(),
        registerNumber: p.registerNumber.trim(),
        email: p.email.trim(),
        phone: p.phone.trim(),
      }));

      const { booking, lookupToken } = await createCloudBooking({
        screening,
        participants: cleanedParticipants,
        ticketCount,
        upiReference: upiReference.trim(),
        paymentScreenshot: screenshotDataUrl,
      });

      try {
        localStorage.removeItem(DRAFT_STORAGE_KEY);
        localStorage.setItem(
          ACTIVE_PASS_STORAGE_KEY,
          JSON.stringify({ bookingId: booking.id, lookupToken })
        );
      } catch {
        // Ignore storage write issues
      }

      setIssuedPass(booking);
      setStep('pass');
      onBookingCompleted();
    } catch (err) {
      let readable = err instanceof Error ? err.message : 'Booking submission failed.';
      try {
        const parsed = JSON.parse(readable) as { error?: string };
        if (parsed?.error) readable = parsed.error;
      } catch {
        // Keep plain message
      }
      setError(readable);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = () => {
    try {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
      localStorage.removeItem(ACTIVE_PASS_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    setStep('participants');
    setTicketCount(1);
    setParticipants([createEmptyParticipant(1)]);
    setUpiReference('');
    setScreenshotDataUrl(null);
    setScreenshotName('');
    setIssuedPass(null);
    setError(null);
  };

  const activePaymentQr = screening.paymentQrImage || dynamicUpiQr;

  return (
    <section id="book-tickets" className="py-16 border-t border-[#E4DDD0]">
      <div className="max-w-5xl mx-auto px-6">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
          <div>
            <p className="text-xs uppercase tracking-widest text-[#6E675F]">
              {screening.bookingKicker}
            </p>
            <h2 className="text-3xl font-display font-semibold text-[#171513] mt-1">
              {screening.bookingHeading}
            </h2>
          </div>

          <div className="flex items-center gap-6 text-xs font-medium text-[#6E675F]">
            <span className={step === 'participants' ? 'text-[#9B2326] font-semibold' : ''}>
              01. Participants (1–10)
            </span>
            <span aria-hidden="true">/</span>
            <span className={step === 'payment' ? 'text-[#9B2326] font-semibold' : ''}>
              02. Pay &amp; Upload Proof
            </span>
            <span aria-hidden="true">/</span>
            <span className={step === 'pass' ? 'text-[#14532D] font-semibold' : ''}>
              03. Approval &amp; QR Pass
            </span>
          </div>
        </div>

        {step === 'pass' && issuedPass ? (
          <EntryPassCard
            pass={issuedPass}
            screening={screening}
            onPassUpdated={setIssuedPass}
            onBookAnother={handleReset}
          />
        ) : step === 'participants' ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <form
              onSubmit={handleContinueToPayment}
              className="lg:col-span-7 bg-white border border-[#DFD7C8] rounded-xl p-6 md:p-8 space-y-6"
            >
              <div>
                <div className="flex items-center justify-between gap-4 mb-3">
                  <label className="text-sm font-semibold text-[#171513]">
                    Number of Tickets (1 to 10 Participants)
                  </label>
                  <span className="text-xs text-[#6E675F] tabular-nums">
                    {seatsRemaining} of {screening.totalSeats} passes available
                  </span>
                </div>

                <div className="grid grid-cols-5 gap-2">
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => {
                    const disabled = num > maxBookable;
                    const active = ticketCount === num;
                    return (
                      <button
                        key={num}
                        type="button"
                        disabled={disabled}
                        onClick={() => setTicketCount(num)}
                        className={`py-2.5 text-sm font-semibold rounded-lg border transition-colors tabular-nums ${
                          active
                            ? 'bg-[#9B2326] border-[#9B2326] text-white'
                            : disabled
                            ? 'bg-[#F5F2EB] border-[#EAE4D7] text-[#B8B0A4] cursor-not-allowed'
                            : 'bg-[#FAF8F3] border-[#D6CEBE] text-[#171513] hover:border-[#9B2326]'
                        }`}
                      >
                        {num}
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-[#6E675F] mt-2.5">
                  {ticketCount === 1
                    ? 'Enter details for 1 participant below. Your progress auto-saves locally if Wi-Fi reloads.'
                    : `Enter full name, register number, email ID, and phone number for all ${ticketCount} participants below. Progress auto-saves if Wi-Fi reloads.`}
                </p>
              </div>

              {/* Dynamic Per-Participant Registration Sections */}
              <div className="space-y-6 pt-3 border-t border-[#EDE7DA]">
                {participants.map((p, idx) => (
                  <div
                    key={idx}
                    className={`${
                      idx > 0 ? 'pt-5 border-t border-[#EDE7DA]' : ''
                    } space-y-3.5`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs uppercase tracking-wider font-semibold text-[#143628]">
                        Participant {idx + 1} of {ticketCount}
                      </p>
                      <span className="text-xs text-[#6E675F]">Open Seating · First-Come</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label
                          htmlFor={`participant-name-${idx}`}
                          className="block text-sm font-medium text-[#171513] mb-1"
                        >
                          {screening.guestNameLabel}
                        </label>
                        <input
                          id={`participant-name-${idx}`}
                          type="text"
                          required
                          value={p.fullName}
                          onChange={(e) => updateParticipant(idx, 'fullName', e.target.value)}
                          placeholder={`Participant ${idx + 1} full name`}
                          className="w-full px-3.5 py-2.5 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:bg-white focus:border-[#9B2326]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`participant-reg-${idx}`}
                          className="block text-sm font-medium text-[#171513] mb-1"
                        >
                          {screening.registerNumberLabel}
                          {!screening.requireRegisterNumber && (
                            <span className="text-xs font-normal text-[#6E675F]"> (Optional)</span>
                          )}
                        </label>
                        <input
                          id={`participant-reg-${idx}`}
                          type="text"
                          required={screening.requireRegisterNumber}
                          value={p.registerNumber}
                          onChange={(e) => updateParticipant(idx, 'registerNumber', e.target.value)}
                          placeholder="e.g. 23CS1042"
                          className="w-full px-3.5 py-2.5 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm font-mono text-[#171513] focus:outline-none focus:bg-white focus:border-[#9B2326]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <label
                          htmlFor={`participant-email-${idx}`}
                          className="block text-sm font-medium text-[#171513] mb-1"
                        >
                          {screening.guestEmailLabel}
                        </label>
                        <input
                          id={`participant-email-${idx}`}
                          type="email"
                          required
                          value={p.email}
                          onChange={(e) => updateParticipant(idx, 'email', e.target.value)}
                          placeholder="name@example.com"
                          className="w-full px-3.5 py-2.5 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:bg-white focus:border-[#9B2326]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`participant-phone-${idx}`}
                          className="block text-sm font-medium text-[#171513] mb-1"
                        >
                          {screening.guestPhoneLabel}
                        </label>
                        <input
                          id={`participant-phone-${idx}`}
                          type="tel"
                          required
                          value={p.phone}
                          onChange={(e) => updateParticipant(idx, 'phone', e.target.value)}
                          placeholder="+91 98765 43210"
                          className="w-full px-3.5 py-2.5 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:bg-white focus:border-[#9B2326]"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {screening.seatingNotice && (
                <div className="bg-[#FAF8F3] border border-[#E6DFD1] rounded-lg p-3.5 text-xs text-[#35312D] leading-relaxed">
                  <span className="font-semibold text-[#143628]">First-Come, First-Served Seating: </span>
                  {screening.seatingNotice}
                </div>
              )}

              {error && <p className="text-sm text-rose-700">{error}</p>}

              <div className="pt-2 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <p className="text-xs text-[#6E675F]">Total Admission</p>
                  <p className="text-2xl font-display font-semibold text-[#171513] tabular-nums">
                    {screening.currencySymbol}
                    {totalAmount}{' '}
                    <span className="text-xs font-sans font-normal text-[#6E675F]">
                      ({ticketCount} × {screening.currencySymbol}
                      {screening.ticketPrice})
                    </span>
                  </p>
                </div>
                <button
                  type="submit"
                  disabled={maxBookable === 0}
                  className="inline-flex items-center gap-2 px-6 py-3 bg-[#9B2326] text-white text-sm font-medium rounded-lg hover:bg-[#821C1F] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Proceed to Payment QR</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </form>

            <div className="lg:col-span-5 bg-white border border-[#DFD7C8] rounded-xl overflow-hidden flex flex-col">
              <div className="h-52 relative bg-[#171513]">
                <img
                  src={screening.venueBannerUrl}
                  alt={screening.auditorium}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent" />
                <div className="absolute bottom-4 left-5 right-5 text-white">
                  <p className="text-xs uppercase tracking-widest text-[#E4DDD0]">
                    Open Seating Auditorium
                  </p>
                  <p className="text-lg font-display font-semibold mt-0.5">{screening.auditorium}</p>
                </div>
              </div>

              <div className="p-6 flex-1 flex flex-col justify-between space-y-5">
                <div className="space-y-4">
                  <h3 className="text-base font-semibold text-[#171513]">
                    {screening.howItWorksHeading}
                  </h3>
                  <ol className="space-y-3 text-sm text-[#57534E]">
                    <li className="flex gap-3">
                      <span className="font-mono text-xs font-semibold text-[#9B2326] pt-0.5">01</span>
                      <span>{screening.howItWorksStep1}</span>
                    </li>
                    <li className="flex gap-3">
                      <span className="font-mono text-xs font-semibold text-[#9B2326] pt-0.5">02</span>
                      <span>{screening.howItWorksStep2}</span>
                    </li>
                    <li className="flex gap-3">
                      <span className="font-mono text-xs font-semibold text-[#9B2326] pt-0.5">03</span>
                      <span>{screening.howItWorksStep3}</span>
                    </li>
                  </ol>
                </div>

                <div className="pt-4 border-t border-[#EDE7DA] flex items-center justify-between text-xs text-[#6E675F]">
                  <span>{screening.showDate}</span>
                  <span>{screening.showTime}</span>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <form
            onSubmit={handleSubmitBooking}
            className="bg-white border border-[#DFD7C8] rounded-xl p-6 md:p-8"
          >
            <div className="flex flex-wrap items-center justify-between gap-4 pb-6 border-b border-[#EDE7DA]">
              <div>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setStep('participants');
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6E675F] hover:text-[#171513] mb-2"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Edit participant details</span>
                </button>
                <h3 className="text-2xl font-display font-semibold text-[#171513]">
                  Pay {screening.currencySymbol}
                  {totalAmount} &amp; Upload Payment Proof
                </h3>
                <p className="text-sm text-[#57534E] mt-1">
                  Registering{' '}
                  <span className="font-medium text-[#171513]">
                    {participants.map((p) => p.fullName).join(', ')}
                  </span>{' '}
                  · <span className="tabular-nums">{ticketCount}</span>{' '}
                  {ticketCount === 1 ? 'Ticket' : 'Tickets'} · First-Come, First-Served
                </p>
              </div>
              <div className="text-right">
                <p className="text-xs uppercase tracking-wider text-[#6E675F]">Amount Due</p>
                <p className="text-3xl font-display font-semibold text-[#9B2326] tabular-nums">
                  {screening.currencySymbol}
                  {totalAmount}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 pt-6">
              {/* Left: Organizer's Payment QR Code Space */}
              <div className="lg:col-span-5 bg-[#FAF8F3] border border-[#E6DFD1] rounded-xl p-6 flex flex-col items-center text-center">
                <p className="text-xs uppercase tracking-widest text-[#6E675F] font-semibold">
                  {screening.paymentQrHeading}
                </p>

                {activePaymentQr ? (
                  <div className="mt-4 bg-white p-3.5 border border-[#DFD7C8] rounded-xl">
                    <img
                      src={activePaymentQr}
                      alt="Organizer Payment QR Code"
                      referrerPolicy="no-referrer"
                      className="w-56 h-56 object-contain"
                    />
                  </div>
                ) : (
                  <div className="mt-4 w-56 h-56 bg-white border border-dashed border-[#C7BDA9] rounded-xl flex flex-col items-center justify-center p-5 text-center space-y-3">
                    <QrCode className="w-10 h-10 text-[#9E9588]" />
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-[#171513]">
                        Payment QR Slot Ready
                      </p>
                      <p className="text-xs text-[#6E675F] leading-relaxed">
                        The admin can upload a custom payment QR code or set a UPI ID in Admin Portal.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenOrganizerQrSetup}
                      className="text-xs font-medium text-[#9B2326] underline underline-offset-4 hover:text-[#78191B]"
                    >
                      Add Payment QR Code
                    </button>
                  </div>
                )}

                {screening.upiId && (
                  <div className="mt-5 w-full bg-white border border-[#DFD7C8] rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <div className="text-left min-w-0">
                      <p className="text-[11px] uppercase tracking-wider text-[#6E675F]">UPI ID</p>
                      <p className="text-sm font-mono text-[#171513] truncate">{screening.upiId}</p>
                    </div>
                    <button
                      type="button"
                      onClick={handleCopyUpi}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#FAF8F3] border border-[#D6CEBE] rounded-md text-[#171513] hover:bg-[#EFEAE0] shrink-0"
                    >
                      {copiedUpi ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#14532D]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                <p className="text-xs text-[#57534E] leading-relaxed mt-4">
                  {screening.paymentInstructions}
                </p>
              </div>

              {/* Right: Upload Screenshot OR Take Camera Photo */}
              <div className="lg:col-span-7 space-y-5">
                <div>
                  <label className="block text-sm font-semibold text-[#171513] mb-2">
                    Upload Payment Screenshot or Take Camera Photo
                  </label>
                  <p className="text-xs text-[#6E675F] mb-3">
                    Paid on your own phone? Upload the screenshot. Did a friend pay on their phone? Use the camera option to snap a photo of their confirmation screen.
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                    <label className="flex items-center justify-center gap-2 px-4 py-2.5 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-xs font-medium text-[#171513] cursor-pointer hover:bg-[#EFEAE0] transition-colors">
                      <ImagePlus className="w-4 h-4 text-[#143628]" />
                      <span>Choose Screenshot / File</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleScreenshotSelected(file);
                        }}
                        className="hidden"
                      />
                    </label>

                    <button
                      type="button"
                      onClick={() => setCameraModalOpen(true)}
                      className="flex items-center justify-center gap-2 px-4 py-2.5 bg-[#143628] text-white rounded-lg text-xs font-medium hover:bg-[#0E271D] transition-colors"
                    >
                      <Camera className="w-4 h-4" />
                      <span>Take Photo with Camera</span>
                    </button>
                  </div>

                  <label
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const file = e.dataTransfer.files?.[0];
                      if (file) handleScreenshotSelected(file);
                    }}
                    className="block border border-dashed border-[#C7BDA9] bg-[#FAF8F3] hover:bg-[#F3EFE6] rounded-xl p-5 text-center cursor-pointer transition-colors"
                  >
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleScreenshotSelected(file);
                      }}
                      className="hidden"
                    />
                    {screenshotDataUrl ? (
                      <div className="space-y-3">
                        <img
                          src={screenshotDataUrl}
                          alt="Uploaded payment proof preview"
                          referrerPolicy="no-referrer"
                          className="max-h-56 mx-auto rounded-lg border border-[#D6CEBE] object-contain"
                        />
                        <div className="flex items-center justify-center gap-2 text-xs text-[#14532D] font-medium">
                          <Check className="w-4 h-4" />
                          <span>
                            {screenshotName || 'Payment image attached'} · Click to replace
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="py-4 space-y-1.5">
                        <p className="text-sm font-medium text-[#171513]">
                          Or drag and drop a payment screenshot here
                        </p>
                        <p className="text-xs text-[#6E675F]">
                          Ensure the paid amount ({screening.currencySymbol}
                          {totalAmount}) and transaction ID are clearly visible
                        </p>
                      </div>
                    )}
                  </label>
                </div>

                <div>
                  <label
                    htmlFor="upiReference"
                    className="block text-sm font-medium text-[#171513] mb-1.5"
                  >
                    UTR / Transaction Reference Number (Optional)
                  </label>
                  <input
                    id="upiReference"
                    type="text"
                    value={upiReference}
                    onChange={(e) => setUpiReference(e.target.value)}
                    placeholder="e.g. 432198765432"
                    className="w-full px-3.5 py-2.5 bg-[#FAF8F3] border border-[#D6CEBE] rounded-lg text-sm font-mono text-[#171513] focus:outline-none focus:bg-white focus:border-[#9B2326]"
                  />
                </div>

                {error && (
                  <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-lg text-sm text-rose-800">
                    {error}
                  </div>
                )}

                <div className="pt-2 flex flex-wrap items-center justify-between gap-4">
                  <p className="text-xs text-[#6E675F] max-w-sm">
                    Submitting saves your booking to the cloud database and notifies the admin right away. As soon as the admin approves, {ticketCount} single-use entry QR pass{ticketCount > 1 ? 'es' : ''} will appear on your screen.
                  </p>
                  <button
                    type="submit"
                    disabled={submitting || !screenshotDataUrl}
                    className="inline-flex items-center gap-2 px-6 py-3 bg-[#9B2326] text-white text-sm font-medium rounded-lg hover:bg-[#821C1F] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    {submitting ? (
                      <>
                        <Upload className="w-4 h-4 animate-bounce" />
                        <span>Saving to Cloud...</span>
                      </>
                    ) : (
                      <>
                        <Ticket className="w-4 h-4" />
                        <span>Submit Proof for Approval</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </form>
        )}
      </div>

      <CameraCaptureModal
        isOpen={cameraModalOpen}
        onClose={() => setCameraModalOpen(false)}
        onCapture={(dataUrl, label) => {
          setScreenshotDataUrl(dataUrl);
          setScreenshotName(label);
          setError(null);
        }}
      />
    </section>
  );
};
