import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Clock,
  Download,
  Printer,
  RefreshCw,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import type { IndividualTicketPass, PublicBookingPass, ScreeningConfig } from '../types';
import {
  fetchPassByLookupToken,
  renderQrDataUrlFromPayload,
  resubmitGuestPaymentProof,
  subscribePassByLookupToken,
} from '../utils/firestoreService';
import { fileToOptimizedDataUrl } from '../utils/imageUtils';
import { CameraCaptureModal } from './CameraCaptureModal';

interface EntryPassCardProps {
  pass: PublicBookingPass;
  screening: ScreeningConfig;
  onPassUpdated?: (updated: PublicBookingPass) => void;
  onBookAnother?: () => void;
}

export const EntryPassCard: React.FC<EntryPassCardProps> = ({
  pass,
  screening,
  onPassUpdated,
  onBookAnother,
}) => {
  const [resubmitting, setResubmitting] = useState(false);
  const [resubmitError, setResubmitError] = useState<string | null>(null);
  const [retryRef, setRetryRef] = useState(pass.upiReference || '');
  const [retryPreview, setRetryPreview] = useState<string | null>(null);
  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [renderedQrs, setRenderedQrs] = useState<Record<string, string>>({});
  const onPassUpdatedRef = useRef(onPassUpdated);
  const lastPassSignatureRef = useRef<string>('');

  useEffect(() => {
    onPassUpdatedRef.current = onPassUpdated;
  }, [onPassUpdated]);

  const refreshPassStatus = useCallback(async () => {
    if (!pass.lookupToken) return;
    setCheckingStatus(true);
    try {
      const updated = await fetchPassByLookupToken(pass.lookupToken);
      if (updated && onPassUpdatedRef.current) {
        onPassUpdatedRef.current(updated);
      }
    } finally {
      setCheckingStatus(false);
    }
  }, [pass.lookupToken]);

  // Subscribe to real-time Firestore pass updates (primitive lookupToken dep prevents re-subscribe loops)
  useEffect(() => {
    if (!pass.lookupToken) return;
    const unsubscribe = subscribePassByLookupToken(pass.lookupToken, (updated) => {
      const signature = JSON.stringify({
        status: updated.status,
        admittedAt: updated.admittedAt,
        upiReference: updated.upiReference,
        tickets: updated.tickets.map((t) => `${t.ticketId}:${t.status}:${t.admittedAt || ''}`),
      });
      if (signature === lastPassSignatureRef.current) return;
      lastPassSignatureRef.current = signature;
      if (onPassUpdatedRef.current) {
        onPassUpdatedRef.current(updated);
      }
    });
    return () => unsubscribe();
  }, [pass.lookupToken]);

  const tickets: IndividualTicketPass[] = useMemo(
    () =>
      pass.tickets && pass.tickets.length > 0
        ? pass.tickets
        : [
            {
              ticketId: `${pass.id}-01`,
              ticketNumber: 1,
              passCode: pass.passCode,
              participantName: pass.guestName,
              participantRegisterNumber: pass.registerNumber || '',
              participantEmail: pass.guestEmail || '',
              participantPhone: pass.guestPhone || '',
              seatingPolicy: pass.seatingPolicy || 'First-Come, First-Served',
              entryQrDataUrl: pass.entryQrDataUrl,
              qrPayload: null,
              status: pass.status,
              admittedAt: pass.admittedAt,
            },
          ],
    [
      pass.tickets,
      pass.id,
      pass.passCode,
      pass.guestName,
      pass.registerNumber,
      pass.guestEmail,
      pass.guestPhone,
      pass.seatingPolicy,
      pass.entryQrDataUrl,
      pass.status,
      pass.admittedAt,
    ]
  );

  // Render QR PNG data URLs from compact qrPayload stored in Firestore
  useEffect(() => {
    let cancelled = false;
    const generateMissingQrs = async () => {
      const next: Record<string, string> = {};
      for (const t of tickets) {
        if (t.entryQrDataUrl) {
          next[t.ticketId] = t.entryQrDataUrl;
        } else if (t.qrPayload && (t.status === 'issued' || t.status === 'admitted')) {
          try {
            next[t.ticketId] = await renderQrDataUrlFromPayload(t.qrPayload);
          } catch {
            // Ignore single QR error
          }
        }
      }
      if (!cancelled) {
        setRenderedQrs(next);
      }
    };
    void generateMissingQrs();
    return () => {
      cancelled = true;
    };
  }, [tickets]);

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setResubmitError(null);
    try {
      const dataUrl = await fileToOptimizedDataUrl(file, { maxDimension: 1200 });
      setRetryPreview(dataUrl);
    } catch (err) {
      setResubmitError(err instanceof Error ? err.message : 'Unable to read image.');
    }
  };

  const handleResubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!retryPreview) {
      setResubmitError('Please attach a clearer screenshot or camera photo first.');
      return;
    }
    if (!pass.lookupToken) {
      setResubmitError('Missing pass token. Please look up your booking again.');
      return;
    }
    setResubmitting(true);
    setResubmitError(null);
    try {
      await resubmitGuestPaymentProof({
        bookingId: pass.id,
        lookupToken: pass.lookupToken,
        paymentScreenshot: retryPreview,
        upiReference: retryRef,
      });
      setRetryPreview(null);
      await refreshPassStatus();
    } catch (err) {
      setResubmitError(err instanceof Error ? err.message : 'Submission failed.');
    } finally {
      setResubmitting(false);
    }
  };

  const downloadSingleTicketPng = async (ticket: IndividualTicketPass) => {
    let qrSrc = ticket.entryQrDataUrl || renderedQrs[ticket.ticketId];
    if (!qrSrc && ticket.qrPayload) {
      qrSrc = await renderQrDataUrlFromPayload(ticket.qrPayload);
    }
    if (!qrSrc) return;

    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 1180;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#FAF8F3';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.strokeStyle = '#D6CEBE';
    ctx.lineWidth = 4;
    ctx.strokeRect(28, 28, canvas.width - 56, canvas.height - 56);

    ctx.fillStyle = '#143628';
    ctx.fillRect(28, 28, canvas.width - 56, 145);

    ctx.fillStyle = '#E4DDD0';
    ctx.font = '600 17px sans-serif';
    ctx.fillText(
      `${screening.siteName.toUpperCase()}  ·  PASS ${ticket.ticketNumber} OF ${pass.ticketCount}  ·  SINGLE ENTRY`,
      64,
      78
    );

    ctx.fillStyle = '#FAF8F3';
    ctx.font = 'bold 36px Georgia, serif';
    ctx.fillText(screening.title.slice(0, 34), 64, 132);

    ctx.fillStyle = '#57534E';
    ctx.font = '500 20px sans-serif';
    ctx.fillText(`${screening.showDate}  ·  ${screening.showTime}`, 64, 224);
    ctx.fillText(`${screening.auditorium}  ·  ${screening.collegeAddress || screening.venueAddress}`, 64, 258);

    ctx.strokeStyle = '#E4DDD0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(64, 290);
    ctx.lineTo(canvas.width - 64, 290);
    ctx.stroke();

    ctx.fillStyle = '#78716C';
    ctx.font = '600 16px sans-serif';
    ctx.fillText('PARTICIPANT NAME', 64, 336);
    ctx.fillText((screening.registerNumberLabel || 'REGISTER NO.').toUpperCase(), 420, 336);
    ctx.fillText('SEATING', 670, 336);

    ctx.fillStyle = '#171513';
    ctx.font = '600 24px sans-serif';
    ctx.fillText(ticket.participantName.slice(0, 22), 64, 372);
    ctx.font = '600 22px monospace';
    ctx.fillText((ticket.participantRegisterNumber || '-').slice(0, 18), 420, 372);
    ctx.font = '600 20px sans-serif';
    ctx.fillText('Open Seating', 670, 372);

    ctx.fillStyle = '#78716C';
    ctx.font = '600 16px sans-serif';
    ctx.fillText('UNIQUE PASS CODE', 64, 434);
    ctx.fillText('TICKET ID', 420, 434);
    ctx.fillText('BOOKING ID', 670, 434);

    ctx.fillStyle = '#9B2326';
    ctx.font = 'bold 28px monospace';
    ctx.fillText(ticket.passCode, 64, 470);
    ctx.fillStyle = '#171513';
    ctx.font = '600 24px monospace';
    ctx.fillText(ticket.ticketId, 420, 470);
    ctx.fillText(pass.id, 670, 470);

    const qrImg = new Image();
    qrImg.onload = () => {
      const qrSize = 440;
      const qrX = (canvas.width - qrSize) / 2;
      const qrY = 525;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(qrX - 24, qrY - 24, qrSize + 48, qrSize + 48);
      ctx.strokeStyle = '#D6CEBE';
      ctx.lineWidth = 2;
      ctx.strokeRect(qrX - 24, qrY - 24, qrSize + 48, qrSize + 48);

      ctx.drawImage(qrImg, qrX, qrY, qrSize, qrSize);

      ctx.fillStyle = '#14532D';
      ctx.font = '600 20px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('SINGLE-USE AUDITORIUM ENTRY QR CODE', canvas.width / 2, 1040);

      ctx.fillStyle = '#57534E';
      ctx.font = '400 17px sans-serif';
      ctx.fillText(
        'First-come, first-served seating. Once scanned at the auditorium gate, this QR expires.',
        canvas.width / 2,
        1078
      );
      if (pass.upiReference) {
        ctx.fillText(`Payment Ref: ${pass.upiReference}`, canvas.width / 2, 1110);
      }

      const link = document.createElement('a');
      link.download = `${ticket.passCode}-${ticket.participantRegisterNumber || 'pass'}.png`;
      link.href = canvas.toDataURL('image/png');
      link.click();
    };
    qrImg.src = qrSrc;
  };

  const isIssued = pass.status === 'issued' || pass.status === 'admitted';

  return (
    <div className="bg-white border border-[#DFD7C8] rounded-xl overflow-hidden">
      {/* Summary Header */}
      <div className="bg-[#143628] text-[#FAF8F3] px-6 py-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-widest text-[#D6CEBE]">
            Reservation {pass.id} · {pass.ticketCount}{' '}
            {pass.ticketCount === 1 ? 'Single-Use Pass' : 'Separate Single-Use Passes'}
          </p>
          <h3 className="text-2xl font-display font-semibold mt-1">{screening.title}</h3>
        </div>
        <div className="text-right">
          <div className="inline-flex items-center gap-2 text-sm font-medium">
            {pass.status === 'issued' && (
              <>
                <CheckCircle2 className="w-4 h-4 text-emerald-300" />
                <span className="text-emerald-200">Approved &amp; QR Issued</span>
              </>
            )}
            {pass.status === 'admitted' && (
              <>
                <CheckCircle2 className="w-4 h-4 text-sky-300" />
                <span className="text-sky-200">All Guests Admitted</span>
              </>
            )}
            {pass.status === 'pending_review' && (
              <>
                <Clock className="w-4 h-4 text-amber-300" />
                <span className="text-amber-200">Awaiting Admin Payment Approval</span>
              </>
            )}
            {pass.status === 'revoked' && (
              <>
                <ShieldAlert className="w-4 h-4 text-rose-300" />
                <span className="text-rose-200">Pass Revoked by Admin</span>
              </>
            )}
          </div>
          <p className="text-xs text-[#D6CEBE] font-mono tabular-nums mt-0.5">
            {pass.currencySymbol}
            {pass.totalAmount} · {pass.guestName}
            {pass.registerNumber ? ` · ${pass.registerNumber}` : ''}
          </p>
        </div>
      </div>

      <div className="p-6 md:p-8 space-y-6">
        {/* Status & Door Policy Note */}
        <div className="bg-[#FAF8F3] border border-[#E6DFD1] rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xs uppercase tracking-wider text-[#6E675F] font-semibold">
              {pass.status === 'pending_review'
                ? 'Admin Payment Verification Required'
                : 'Door Entry & First-Come, First-Served Seating'}
            </p>
            <p className="text-sm text-[#171513] leading-relaxed">
              {pass.status === 'revoked'
                ? 'This booking was revoked by the admin because the payment could not be verified or the pass was cancelled. No QR code is active.'
                : pass.status === 'pending_review'
                ? 'Your booking is saved safely in the cloud database. Even if your Wi-Fi changes or the page reloads, your single-use QR pass(es) will appear automatically as soon as the admin approves your payment.'
                : pass.aiVerification.auditoriumNote}
            </p>
            <p className="text-xs text-[#6E675F]">{screening.seatingNotice}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0 no-print">
            {pass.status === 'pending_review' && (
              <button
                type="button"
                onClick={refreshPassStatus}
                disabled={checkingStatus}
                className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-[#D6CEBE] text-[#171513] text-xs font-medium rounded-lg hover:bg-[#EFEAE0] disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? 'animate-spin' : ''}`} />
                <span>{checkingStatus ? 'Checking...' : 'Check Approval Status'}</span>
              </button>
            )}
            {isIssued && (
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-[#D6CEBE] text-[#171513] text-xs font-medium rounded-lg hover:bg-[#EFEAE0]"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print All {pass.ticketCount}</span>
              </button>
            )}
            {onBookAnother && (
              <button
                type="button"
                onClick={onBookAnother}
                className="text-xs font-medium text-[#6E675F] hover:text-[#171513] underline underline-offset-4 px-2 py-2"
              >
                Book more passes
              </button>
            )}
          </div>
        </div>

        {/* Pending Re-upload Flow */}
        {pass.status === 'pending_review' && (
          <form
            onSubmit={handleResubmit}
            className="border border-amber-200 bg-amber-50/70 rounded-lg p-4 space-y-3"
          >
            <p className="text-sm font-medium text-amber-950">
              Pending Approval — Need to upload a clearer payment screenshot or replace your image?
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="flex items-center justify-center gap-2 px-4 py-2.5 bg-white border border-[#D6CEBE] rounded-lg text-xs font-medium text-[#171513] cursor-pointer hover:bg-[#FAF8F3]">
                <Upload className="w-4 h-4" />
                <span>{retryPreview ? 'New Image Ready' : 'Replace Screenshot'}</span>
                <input type="file" accept="image/*" onChange={handleFilePick} className="hidden" />
              </label>
              <button
                type="button"
                onClick={() => setCameraModalOpen(true)}
                className="flex items-center justify-center gap-2 px-4 py-2.5 bg-[#143628] text-white rounded-lg text-xs font-medium hover:bg-[#0E271D]"
              >
                <Camera className="w-4 h-4" />
                <span>Retake Camera Photo</span>
              </button>
              <input
                type="text"
                value={retryRef}
                onChange={(e) => setRetryRef(e.target.value)}
                placeholder="UTR / Transaction ID (optional)"
                className="px-3.5 py-2 bg-white border border-[#D6CEBE] rounded-lg text-sm text-[#171513] focus:outline-none focus:border-[#9B2326]"
              />
            </div>
            {resubmitError && <p className="text-xs text-rose-700">{resubmitError}</p>}
            {retryPreview && (
              <button
                type="submit"
                disabled={resubmitting}
                className="inline-flex items-center gap-2 px-4 py-2 bg-[#9B2326] text-white text-sm font-medium rounded-lg hover:bg-[#821C1F] disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${resubmitting ? 'animate-spin' : ''}`} />
                <span>{resubmitting ? 'Updating...' : 'Update Payment Proof & Notify Admin'}</span>
              </button>
            )}
          </form>
        )}

        {/* Individual Single-Use Tickets Grid */}
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h4 className="text-sm font-semibold text-[#171513]">
              Registered Participants &amp; Entry QR Passes ({tickets.length})
            </h4>
            <p className="text-xs text-[#6E675F]">
              Each pass admits 1 registered participant · First-come, first-served open seating.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {tickets.map((ticket) => {
              const qrSrc = ticket.entryQrDataUrl || renderedQrs[ticket.ticketId] || null;
              return (
                <div
                  key={ticket.ticketId}
                  className="border border-[#DFD7C8] bg-[#FAF8F3] rounded-xl p-5 flex items-center justify-between gap-4"
                >
                  <div className="space-y-2 min-w-0 flex-1">
                    <div className="text-xs uppercase tracking-wider text-[#6E675F]">
                      Pass {ticket.ticketNumber} of {pass.ticketCount} ·{' '}
                      <span className="font-medium text-[#143628]">First-Come, First-Served</span>
                    </div>

                    <div>
                      <p className="text-base font-semibold text-[#171513] truncate">
                        {ticket.participantName}
                      </p>
                      {ticket.participantRegisterNumber && (
                        <p className="text-xs font-mono text-[#57534E]">
                          {screening.registerNumberLabel}: {ticket.participantRegisterNumber}
                        </p>
                      )}
                      {(ticket.participantPhone || ticket.participantEmail) && (
                        <p className="text-[11px] text-[#6E675F] truncate">
                          {[ticket.participantPhone, ticket.participantEmail]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      )}
                      <p className="text-xs font-mono font-semibold text-[#9B2326] tracking-wide mt-1 tabular-nums">
                        {ticket.passCode}
                      </p>
                    </div>

                    <div className="text-xs">
                      {ticket.status === 'issued' && (
                        <span className="text-[#14532D] font-medium">
                          Approved · 1 Auditorium Entry
                        </span>
                      )}
                      {ticket.status === 'admitted' && (
                        <span className="text-sky-800 font-medium">
                          Used / Admitted{' '}
                          {ticket.admittedAt
                            ? `at ${new Date(ticket.admittedAt).toLocaleTimeString()}`
                            : ''}
                        </span>
                      )}
                      {ticket.status === 'pending_review' && (
                        <span className="text-amber-800 font-medium">
                          Waiting for Admin Approval
                        </span>
                      )}
                      {ticket.status === 'revoked' && (
                        <span className="text-rose-700 font-medium">Revoked by Admin</span>
                      )}
                    </div>

                    {qrSrc && (ticket.status === 'issued' || ticket.status === 'admitted') && (
                      <button
                        type="button"
                        onClick={() => downloadSingleTicketPng(ticket)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#D6CEBE] text-xs font-medium text-[#171513] rounded-lg hover:bg-[#EFEAE0] no-print"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download Pass #{ticket.ticketNumber}</span>
                      </button>
                    )}
                  </div>

                  <div className="shrink-0 bg-white border border-[#DFD7C8] rounded-lg p-2 flex flex-col items-center justify-center w-32 h-32 text-center">
                    {qrSrc && (ticket.status === 'issued' || ticket.status === 'admitted') ? (
                      <img
                        src={qrSrc}
                        alt={`Entry QR for ${ticket.passCode}`}
                        referrerPolicy="no-referrer"
                        className={`w-full h-full object-contain ${
                          ticket.status === 'admitted' ? 'opacity-40 grayscale' : ''
                        }`}
                      />
                    ) : ticket.status === 'revoked' ? (
                      <div className="space-y-1 px-1">
                        <ShieldAlert className="w-7 h-7 text-rose-700 mx-auto" />
                        <p className="text-[10px] font-medium text-rose-700">Revoked</p>
                      </div>
                    ) : (
                      <div className="space-y-1 px-1">
                        <Clock className="w-7 h-7 text-amber-700 mx-auto" />
                        <p className="text-[10px] font-medium text-amber-800 leading-tight">
                          QR Issued on Admin Approval
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <CameraCaptureModal
        isOpen={cameraModalOpen}
        onClose={() => setCameraModalOpen(false)}
        onCapture={(dataUrl) => {
          setRetryPreview(dataUrl);
          setResubmitError(null);
        }}
      />
    </div>
  );
};
