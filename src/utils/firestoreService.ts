import QRCode from 'qrcode';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { DEFAULT_SCREENING, DEFAULT_TEAM_CODES, OPEN_SEATING_LABEL } from '../defaults';
import { db, handleFirestoreError, OperationType, OWNER_ADMIN_EMAIL } from '../firebase';
import type {
  AdminMemberRecord,
  AdminSettingsConfig,
  AiVerificationInfo,
  BookingStatus,
  CheckInResult,
  IndividualTicketPass,
  OrganizerBookingRecord,
  OrganizerStats,
  ParticipantInfo,
  PublicBookingPass,
  ScreeningConfig,
  TeamCodeRecord,
} from '../types';

function toIsoString(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof (val as { toDate?: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  return new Date().toISOString();
}

function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function generateUpiPaymentQr(
  upiId: string,
  displayName: string,
  amount: number,
  title: string,
  ticketCount: number,
  currency = 'INR'
): Promise<string | null> {
  if (!upiId.trim()) return null;
  const upiUri = `upi://pay?pa=${encodeURIComponent(upiId.trim())}&pn=${encodeURIComponent(
    displayName || title
  )}&am=${amount}&cu=${currency}&tn=${encodeURIComponent(`${title} (${ticketCount} Tickets)`)}`;
  return QRCode.toDataURL(upiUri, {
    width: 380,
    margin: 2,
    color: { dark: '#171513', light: '#FFFFFF' },
  });
}

export async function renderQrDataUrlFromPayload(qrPayload: string): Promise<string> {
  return QRCode.toDataURL(qrPayload, {
    width: 440,
    margin: 2,
    errorCorrectionLevel: 'H',
    color: {
      dark: '#171513',
      light: '#FAF8F3',
    },
  });
}

export function buildTicketQrPayload(params: {
  bookingId: string;
  ticketId: string;
  passCode: string;
  ticketNumber: number;
  totalInBooking: number;
  participantName: string;
  participantRegisterNumber: string;
}): string {
  return JSON.stringify({
    issuer: 'JNC_SCREENING',
    passCode: params.passCode,
    ticketId: params.ticketId,
    bookingId: params.bookingId,
    ticketNumber: params.ticketNumber,
    total: params.totalInBooking,
    guestName: params.participantName,
    registerNumber: params.participantRegisterNumber,
    seating: OPEN_SEATING_LABEL,
  });
}

function mergeScreeningWithDefaults(raw: Partial<ScreeningConfig> | undefined): ScreeningConfig {
  if (!raw) return { ...DEFAULT_SCREENING };
  const merged = { ...DEFAULT_SCREENING };
  (Object.keys(DEFAULT_SCREENING) as (keyof ScreeningConfig)[]).forEach((key) => {
    const val = raw[key];
    if (val !== undefined && val !== null) {
      (merged[key] as unknown) = val;
    }
  });
  return merged;
}

export async function fetchPublicScreening(): Promise<{
  screening: ScreeningConfig;
  seatsBooked: number;
  seatsRemaining: number;
  generatedUpiQrUrl: string | null;
}> {
  const path = 'screening/public';
  try {
    const snap = await getDoc(doc(db, 'screening', 'public'));
    const data = snap.exists()
      ? (snap.data() as Partial<ScreeningConfig> & { seatsBooked?: number })
      : undefined;
    const screening = mergeScreeningWithDefaults(data);
    const seatsBooked = typeof data?.seatsBooked === 'number' ? data.seatsBooked : 0;
    const seatsRemaining = Math.max(0, screening.totalSeats - seatsBooked);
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
    return { screening, seatsBooked, seatsRemaining, generatedUpiQrUrl };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function subscribePublicScreening(
  onUpdate: (data: {
    screening: ScreeningConfig;
    seatsBooked: number;
    seatsRemaining: number;
  }) => void,
  onError?: (err: Error) => void
): () => void {
  const path = 'screening/public';
  return onSnapshot(
    doc(db, 'screening', 'public'),
    (snap) => {
      const data = snap.exists()
        ? (snap.data() as Partial<ScreeningConfig> & { seatsBooked?: number })
        : undefined;
      const screening = mergeScreeningWithDefaults(data);
      const seatsBooked = typeof data?.seatsBooked === 'number' ? data.seatsBooked : 0;
      const seatsRemaining = Math.max(0, screening.totalSeats - seatsBooked);
      onUpdate({ screening, seatsBooked, seatsRemaining });
    },
    (error) => {
      if (onError) onError(error);
    }
  );
}

function buildPendingVerification(params: {
  guestName: string;
  ticketCount: number;
  expectedAmount: number;
  currencySymbol: string;
  upiReference: string;
}): AiVerificationInfo {
  return {
    verified: false,
    status: 'needs_review',
    extractedAmount: `${params.currencySymbol}${params.expectedAmount}`,
    extractedUtr: params.upiReference || 'Attached in screenshot',
    paymentApp: 'Payment Screenshot Uploaded',
    summary: 'Payment proof received and sent to the admin for verification.',
    auditoriumNote: `Thank you ${params.guestName} — your payment proof for ${params.ticketCount} pass(es) has been sent to the admin. Once approved, your single-use QR pass(es) will appear automatically. Seating is first-come, first-served.`,
    verifiedAt: '',
  };
}

function mapDocToBooking(raw: Record<string, unknown>): OrganizerBookingRecord {
  const createdAt = toIsoString(raw.createdAt);
  const participants = Array.isArray(raw.participants)
    ? (raw.participants as ParticipantInfo[])
    : [];
  const tickets = Array.isArray(raw.tickets)
    ? (raw.tickets as IndividualTicketPass[])
    : [];
  const status = (raw.status as BookingStatus) || 'pending_review';
  const totalAmount = Number(raw.totalAmount || 0);
  const currencySymbol = String(raw.currencySymbol || '₹');
  const upiReference = String(raw.upiReference || '');
  const guestName = String(raw.guestName || participants[0]?.fullName || 'Guest');

  return {
    id: String(raw.id || ''),
    passCode: String(raw.passCode || ''),
    lookupToken: String(raw.lookupToken || ''),
    guestName,
    registerNumber: String(raw.registerNumber || participants[0]?.registerNumber || ''),
    guestEmail: String(raw.guestEmail || participants[0]?.email || ''),
    guestPhone: String(raw.guestPhone || participants[0]?.phone || ''),
    ticketCount: Number(raw.ticketCount || participants.length || 1),
    participants,
    seatingPolicy: String(raw.seatingPolicy || OPEN_SEATING_LABEL),
    tickets,
    totalAmount,
    currencySymbol,
    upiReference,
    aiVerification:
      status === 'issued' || status === 'admitted'
        ? {
            verified: true,
            status: 'verified',
            extractedAmount: `${currencySymbol}${totalAmount}`,
            extractedUtr: upiReference || 'Attached in screenshot',
            paymentApp: 'Verified by Admin',
            summary: 'Payment verified and approved by screening admin.',
            auditoriumNote: `Payment approved! ${tickets.length} single-use entry QR pass(es) ready. Seating is first-come, first-served.`,
            verifiedAt: toIsoString(raw.updatedAt),
          }
        : buildPendingVerification({
            guestName,
            ticketCount: Number(raw.ticketCount || 1),
            expectedAmount: totalAmount,
            currencySymbol,
            upiReference,
          }),
    entryQrDataUrl: null,
    status,
    reviewedBy: String(raw.reviewedBy || ''),
    admittedAt: raw.admittedAt ? String(raw.admittedAt) : null,
    createdAt,
    paymentScreenshot: '',
    hasScreenshot: Boolean(raw.hasScreenshot ?? true),
  };
}

function mapPassLookupDocToPublicPass(raw: Record<string, unknown>): PublicBookingPass {
  const status = (raw.status as BookingStatus) || 'pending_review';
  const totalAmount = Number(raw.totalAmount || 0);
  const currencySymbol = String(raw.currencySymbol || '₹');
  const upiReference = String(raw.upiReference || '');
  const guestName = String(raw.guestName || 'Guest');
  const tickets = Array.isArray(raw.tickets)
    ? (raw.tickets as IndividualTicketPass[]).map((t) => ({
        ...t,
        participantEmail: t.participantEmail || '',
        participantPhone: t.participantPhone || '',
        entryQrDataUrl: t.entryQrDataUrl ?? null,
      }))
    : [];

  return {
    id: String(raw.bookingId || ''),
    passCode: String(raw.passCode || ''),
    guestName,
    registerNumber: String(raw.registerNumber || ''),
    guestEmail: '',
    guestPhone: '',
    ticketCount: Number(raw.ticketCount || tickets.length || 1),
    participants: tickets.map((t, idx) => ({
      participantNumber: t.ticketNumber || idx + 1,
      fullName: t.participantName,
      registerNumber: t.participantRegisterNumber || '',
      email: '',
      phone: '',
    })),
    seatingPolicy: String(raw.seatingPolicy || OPEN_SEATING_LABEL),
    tickets,
    totalAmount,
    currencySymbol,
    upiReference,
    aiVerification: {
      verified: status === 'issued' || status === 'admitted',
      status: status === 'issued' || status === 'admitted' ? 'verified' : 'needs_review',
      extractedAmount: `${currencySymbol}${totalAmount}`,
      extractedUtr: upiReference || 'Attached in screenshot',
      paymentApp: status === 'issued' || status === 'admitted' ? 'Verified by Admin' : 'Pending Review',
      summary:
        status === 'issued' || status === 'admitted'
          ? 'Payment approved by screening admin.'
          : 'Awaiting admin payment review.',
      auditoriumNote: String(raw.auditoriumNote || ''),
      verifiedAt: status === 'issued' || status === 'admitted' ? toIsoString(raw.updatedAt) : '',
    },
    entryQrDataUrl: null,
    status,
    admittedAt: raw.admittedAt ? String(raw.admittedAt) : null,
    createdAt: toIsoString(raw.createdAt),
  };
}

export async function createCloudBooking(params: {
  screening: ScreeningConfig;
  participants: ParticipantInfo[];
  ticketCount: number;
  upiReference: string;
  paymentScreenshot: string;
}): Promise<{ booking: PublicBookingPass; lookupToken: string }> {
  const { screening, participants, ticketCount, upiReference, paymentScreenshot } = params;
  if (paymentScreenshot.length > 720000) {
    throw new Error('Payment image is too large. Please upload or capture a smaller photo.');
  }

  const bookingId = `BK-${Date.now().toString(36).toUpperCase().slice(-5)}${randomHex(2)}`;
  const lookupToken = randomHex(16);
  const cleanUpiRef = upiReference.trim().slice(0, 100);
  const totalAmount = ticketCount * screening.ticketPrice;
  const lead = participants[0];

  const tickets: IndividualTicketPass[] = participants.map((p, idx) => {
    const ticketNumber = idx + 1;
    return {
      ticketId: `${bookingId}-${String(ticketNumber).padStart(2, '0')}`,
      ticketNumber,
      passCode: `XMAS-${randomHex(4)}`,
      participantName: p.fullName.trim().slice(0, 100),
      participantRegisterNumber: p.registerNumber.trim().slice(0, 40),
      participantEmail: p.email.trim().slice(0, 160),
      participantPhone: p.phone.trim().slice(0, 32),
      seatingPolicy: OPEN_SEATING_LABEL,
      entryQrDataUrl: null,
      qrPayload: null,
      status: 'pending_review',
      admittedAt: null,
    };
  });

  const bookingPassCode = tickets[0].passCode;
  const pendingNote = `Thank you ${lead.fullName} — your payment proof for ${ticketCount} pass(es) has been sent to the admin. Once approved, your single-use QR pass(es) will appear automatically. Seating is first-come, first-served.`;

  let screeningDocExists = false;
  try {
    const screeningSnap = await getDoc(doc(db, 'screening', 'public'));
    screeningDocExists = screeningSnap.exists();
    if (screeningSnap.exists()) {
      const sData = screeningSnap.data() as { seatsBooked?: number; totalSeats?: number };
      const remaining = Math.max(
        0,
        (sData.totalSeats ?? screening.totalSeats) - (sData.seatsBooked ?? 0)
      );
      if (ticketCount > remaining) {
        throw new Error(`Only ${remaining} pass(es) remain for this screening.`);
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('remain for this screening')) {
      throw err;
    }
  }

  const bookingRef = doc(db, 'bookings', bookingId);
  const proofRef = doc(db, 'bookings', bookingId, 'private', 'proof');
  const lookupRef = doc(db, 'passLookup', lookupToken);

  const batch = writeBatch(db);
  batch.set(bookingRef, {
    id: bookingId,
    passCode: bookingPassCode,
    lookupToken,
    guestName: lead.fullName.trim().slice(0, 100),
    registerNumber: lead.registerNumber.trim().slice(0, 40),
    guestEmail: lead.email.trim().slice(0, 160),
    guestPhone: lead.phone.trim().slice(0, 32),
    ticketCount,
    participants: participants.map((p, idx) => ({
      participantNumber: idx + 1,
      fullName: p.fullName.trim().slice(0, 100),
      registerNumber: p.registerNumber.trim().slice(0, 40),
      email: p.email.trim().slice(0, 160),
      phone: p.phone.trim().slice(0, 32),
    })),
    seatingPolicy: OPEN_SEATING_LABEL,
    tickets,
    totalAmount,
    currencySymbol: screening.currencySymbol.slice(0, 8),
    upiReference: cleanUpiRef,
    hasScreenshot: true,
    status: 'pending_review',
    reviewedBy: '',
    admittedAt: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(proofRef, {
    bookingId,
    lookupToken,
    paymentScreenshot,
    upiReference: cleanUpiRef,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  batch.set(lookupRef, {
    bookingId,
    passCode: bookingPassCode,
    guestName: lead.fullName.trim().slice(0, 100),
    registerNumber: lead.registerNumber.trim().slice(0, 40),
    ticketCount,
    seatingPolicy: OPEN_SEATING_LABEL,
    tickets: tickets.map((t) => ({
      ticketId: t.ticketId,
      ticketNumber: t.ticketNumber,
      passCode: t.passCode,
      participantName: t.participantName,
      participantRegisterNumber: t.participantRegisterNumber,
      seatingPolicy: t.seatingPolicy,
      qrPayload: null,
      status: t.status,
      admittedAt: null,
    })),
    totalAmount,
    currencySymbol: screening.currencySymbol.slice(0, 8),
    upiReference: cleanUpiRef,
    status: 'pending_review',
    auditoriumNote: pendingNote,
    admittedAt: null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  if (screeningDocExists) {
    batch.update(doc(db, 'screening', 'public'), {
      seatsBooked: increment(ticketCount),
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `bookings/${bookingId}`);
  }

  // Index keys via SHA-256 hashes so guests can look up their passes without listing PII
  const rawKeys = new Set<string>();
  rawKeys.add(`bk:${bookingId.toLowerCase()}`);
  rawKeys.add(`pass:${bookingPassCode.toLowerCase()}`);
  for (const t of tickets) {
    rawKeys.add(`pass:${t.passCode.toLowerCase()}`);
    rawKeys.add(`tid:${t.ticketId.toLowerCase()}`);
  }
  for (const p of participants) {
    if (p.registerNumber.trim().length >= 2) {
      rawKeys.add(`reg:${p.registerNumber.trim().toLowerCase()}`);
    }
    if (p.email.trim().length >= 3) {
      rawKeys.add(`email:${p.email.trim().toLowerCase()}`);
    }
    const digits = p.phone.replace(/\D/g, '');
    if (digits.length >= 6) {
      rawKeys.add(`phone:${digits}`);
      if (digits.length >= 10) {
        rawKeys.add(`phone:${digits.slice(-10)}`);
      }
    }
  }

  await Promise.all(
    Array.from(rawKeys).map(async (rawKey) => {
      try {
        const keyHash = await sha256Hex(rawKey);
        const indexRef = doc(db, 'passIndex', keyHash);
        const existingSnap = await getDoc(indexRef);
        const currentTokens = existingSnap.exists()
          ? ((existingSnap.data().lookupTokens as string[]) || [])
          : [];
        const nextTokens = Array.from(new Set([...currentTokens, lookupToken])).slice(0, 10);
        if (existingSnap.exists()) {
          await updateDoc(indexRef, {
            lookupTokens: nextTokens,
            updatedAt: serverTimestamp(),
          });
        } else {
          await setDoc(indexRef, {
            lookupTokens: nextTokens,
            updatedAt: serverTimestamp(),
          });
        }
      } catch {
        // Non-fatal if an index key fails
      }
    })
  );

  // Best-effort 24/7 Google Sheets webhook append if configured on server
  fetch('/api/sheets-webhook/notify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bookingId,
      tickets: tickets.map((t) => ({
        bookingId,
        passCode: t.passCode,
        participantName: t.participantName,
        registerNumber: t.participantRegisterNumber,
        email: t.participantEmail,
        phone: t.participantPhone,
        ticketCount,
        totalAmount,
        upiReference: cleanUpiRef,
        status: t.status,
        createdAt: new Date().toISOString(),
      })),
    }),
  }).catch(() => {});

  const publicPass: PublicBookingPass = {
    id: bookingId,
    passCode: bookingPassCode,
    lookupToken,
    guestName: lead.fullName.trim(),
    registerNumber: lead.registerNumber.trim(),
    guestEmail: lead.email.trim(),
    guestPhone: lead.phone.trim(),
    ticketCount,
    participants,
    seatingPolicy: OPEN_SEATING_LABEL,
    tickets,
    totalAmount,
    currencySymbol: screening.currencySymbol,
    upiReference: cleanUpiRef,
    aiVerification: buildPendingVerification({
      guestName: lead.fullName,
      ticketCount,
      expectedAmount: totalAmount,
      currencySymbol: screening.currencySymbol,
      upiReference: cleanUpiRef,
    }),
    entryQrDataUrl: null,
    status: 'pending_review',
    admittedAt: null,
    createdAt: new Date().toISOString(),
  };

  return { booking: publicPass, lookupToken };
}

export async function fetchPassByLookupToken(
  lookupToken: string
): Promise<PublicBookingPass | null> {
  const path = `passLookup/${lookupToken}`;
  try {
    const snap = await getDoc(doc(db, 'passLookup', lookupToken));
    if (!snap.exists()) return null;
    const pass = mapPassLookupDocToPublicPass(snap.data() as Record<string, unknown>);
    pass.lookupToken = lookupToken;
    return pass;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function subscribePassByLookupToken(
  lookupToken: string,
  onPass: (pass: PublicBookingPass) => void,
  onNotFound?: () => void
): () => void {
  const path = `passLookup/${lookupToken}`;
  return onSnapshot(
    doc(db, 'passLookup', lookupToken),
    (snap) => {
      if (!snap.exists()) {
        if (onNotFound) onNotFound();
        return;
      }
      const pass = mapPassLookupDocToPublicPass(snap.data() as Record<string, unknown>);
      pass.lookupToken = lookupToken;
      onPass(pass);
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    }
  );
}

export async function resubmitGuestPaymentProof(params: {
  bookingId: string;
  lookupToken: string;
  paymentScreenshot: string;
  upiReference: string;
}): Promise<void> {
  const { bookingId, lookupToken, paymentScreenshot, upiReference } = params;
  if (paymentScreenshot.length > 720000) {
    throw new Error('Payment image is too large. Please capture a smaller image.');
  }
  const cleanRef = upiReference.trim().slice(0, 100);
  const proofPath = `bookings/${bookingId}/private/proof`;
  try {
    await updateDoc(doc(db, 'bookings', bookingId, 'private', 'proof'), {
      paymentScreenshot,
      upiReference: cleanRef,
      updatedAt: serverTimestamp(),
    });
    await updateDoc(doc(db, 'passLookup', lookupToken), {
      upiReference: cleanRef,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, proofPath);
  }
}

export async function lookupPassesByQuery(queryText: string): Promise<PublicBookingPass[]> {
  const normalized = queryText.trim().toLowerCase();
  const digits = normalized.replace(/\D/g, '');
  const candidateKeys = [
    `pass:${normalized}`,
    `bk:${normalized}`,
    `tid:${normalized}`,
    `reg:${normalized}`,
    `email:${normalized}`,
  ];
  if (digits.length >= 6) {
    candidateKeys.push(`phone:${digits}`);
    if (digits.length >= 10) {
      candidateKeys.push(`phone:${digits.slice(-10)}`);
    }
  }

  const hashes = await Promise.all(candidateKeys.map((k) => sha256Hex(k)));
  const tokenSet = new Set<string>();

  await Promise.all(
    hashes.map(async (hash) => {
      try {
        const snap = await getDoc(doc(db, 'passIndex', hash));
        if (snap.exists()) {
          const list = snap.data().lookupTokens;
          if (Array.isArray(list)) {
            for (const tok of list) {
              if (typeof tok === 'string') tokenSet.add(tok);
            }
          }
        }
      } catch {
        // Ignore single miss
      }
    })
  );

  if (tokenSet.size === 0) return [];

  const passes = await Promise.all(
    Array.from(tokenSet).map(async (tok) => {
      try {
        return await fetchPassByLookupToken(tok);
      } catch {
        return null;
      }
    })
  );

  return passes.filter((p): p is PublicBookingPass => p !== null);
}

// --- Admin Authentication & Team Code Access ---

export async function checkAdminStatus(user: User): Promise<{
  isAdmin: boolean;
  isOwner: boolean;
  member: AdminMemberRecord | null;
}> {
  const isOwner = Boolean(
    user.emailVerified && user.email?.toLowerCase() === OWNER_ADMIN_EMAIL.toLowerCase()
  );
  if (isOwner) {
    return {
      isAdmin: true,
      isOwner: true,
      member: {
        uid: user.uid,
        email: user.email || OWNER_ADMIN_EMAIL,
        teamLabel: 'Primary Organizer',
        codeUsed: 'OWNER',
        grantedAt: new Date().toISOString(),
      },
    };
  }
  try {
    const snap = await getDoc(doc(db, 'admins', user.uid));
    if (snap.exists()) {
      const data = snap.data();
      return {
        isAdmin: true,
        isOwner: false,
        member: {
          uid: String(data.uid || user.uid),
          email: String(data.email || user.email || ''),
          teamLabel: String(data.teamLabel || 'Team Member'),
          codeUsed: String(data.codeUsed || ''),
          grantedAt: toIsoString(data.grantedAt),
        },
      };
    }
    return { isAdmin: false, isOwner: false, member: null };
  } catch {
    return { isAdmin: false, isOwner: false, member: null };
  }
}

export async function unlockTeamMemberWithSecretCode(
  user: User,
  rawSecretCode: string
): Promise<AdminMemberRecord> {
  const codeUsed = rawSecretCode.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{4,40}$/.test(codeUsed)) {
    throw new Error('Secret code format is invalid.');
  }
  const path = `admins/${user.uid}`;
  try {
    await setDoc(doc(db, 'admins', user.uid), {
      uid: user.uid,
      email: (user.email || '').slice(0, 160),
      teamLabel: `Team (${codeUsed})`,
      codeUsed,
      grantedAt: serverTimestamp(),
    });
    return {
      uid: user.uid,
      email: user.email || '',
      teamLabel: `Team (${codeUsed})`,
      codeUsed,
      grantedAt: new Date().toISOString(),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.toLowerCase().includes('permission') || message.toLowerCase().includes('insufficient')) {
      throw new Error('That secret code is invalid or has been deactivated by the primary admin.');
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function ensureOwnerBootstrap(bookings: OrganizerBookingRecord[]): Promise<void> {
  // 1. Ensure /screening/public exists
  try {
    const screeningRef = doc(db, 'screening', 'public');
    const snap = await getDoc(screeningRef);
    const activeBooked = bookings
      .filter((b) => b.status !== 'revoked')
      .reduce((sum, b) => sum + b.ticketCount, 0);

    if (!snap.exists()) {
      await setDoc(screeningRef, {
        ...DEFAULT_SCREENING,
        seatsBooked: activeBooked,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'screening/public');
  }

  // 2. Ensure the 3 default team secret codes exist if empty
  try {
    const existingCodes = await getDocs(query(collection(db, 'teamCodes'), limit(10)));
    if (existingCodes.empty) {
      const batch = writeBatch(db);
      for (const item of DEFAULT_TEAM_CODES) {
        batch.set(doc(db, 'teamCodes', item.code), {
          code: item.code,
          label: item.label,
          active: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'teamCodes');
  }

  // 3. Ensure /adminSettings/config exists
  try {
    const settingsRef = doc(db, 'adminSettings', 'config');
    const settingsSnap = await getDoc(settingsRef);
    if (!settingsSnap.exists()) {
      await setDoc(settingsRef, {
        spreadsheetId: '',
        spreadsheetTitle: '',
        spreadsheetUrl: '',
        sheetTabName: 'Registrations',
        autoSyncSheets: false,
        googleSheetWebhookUrl: '',
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'adminSettings/config');
  }
}

export function subscribeAdminBookings(
  onBookings: (bookings: OrganizerBookingRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  const path = 'bookings';
  const q = query(collection(db, 'bookings'), orderBy('createdAt', 'desc'), limit(500));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) =>
        mapDocToBooking(d.data() as Record<string, unknown>)
      );
      onBookings(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function computeOrganizerStats(
  bookings: OrganizerBookingRecord[],
  screening: ScreeningConfig
): OrganizerStats {
  const seatsReserved = bookings
    .filter((b) => b.status !== 'revoked')
    .reduce((sum, b) => sum + b.ticketCount, 0);
  const issuedPasses = bookings.filter((b) => b.status === 'issued').length;
  const pendingReviews = bookings.filter((b) => b.status === 'pending_review').length;

  let admittedGuests = 0;
  for (const b of bookings) {
    if (b.status === 'revoked') continue;
    if (b.tickets && b.tickets.length > 0) {
      admittedGuests += b.tickets.filter((t) => t.status === 'admitted').length;
    } else if (b.status === 'admitted') {
      admittedGuests += b.ticketCount;
    }
  }

  const collectedRevenue = bookings
    .filter((b) => b.status === 'issued' || b.status === 'admitted')
    .reduce((sum, b) => sum + b.totalAmount, 0);

  return {
    totalBookings: bookings.length,
    seatsReserved,
    seatsRemaining: Math.max(0, screening.totalSeats - seatsReserved),
    totalSeats: screening.totalSeats,
    issuedPasses,
    pendingReviews,
    admittedGuests,
    collectedRevenue,
  };
}

export async function fetchBookingPaymentProof(bookingId: string): Promise<string> {
  const path = `bookings/${bookingId}/private/proof`;
  try {
    const snap = await getDoc(doc(db, 'bookings', bookingId, 'private', 'proof'));
    if (!snap.exists()) return '';
    return String(snap.data().paymentScreenshot || '');
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

function syncAggregateBookingStatus(
  tickets: IndividualTicketPass[],
  currentAdmittedAt: string | null
): { status: BookingStatus; admittedAt: string | null } {
  if (tickets.length > 0 && tickets.every((t) => t.status === 'revoked')) {
    return { status: 'revoked', admittedAt: null };
  }
  const activeTickets = tickets.filter((t) => t.status !== 'revoked');
  if (activeTickets.length > 0 && activeTickets.every((t) => t.status === 'admitted')) {
    return { status: 'admitted', admittedAt: currentAdmittedAt || new Date().toISOString() };
  }
  if (activeTickets.some((t) => t.status === 'issued' || t.status === 'admitted')) {
    return { status: 'issued', admittedAt: null };
  }
  return { status: 'pending_review', admittedAt: null };
}

export async function decideCloudBooking(params: {
  booking: OrganizerBookingRecord;
  action: 'approve' | 'revoke' | 'reset_admit';
  ticketId?: string;
  reviewerEmail: string;
  screening: ScreeningConfig;
  allBookings: OrganizerBookingRecord[];
}): Promise<OrganizerBookingRecord> {
  const { booking, action, ticketId, reviewerEmail, screening, allBookings } = params;
  const nextTickets: IndividualTicketPass[] = booking.tickets.map((t) => ({ ...t }));

  if (action === 'approve') {
    const targets = ticketId ? nextTickets.filter((t) => t.ticketId === ticketId) : nextTickets;
    for (const t of targets) {
      if (t.status !== 'admitted') {
        t.status = 'issued';
      }
      if (!t.qrPayload) {
        t.qrPayload = buildTicketQrPayload({
          bookingId: booking.id,
          ticketId: t.ticketId,
          passCode: t.passCode,
          ticketNumber: t.ticketNumber,
          totalInBooking: booking.ticketCount,
          participantName: t.participantName,
          participantRegisterNumber: t.participantRegisterNumber,
        });
      }
    }
  } else if (action === 'revoke') {
    const targets = ticketId ? nextTickets.filter((t) => t.ticketId === ticketId) : nextTickets;
    for (const t of targets) {
      t.status = 'revoked';
      t.qrPayload = null;
      t.admittedAt = null;
    }
  } else if (action === 'reset_admit') {
    const targets = ticketId ? nextTickets.filter((t) => t.ticketId === ticketId) : nextTickets;
    for (const t of targets) {
      if (t.status === 'admitted') {
        t.status = 'issued';
        t.admittedAt = null;
      }
    }
  }

  const aggregate =
    action === 'revoke' && !ticketId
      ? { status: 'revoked' as BookingStatus, admittedAt: null }
      : syncAggregateBookingStatus(nextTickets, booking.admittedAt);

  const reviewedBy = reviewerEmail.slice(0, 120);
  const auditoriumNote =
    aggregate.status === 'revoked'
      ? 'This booking was revoked by the admin. No QR passes are active.'
      : aggregate.status === 'pending_review'
      ? `Payment proof is awaiting admin verification.`
      : `Payment approved! ${booking.ticketCount} single-use entry QR pass(es) ready for ${screening.auditorium}. Seating is first-come, first-served.`;

  const batch = writeBatch(db);
  batch.update(doc(db, 'bookings', booking.id), {
    tickets: nextTickets.map((t) => ({ ...t, entryQrDataUrl: null })),
    status: aggregate.status,
    admittedAt: aggregate.admittedAt,
    reviewedBy,
    updatedAt: serverTimestamp(),
  });

  if (booking.lookupToken) {
    batch.update(doc(db, 'passLookup', booking.lookupToken), {
      tickets: nextTickets.map((t) => ({
        ticketId: t.ticketId,
        ticketNumber: t.ticketNumber,
        passCode: t.passCode,
        participantName: t.participantName,
        participantRegisterNumber: t.participantRegisterNumber,
        seatingPolicy: t.seatingPolicy,
        qrPayload: t.qrPayload || null,
        status: t.status,
        admittedAt: t.admittedAt,
      })),
      status: aggregate.status,
      auditoriumNote: auditoriumNote.slice(0, 500),
      admittedAt: aggregate.admittedAt,
      updatedAt: serverTimestamp(),
    });
  }

  const nextActiveSeats = allBookings
    .map((b) => (b.id === booking.id ? { ...b, status: aggregate.status } : b))
    .filter((b) => b.status !== 'revoked')
    .reduce((sum, b) => sum + b.ticketCount, 0);

  const screeningSnap = await getDoc(doc(db, 'screening', 'public'));
  if (screeningSnap.exists()) {
    batch.update(doc(db, 'screening', 'public'), {
      seatsBooked: Math.min(nextActiveSeats, screening.totalSeats),
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `bookings/${booking.id}`);
  }

  return {
    ...booking,
    tickets: nextTickets,
    status: aggregate.status,
    admittedAt: aggregate.admittedAt,
    reviewedBy,
  };
}

export async function checkInTicketCloud(params: {
  payload: string;
  bookings: OrganizerBookingRecord[];
  scannerEmail: string;
}): Promise<CheckInResult> {
  const raw = params.payload.trim();
  if (!raw) {
    return {
      valid: false,
      outcome: 'invalid',
      message: 'Scan a QR pass or enter a Ticket Pass Code.',
    };
  }

  let lookupCode = raw.toUpperCase();
  let bookingIdFromQr: string | null = null;

  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as {
        issuer?: string;
        passCode?: string;
        bookingId?: string;
      };
      const isKnownIssuer =
        parsed.issuer === 'JNC_SCREENING' ||
        parsed.issuer === 'LUMIERE_CHRISTMAS' ||
        parsed.issuer === 'LUMIERE_SCREENING';
      if (!isKnownIssuer || !parsed.passCode || !parsed.bookingId) {
        return {
          valid: false,
          outcome: 'invalid',
          message: 'Unrecognized QR format. Not a valid screening ticket.',
        };
      }
      lookupCode = parsed.passCode.toUpperCase();
      bookingIdFromQr = parsed.bookingId;
    } catch {
      return {
        valid: false,
        outcome: 'invalid',
        message: 'Corrupted QR payload.',
      };
    }
  }

  let matchedBooking: OrganizerBookingRecord | undefined;
  let matchedTicket: IndividualTicketPass | undefined;

  for (const b of params.bookings) {
    if (bookingIdFromQr && b.id !== bookingIdFromQr) continue;
    const t = b.tickets.find(
      (item) =>
        item.passCode.toUpperCase() === lookupCode ||
        item.ticketId.toUpperCase() === lookupCode
    );
    if (t) {
      matchedBooking = b;
      matchedTicket = t;
      break;
    }
  }

  if (!matchedBooking || !matchedTicket) {
    return {
      valid: false,
      outcome: 'invalid',
      message: `No ticket found for code "${lookupCode}". Ask guest for their individual ticket QR code.`,
    };
  }

  if (matchedBooking.status === 'revoked' || matchedTicket.status === 'revoked') {
    return {
      valid: false,
      outcome: 'revoked',
      message: `Ticket ${matchedTicket.passCode} (${matchedTicket.participantName}) was revoked by admin.`,
      booking: matchedBooking,
      ticket: matchedTicket,
    };
  }

  if (matchedBooking.status === 'pending_review' || matchedTicket.status === 'pending_review') {
    return {
      valid: false,
      outcome: 'pending_review',
      message: `Ticket ${matchedTicket.passCode} is pending admin payment approval and cannot be admitted yet.`,
      booking: matchedBooking,
      ticket: matchedTicket,
    };
  }

  if (matchedTicket.status === 'admitted') {
    const timeLabel = new Date(
      matchedTicket.admittedAt || matchedBooking.createdAt
    ).toLocaleTimeString();
    return {
      valid: false,
      outcome: 'already_admitted',
      message: `ALREADY USED — Ticket ${matchedTicket.passCode} (${matchedTicket.participantName}${
        matchedTicket.participantRegisterNumber
          ? ` · Reg: ${matchedTicket.participantRegisterNumber}`
          : ''
      }) was already scanned at ${timeLabel}. Another person cannot reuse this QR code.`,
      booking: matchedBooking,
      ticket: matchedTicket,
    };
  }

  const nowIso = new Date().toISOString();
  const nextTickets = matchedBooking.tickets.map((t) =>
    t.ticketId === matchedTicket!.ticketId ? { ...t, status: 'admitted' as BookingStatus, admittedAt: nowIso } : t
  );
  const updatedTicket = nextTickets.find((t) => t.ticketId === matchedTicket!.ticketId)!;
  const aggregate = syncAggregateBookingStatus(nextTickets, matchedBooking.admittedAt);

  const batch = writeBatch(db);
  batch.update(doc(db, 'bookings', matchedBooking.id), {
    tickets: nextTickets.map((t) => ({ ...t, entryQrDataUrl: null })),
    status: aggregate.status,
    admittedAt: aggregate.admittedAt,
    reviewedBy: params.scannerEmail.slice(0, 120),
    updatedAt: serverTimestamp(),
  });

  if (matchedBooking.lookupToken) {
    batch.update(doc(db, 'passLookup', matchedBooking.lookupToken), {
      tickets: nextTickets.map((t) => ({
        ticketId: t.ticketId,
        ticketNumber: t.ticketNumber,
        passCode: t.passCode,
        participantName: t.participantName,
        participantRegisterNumber: t.participantRegisterNumber,
        seatingPolicy: t.seatingPolicy,
        qrPayload: t.qrPayload || null,
        status: t.status,
        admittedAt: t.admittedAt,
      })),
      status: aggregate.status,
      admittedAt: aggregate.admittedAt,
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `bookings/${matchedBooking.id}`);
  }

  return {
    valid: true,
    outcome: 'admitted',
    message: `Admitted Participant ${updatedTicket.ticketNumber} of ${matchedBooking.ticketCount} · ${updatedTicket.participantName}${
      updatedTicket.participantRegisterNumber
        ? ` (Reg: ${updatedTicket.participantRegisterNumber})`
        : ''
    } · Open Seating (First-Come, First-Served)`,
    booking: {
      ...matchedBooking,
      tickets: nextTickets,
      status: aggregate.status,
      admittedAt: aggregate.admittedAt,
    },
    ticket: updatedTicket,
  };
}

export async function saveScreeningConfigCloud(
  config: ScreeningConfig,
  bookings: OrganizerBookingRecord[]
): Promise<ScreeningConfig> {
  const sanitized = mergeScreeningWithDefaults(config);
  const seatsBooked = bookings
    .filter((b) => b.status !== 'revoked')
    .reduce((sum, b) => sum + b.ticketCount, 0);

  if (sanitized.posterUrl.length > 720000) {
    throw new Error('Poster image is too large for cloud storage. Please use a smaller file.');
  }
  if (sanitized.paymentQrImage.length > 720000) {
    throw new Error('Payment QR image is too large. Please use a smaller file.');
  }
  if (sanitized.venueBannerUrl.length > 720000) {
    throw new Error('Venue banner image is too large. Please use a smaller file.');
  }

  try {
    await setDoc(doc(db, 'screening', 'public'), {
      ...sanitized,
      seatsBooked: Math.min(seatsBooked, sanitized.totalSeats),
      updatedAt: serverTimestamp(),
    });
    return sanitized;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'screening/public');
  }
}

// --- Team Secret Codes & Members Management (Owner Only) ---

export async function listTeamCodes(): Promise<TeamCodeRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'teamCodes'), limit(25)));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        code: String(data.code || d.id),
        label: String(data.label || 'Team Access'),
        active: Boolean(data.active),
        createdAt: toIsoString(data.createdAt),
        updatedAt: toIsoString(data.updatedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'teamCodes');
  }
}

export async function upsertTeamCode(params: {
  code: string;
  label: string;
  active: boolean;
  isNew?: boolean;
}): Promise<void> {
  const code = params.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (code.length < 4 || code.length > 40) {
    throw new Error('Secret code must be 4 to 40 uppercase letters, numbers, hyphens, or underscores.');
  }
  const label = params.label.trim().slice(0, 80) || 'Team Access';
  const ref = doc(db, 'teamCodes', code);
  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        label,
        active: params.active,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        code,
        label,
        active: params.active,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `teamCodes/${code}`);
  }
}

export async function deleteTeamCode(code: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'teamCodes', code));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `teamCodes/${code}`);
  }
}

export async function listAdminMembers(): Promise<AdminMemberRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'admins'), limit(50)));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        uid: String(data.uid || d.id),
        email: String(data.email || ''),
        teamLabel: String(data.teamLabel || 'Team Member'),
        codeUsed: String(data.codeUsed || ''),
        grantedAt: toIsoString(data.grantedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'admins');
  }
}

export async function revokeAdminMember(uid: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'admins', uid));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `admins/${uid}`);
  }
}

// --- Google Sheets Integration Settings ---

export async function fetchAdminSettings(): Promise<AdminSettingsConfig> {
  try {
    const snap = await getDoc(doc(db, 'adminSettings', 'config'));
    if (!snap.exists()) {
      return {
        spreadsheetId: '',
        spreadsheetTitle: '',
        spreadsheetUrl: '',
        sheetTabName: 'Registrations',
        autoSyncSheets: false,
        googleSheetWebhookUrl: '',
        updatedAt: new Date().toISOString(),
      };
    }
    const d = snap.data();
    return {
      spreadsheetId: String(d.spreadsheetId || ''),
      spreadsheetTitle: String(d.spreadsheetTitle || ''),
      spreadsheetUrl: String(d.spreadsheetUrl || ''),
      sheetTabName: String(d.sheetTabName || 'Registrations'),
      autoSyncSheets: Boolean(d.autoSyncSheets),
      googleSheetWebhookUrl: String(d.googleSheetWebhookUrl || ''),
      updatedAt: toIsoString(d.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'adminSettings/config');
  }
}

export async function saveAdminSettings(settings: Partial<AdminSettingsConfig>): Promise<AdminSettingsConfig> {
  const current = await fetchAdminSettings();
  const next: AdminSettingsConfig = {
    spreadsheetId: (settings.spreadsheetId ?? current.spreadsheetId).slice(0, 160),
    spreadsheetTitle: (settings.spreadsheetTitle ?? current.spreadsheetTitle).slice(0, 200),
    spreadsheetUrl: (settings.spreadsheetUrl ?? current.spreadsheetUrl).slice(0, 300),
    sheetTabName: (settings.sheetTabName ?? current.sheetTabName).slice(0, 100),
    autoSyncSheets: settings.autoSyncSheets ?? current.autoSyncSheets,
    googleSheetWebhookUrl: (settings.googleSheetWebhookUrl ?? current.googleSheetWebhookUrl).slice(0, 500),
    updatedAt: new Date().toISOString(),
  };

  try {
    await setDoc(doc(db, 'adminSettings', 'config'), {
      spreadsheetId: next.spreadsheetId,
      spreadsheetTitle: next.spreadsheetTitle,
      spreadsheetUrl: next.spreadsheetUrl,
      sheetTabName: next.sheetTabName,
      autoSyncSheets: next.autoSyncSheets,
      googleSheetWebhookUrl: next.googleSheetWebhookUrl,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'adminSettings/config');
  }

  // Also register the webhook URL with server.ts so background bookings notify Google Sheets even when admin browser is closed
  if (next.googleSheetWebhookUrl !== undefined) {
    fetch('/api/sheets-webhook/configure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ webhookUrl: next.googleSheetWebhookUrl }),
    }).catch(() => {});
  }

  return next;
}
