import 'dotenv/config';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import QRCode from 'qrcode';
import type {
  AdminNotification,
  AiVerificationInfo,
  BookingStatus,
  IndividualTicketPass,
  OrganizerBookingRecord,
  ParticipantInfo,
  PublicBookingPass,
  ScreeningConfig,
} from './src/types.ts';

import { DEFAULT_SCREENING as SHARED_DEFAULT_SCREENING } from './src/defaults.ts';

interface StoreSchema {
  serverSecret: string;
  screening: ScreeningConfig;
  bookings: OrganizerBookingRecord[];
  googleSheetWebhookUrl?: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'cinema-store.json');
const PORT = Number(process.env.PORT) || 3000;
const ORGANIZER_PASSCODE = process.env.ORGANIZER_PASSCODE || 'cinema2026';
const OPEN_SEATING_LABEL = 'First-Come, First-Served';

export const DEFAULT_SCREENING: ScreeningConfig = SHARED_DEFAULT_SCREENING;

// Real-time SSE subscriber registries
const adminSubscribers = new Set<Response>();
const bookingSubscribers = new Map<string, Set<Response>>();

function broadcastAdminEvent(eventName: string, data: unknown) {
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of adminSubscribers) {
    try {
      res.write(payload);
    } catch {
      adminSubscribers.delete(res);
    }
  }
}

function broadcastBookingEvent(bookingId: string, eventName: string, data: unknown) {
  const subs = bookingSubscribers.get(bookingId);
  if (!subs) return;
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of subs) {
    try {
      res.write(payload);
    } catch {
      subs.delete(res);
    }
  }
}

function signData(payload: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex')
    .slice(0, 16)
    .toUpperCase();
}

function normalizeBookingRecord(b: OrganizerBookingRecord & { seatNumbers?: string[] }): OrganizerBookingRecord {
  const seatingPolicy = b.seatingPolicy || OPEN_SEATING_LABEL;
  const participants: ParticipantInfo[] =
    Array.isArray(b.participants) && b.participants.length > 0
      ? b.participants.map((p, idx) => ({
          participantNumber: p.participantNumber || idx + 1,
          fullName: p.fullName || b.guestName || `Participant ${idx + 1}`,
          registerNumber: p.registerNumber || b.registerNumber || '',
          email: p.email || b.guestEmail || '',
          phone: p.phone || b.guestPhone || '',
        }))
      : Array.from({ length: Math.max(1, b.ticketCount || 1) }, (_, idx) => ({
          participantNumber: idx + 1,
          fullName: idx === 0 ? b.guestName || 'Guest' : `${b.guestName || 'Guest'} (${idx + 1})`,
          registerNumber: b.registerNumber || '',
          email: b.guestEmail || '',
          phone: b.guestPhone || '',
        }));

  const tickets: IndividualTicketPass[] =
    Array.isArray(b.tickets) && b.tickets.length > 0
      ? b.tickets.map((t, idx) => {
          const p = participants[idx] || participants[0];
          return {
            ticketId: t.ticketId || `${b.id}-${String(idx + 1).padStart(2, '0')}`,
            ticketNumber: t.ticketNumber || idx + 1,
            passCode: t.passCode || (idx === 0 ? b.passCode : `${b.passCode}-${idx + 1}`),
            participantName: t.participantName || p?.fullName || b.guestName,
            participantRegisterNumber:
              t.participantRegisterNumber || p?.registerNumber || b.registerNumber || '',
            participantEmail: t.participantEmail || p?.email || b.guestEmail || '',
            participantPhone: t.participantPhone || p?.phone || b.guestPhone || '',
            seatingPolicy: t.seatingPolicy || seatingPolicy,
            entryQrDataUrl: t.entryQrDataUrl ?? null,
            status: t.status || b.status,
            admittedAt: t.admittedAt ?? null,
          };
        })
      : participants.map((p, idx) => ({
          ticketId: `${b.id}-${String(idx + 1).padStart(2, '0')}`,
          ticketNumber: idx + 1,
          passCode: idx === 0 ? b.passCode : `${b.passCode}-${idx + 1}`,
          participantName: p.fullName,
          participantRegisterNumber: p.registerNumber,
          participantEmail: p.email,
          participantPhone: p.phone,
          seatingPolicy,
          entryQrDataUrl: b.entryQrDataUrl ?? null,
          status: b.status,
          admittedAt: b.admittedAt ?? null,
        }));

  return {
    id: b.id,
    passCode: b.passCode,
    guestName: participants[0]?.fullName || b.guestName,
    registerNumber: participants[0]?.registerNumber || b.registerNumber || '',
    guestEmail: participants[0]?.email || b.guestEmail || '',
    guestPhone: participants[0]?.phone || b.guestPhone || '',
    ticketCount: b.ticketCount || participants.length,
    participants,
    seatingPolicy,
    tickets,
    totalAmount: b.totalAmount,
    currencySymbol: b.currencySymbol,
    upiReference: b.upiReference || '',
    paymentScreenshot: b.paymentScreenshot,
    aiVerification: b.aiVerification,
    entryQrDataUrl: b.entryQrDataUrl ?? null,
    status: b.status,
    admittedAt: b.admittedAt ?? null,
    createdAt: b.createdAt,
  };
}

function loadOrCreateStore(): StoreSchema {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (fs.existsSync(STORE_PATH)) {
    try {
      const raw = fs.readFileSync(STORE_PATH, 'utf-8');
      const parsed = JSON.parse(raw) as StoreSchema;
      if (parsed && parsed.screening && Array.isArray(parsed.bookings)) {
        const isOldDefaults =
          parsed.screening.title === 'Christmas Eve at Grand Cinema' ||
          (parsed.screening.auditorium === 'Grand Auditorium · Winter Velvet Hall' &&
            parsed.screening.ticketPrice === 250 &&
            parsed.bookings.length === 0);
        const mergedScreening: ScreeningConfig = isOldDefaults
          ? {
              ...DEFAULT_SCREENING,
              paymentQrImage: parsed.screening.paymentQrImage || '',
              upiId: parsed.screening.upiId || '',
            }
          : { ...DEFAULT_SCREENING, ...parsed.screening };

        return {
          serverSecret: parsed.serverSecret || crypto.randomBytes(32).toString('hex'),
          screening: mergedScreening,
          bookings: parsed.bookings.map(normalizeBookingRecord),
          googleSheetWebhookUrl: parsed.googleSheetWebhookUrl || process.env.GOOGLE_SHEETS_WEBHOOK_URL || '',
        };
      }
    } catch (err) {
      console.error('Failed to read store file, reinitializing:', err);
    }
  }
  const initial: StoreSchema = {
    serverSecret: crypto.randomBytes(32).toString('hex'),
    screening: DEFAULT_SCREENING,
    bookings: [],
  };
  fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2), 'utf-8');
  return initial;
}

let store: StoreSchema = loadOrCreateStore();

function saveStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tempPath = `${STORE_PATH}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(store, null, 2), 'utf-8');
  fs.renameSync(tempPath, STORE_PATH);
}

function createOrganizerToken(): string {
  const issuedAt = Date.now().toString();
  const sig = signData(`ORG_SESSION|${issuedAt}`, store.serverSecret);
  return `${issuedAt}.${sig}`;
}

function verifyOrganizerToken(token: string | undefined): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [issuedAt, sig] = parts;
  if (!/^\d+$/.test(issuedAt)) return false;
  const ageMs = Date.now() - Number(issuedAt);
  if (ageMs < 0 || ageMs > 1000 * 60 * 60 * 24 * 7) return false;
  const expected = signData(`ORG_SESSION|${issuedAt}`, store.serverSecret);
  if (sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

function requireOrganizer(req: Request, res: Response, next: NextFunction) {
  const token = req.header('x-organizer-token') || String(req.query.token || '');
  if (!verifyOrganizerToken(token)) {
    res.status(401).json({ error: 'Organizer authorization required.' });
    return;
  }
  next();
}

function getActiveSeatsBooked(): number {
  return store.bookings
    .filter((b) => b.status !== 'revoked')
    .reduce((sum, b) => sum + b.ticketCount, 0);
}

function toPublicPass(b: OrganizerBookingRecord): PublicBookingPass {
  return {
    id: b.id,
    passCode: b.passCode,
    guestName: b.guestName,
    registerNumber: b.registerNumber || '',
    guestEmail: b.guestEmail,
    guestPhone: b.guestPhone,
    ticketCount: b.ticketCount,
    participants: b.participants,
    seatingPolicy: b.seatingPolicy || OPEN_SEATING_LABEL,
    tickets: b.tickets,
    totalAmount: b.totalAmount,
    currencySymbol: b.currencySymbol,
    upiReference: b.upiReference,
    aiVerification: b.aiVerification,
    entryQrDataUrl: b.entryQrDataUrl,
    status: b.status,
    admittedAt: b.admittedAt,
    createdAt: b.createdAt,
  };
}

async function generateTicketQrDataUrl(params: {
  bookingId: string;
  ticketId: string;
  passCode: string;
  ticketNumber: number;
  totalInBooking: number;
  participantName: string;
  participantRegisterNumber: string;
}): Promise<string> {
  const sig = signData(
    `${params.passCode}|${params.ticketId}|${params.bookingId}|${params.participantName}`,
    store.serverSecret
  );
  const qrPayload = JSON.stringify({
    issuer: 'LUMIERE_CHRISTMAS',
    passCode: params.passCode,
    ticketId: params.ticketId,
    bookingId: params.bookingId,
    ticketNumber: params.ticketNumber,
    total: params.totalInBooking,
    guestName: params.participantName,
    registerNumber: params.participantRegisterNumber,
    seating: OPEN_SEATING_LABEL,
    sig,
  });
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

function buildPendingTickets(params: {
  bookingId: string;
  participants: ParticipantInfo[];
}): IndividualTicketPass[] {
  return params.participants.map((p, idx) => {
    const ticketNumber = idx + 1;
    const ticketId = `${params.bookingId}-${String(ticketNumber).padStart(2, '0')}`;
    const passCode = `XMAS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    return {
      ticketId,
      ticketNumber,
      passCode,
      participantName: p.fullName,
      participantRegisterNumber: p.registerNumber,
      participantEmail: p.email,
      participantPhone: p.phone,
      seatingPolicy: OPEN_SEATING_LABEL,
      entryQrDataUrl: null,
      status: 'pending_review',
      admittedAt: null,
    };
  });
}

function parseDataUrl(dataUrl: string): { mimeType: string; base64Data: string } | null {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], base64Data: match[2] };
}

function buildPendingApprovalSummary(params: {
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

function syncBookingAggregateStatus(booking: OrganizerBookingRecord) {
  if (booking.status === 'revoked') return;
  if (booking.tickets.length > 0) {
    if (booking.tickets.every((t) => t.status === 'revoked')) {
      booking.status = 'revoked';
      booking.entryQrDataUrl = null;
      return;
    }
    const activeTickets = booking.tickets.filter((t) => t.status !== 'revoked');
    if (activeTickets.length > 0 && activeTickets.every((t) => t.status === 'admitted')) {
      booking.status = 'admitted';
      if (!booking.admittedAt) {
        booking.admittedAt = new Date().toISOString();
      }
    } else if (activeTickets.some((t) => t.status === 'issued' || t.status === 'admitted')) {
      booking.status = 'issued';
      booking.admittedAt = null;
    } else {
      booking.status = 'pending_review';
      booking.admittedAt = null;
    }
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  // Heartbeat for SSE streams
  setInterval(() => {
    for (const res of adminSubscribers) {
      try {
        res.write(': ping\n\n');
      } catch {
        adminSubscribers.delete(res);
      }
    }
    for (const [, subs] of bookingSubscribers) {
      for (const res of subs) {
        try {
          res.write(': ping\n\n');
        } catch {
          subs.delete(res);
        }
      }
    }
  }, 25000);

  app.get('/api/screening', async (_req: Request, res: Response) => {
    const seatsBooked = getActiveSeatsBooked();
    const seatsRemaining = Math.max(0, store.screening.totalSeats - seatsBooked);
    let generatedUpiQrUrl: string | null = null;

    if (!store.screening.paymentQrImage && store.screening.upiId.trim()) {
      const upiUri = `upi://pay?pa=${encodeURIComponent(
        store.screening.upiId.trim()
      )}&pn=${encodeURIComponent(store.screening.upiDisplayName || store.screening.title)}&cu=${
        store.screening.currency || 'INR'
      }`;
      generatedUpiQrUrl = await QRCode.toDataURL(upiUri, {
        width: 360,
        margin: 2,
        color: { dark: '#171513', light: '#FFFFFF' },
      });
    }

    res.json({
      screening: store.screening,
      seatsBooked,
      seatsRemaining,
      generatedUpiQrUrl,
    });
  });

  app.get('/api/payment-qr', async (req: Request, res: Response) => {
    const count = Math.min(10, Math.max(1, Number(req.query.tickets) || 1));
    if (store.screening.paymentQrImage) {
      res.json({ qrImage: store.screening.paymentQrImage, isCustom: true });
      return;
    }
    if (!store.screening.upiId.trim()) {
      res.json({ qrImage: null, isCustom: false });
      return;
    }
    const amount = count * store.screening.ticketPrice;
    const upiUri = `upi://pay?pa=${encodeURIComponent(
      store.screening.upiId.trim()
    )}&pn=${encodeURIComponent(store.screening.upiDisplayName || store.screening.title)}&am=${amount}&cu=${
      store.screening.currency || 'INR'
    }&tn=${encodeURIComponent(`${store.screening.title} (${count} Tickets)`)}`;
    const qrImage = await QRCode.toDataURL(upiUri, {
      width: 380,
      margin: 2,
      color: { dark: '#171513', light: '#FFFFFF' },
    });
    res.json({ qrImage, isCustom: false });
  });

  app.post('/api/bookings', async (req: Request, res: Response) => {
    try {
      const {
        guestName,
        registerNumber,
        guestEmail,
        guestPhone,
        participants: rawParticipants,
        ticketCount,
        upiReference,
        paymentScreenshot,
      } = req.body as {
        guestName?: string;
        registerNumber?: string;
        guestEmail?: string;
        guestPhone?: string;
        participants?: Array<{
          fullName?: string;
          registerNumber?: string;
          email?: string;
          phone?: string;
        }>;
        ticketCount?: number;
        upiReference?: string;
        paymentScreenshot?: string;
      };

      const count = Number(ticketCount);
      if (!Number.isInteger(count) || count < 1 || count > 10) {
        res.status(400).json({ error: 'You can book between 1 and 10 tickets per reservation.' });
        return;
      }

      const incomingParticipants =
        Array.isArray(rawParticipants) && rawParticipants.length > 0
          ? rawParticipants
          : [
              {
                fullName: guestName,
                registerNumber,
                email: guestEmail,
                phone: guestPhone,
              },
            ];

      if (incomingParticipants.length !== count) {
        res.status(400).json({
          error: `Please enter the details for all ${count} participant(s).`,
        });
        return;
      }

      const participants: ParticipantInfo[] = [];
      for (let i = 0; i < count; i++) {
        const raw = incomingParticipants[i] || {};
        const pName = (raw.fullName || '').trim();
        const pReg = (raw.registerNumber || '').trim();
        const pEmail = (raw.email || '').trim();
        const pPhone = (raw.phone || '').trim();

        if (!pName || pName.length < 2 || pName.length > 80) {
          res.status(400).json({
            error: `Please enter a valid full name for Participant ${i + 1}.`,
          });
          return;
        }
        if (store.screening.requireRegisterNumber && pReg.length < 2) {
          res.status(400).json({
            error: `Please enter a valid ${store.screening.registerNumberLabel || 'Register Number'} for Participant ${i + 1}.`,
          });
          return;
        }
        if (!pEmail || !pPhone) {
          res.status(400).json({
            error: `Please enter both email ID and phone number for Participant ${i + 1}.`,
          });
          return;
        }
        participants.push({
          participantNumber: i + 1,
          fullName: pName,
          registerNumber: pReg,
          email: pEmail,
          phone: pPhone,
        });
      }

      const cleanUpiRef = (upiReference || '').trim();
      if (!paymentScreenshot || typeof paymentScreenshot !== 'string' || !parseDataUrl(paymentScreenshot)) {
        res.status(400).json({
          error: 'Please upload a valid payment screenshot or camera photo (PNG, JPG, or WebP).',
        });
        return;
      }

      const seatsBooked = getActiveSeatsBooked();
      const seatsRemaining = Math.max(0, store.screening.totalSeats - seatsBooked);
      if (count > seatsRemaining) {
        res.status(409).json({
          error: `Only ${seatsRemaining} pass(es) remain for this screening.`,
        });
        return;
      }

      const totalAmount = count * store.screening.ticketPrice;
      const lead = participants[0];

      const aiVerification = buildPendingApprovalSummary({
        guestName: lead.fullName,
        ticketCount: count,
        expectedAmount: totalAmount,
        currencySymbol: store.screening.currencySymbol,
        upiReference: cleanUpiRef,
      });

      const bookingId = `BK-${1001 + store.bookings.length}`;
      const tickets = buildPendingTickets({ bookingId, participants });
      const bookingPassCode = tickets[0].passCode;
      const status: BookingStatus = 'pending_review';
      const createdAt = new Date().toISOString();

      const newBooking: OrganizerBookingRecord = {
        id: bookingId,
        passCode: bookingPassCode,
        guestName: lead.fullName,
        registerNumber: lead.registerNumber,
        guestEmail: lead.email,
        guestPhone: lead.phone,
        ticketCount: count,
        participants,
        seatingPolicy: OPEN_SEATING_LABEL,
        tickets,
        totalAmount,
        currencySymbol: store.screening.currencySymbol,
        upiReference: cleanUpiRef,
        paymentScreenshot,
        aiVerification,
        entryQrDataUrl: null,
        status,
        admittedAt: null,
        createdAt,
      };

      store.bookings.unshift(newBooking);
      saveStore();

      const notification: AdminNotification = {
        id: `notif-${Date.now()}-${bookingId}`,
        bookingId: newBooking.id,
        guestName: newBooking.guestName,
        registerNumber: newBooking.registerNumber,
        ticketCount: newBooking.ticketCount,
        totalAmount: newBooking.totalAmount,
        currencySymbol: newBooking.currencySymbol,
        upiReference: newBooking.upiReference,
        createdAt,
      };

      broadcastAdminEvent('booking:submitted', notification);
      broadcastAdminEvent('state:updated', { bookingId: newBooking.id });

      res.status(201).json({
        booking: toPublicPass(newBooking),
      });
    } catch (err) {
      console.error('Booking creation error:', err);
      const message = err instanceof Error ? err.message : 'Unable to process booking.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/bookings/:id/resubmit', async (req: Request, res: Response) => {
    try {
      const booking = store.bookings.find((b) => b.id === req.params.id);
      if (!booking) {
        res.status(404).json({ error: 'Booking not found.' });
        return;
      }
      if (booking.status === 'admitted' || booking.status === 'revoked') {
        res.status(400).json({ error: 'This booking can no longer be modified.' });
        return;
      }
      const { paymentScreenshot, upiReference } = req.body as {
        paymentScreenshot?: string;
        upiReference?: string;
      };
      if (!paymentScreenshot || !parseDataUrl(paymentScreenshot)) {
        res.status(400).json({ error: 'Please attach a valid payment screenshot or camera photo.' });
        return;
      }

      booking.paymentScreenshot = paymentScreenshot;
      if (upiReference?.trim()) {
        booking.upiReference = upiReference.trim();
      }
      booking.aiVerification = buildPendingApprovalSummary({
        guestName: booking.guestName,
        ticketCount: booking.ticketCount,
        expectedAmount: booking.totalAmount,
        currencySymbol: booking.currencySymbol,
        upiReference: booking.upiReference || '',
      });
      booking.status = 'pending_review';
      booking.entryQrDataUrl = null;
      for (const t of booking.tickets) {
        if (t.status !== 'admitted') {
          t.status = 'pending_review';
          t.entryQrDataUrl = null;
        }
      }

      saveStore();

      const notification: AdminNotification = {
        id: `notif-${Date.now()}-${booking.id}`,
        bookingId: booking.id,
        guestName: booking.guestName,
        registerNumber: booking.registerNumber,
        ticketCount: booking.ticketCount,
        totalAmount: booking.totalAmount,
        currencySymbol: booking.currencySymbol,
        upiReference: booking.upiReference,
        createdAt: new Date().toISOString(),
      };

      broadcastAdminEvent('booking:submitted', notification);
      broadcastAdminEvent('state:updated', { bookingId: booking.id });
      broadcastBookingEvent(booking.id, 'booking:updated', { booking: toPublicPass(booking) });

      res.json({ booking: toPublicPass(booking) });
    } catch (err) {
      console.error('Resubmit error:', err);
      const message = err instanceof Error ? err.message : 'Failed to update payment image.';
      res.status(500).json({ error: message });
    }
  });

  app.get('/api/bookings/lookup', (req: Request, res: Response) => {
    const query = String(req.query.query || '')
      .trim()
      .toLowerCase();
    if (!query || query.length < 2) {
      res.status(400).json({
        error: 'Enter your Booking ID, Ticket Pass Code, Register Number, email ID, or phone number.',
      });
      return;
    }

    const matches = store.bookings
      .filter(
        (b) =>
          b.id.toLowerCase() === query ||
          b.passCode.toLowerCase() === query ||
          (b.registerNumber && b.registerNumber.toLowerCase() === query) ||
          (b.guestEmail && b.guestEmail.toLowerCase() === query) ||
          (b.guestPhone && b.guestPhone.toLowerCase() === query) ||
          b.participants.some(
            (p) =>
              p.registerNumber.toLowerCase() === query ||
              p.email.toLowerCase() === query ||
              p.phone.toLowerCase() === query ||
              p.fullName.toLowerCase() === query
          ) ||
          b.tickets.some(
            (t) =>
              t.passCode.toLowerCase() === query ||
              t.ticketId.toLowerCase() === query ||
              t.participantRegisterNumber.toLowerCase() === query
          )
      )
      .map(toPublicPass);

    res.json({ passes: matches });
  });

  // Live single-booking status endpoint + SSE stream for waiting guests
  app.get('/api/bookings/:id', (req: Request, res: Response) => {
    const booking = store.bookings.find((b) => b.id === req.params.id);
    if (!booking) {
      res.status(404).json({ error: 'Booking not found.' });
      return;
    }
    res.json({ booking: toPublicPass(booking) });
  });

  app.get('/api/bookings/:id/events', (req: Request, res: Response) => {
    const bookingId = req.params.id;
    const booking = store.bookings.find((b) => b.id === bookingId);
    if (!booking) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let subs = bookingSubscribers.get(bookingId);
    if (!subs) {
      subs = new Set<Response>();
      bookingSubscribers.set(bookingId, subs);
    }
    subs.add(res);

    res.write(`event: booking:updated\ndata: ${JSON.stringify({ booking: toPublicPass(booking) })}\n\n`);

    req.on('close', () => {
      subs?.delete(res);
      if (subs && subs.size === 0) {
        bookingSubscribers.delete(bookingId);
      }
    });
  });

  app.post('/api/organizer/auth', (req: Request, res: Response) => {
    const { passcode } = req.body as { passcode?: string };
    if (!passcode || passcode !== ORGANIZER_PASSCODE) {
      res.status(401).json({ error: 'Incorrect admin passcode.' });
      return;
    }
    res.json({ token: createOrganizerToken() });
  });

  // Real-time SSE notification stream for Admin Portal
  app.get('/api/organizer/events', requireOrganizer, (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    adminSubscribers.add(res);
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

    req.on('close', () => {
      adminSubscribers.delete(res);
    });
  });

  app.get('/api/organizer/state', requireOrganizer, (_req: Request, res: Response) => {
    const seatsReserved = getActiveSeatsBooked();
    const issuedPasses = store.bookings.filter((b) => b.status === 'issued').length;
    const pendingReviews = store.bookings.filter((b) => b.status === 'pending_review').length;

    let admittedGuests = 0;
    for (const b of store.bookings) {
      if (b.status === 'revoked') continue;
      if (b.tickets && b.tickets.length > 0) {
        admittedGuests += b.tickets.filter((t) => t.status === 'admitted').length;
      } else if (b.status === 'admitted') {
        admittedGuests += b.ticketCount;
      }
    }

    const collectedRevenue = store.bookings
      .filter((b) => b.status === 'issued' || b.status === 'admitted')
      .reduce((sum, b) => sum + b.totalAmount, 0);

    res.json({
      screening: store.screening,
      bookings: store.bookings,
      stats: {
        totalBookings: store.bookings.length,
        seatsReserved,
        seatsRemaining: Math.max(0, store.screening.totalSeats - seatsReserved),
        totalSeats: store.screening.totalSeats,
        issuedPasses,
        pendingReviews,
        admittedGuests,
        collectedRevenue,
      },
    });
  });

  // Update ANY screening or website label/setting
  app.put('/api/organizer/screening', requireOrganizer, (req: Request, res: Response) => {
    const incoming = req.body as Partial<ScreeningConfig> & { resetDefaults?: boolean };

    if (incoming.resetDefaults) {
      store.screening = {
        ...DEFAULT_SCREENING,
        paymentQrImage: store.screening.paymentQrImage,
        upiId: store.screening.upiId,
      };
      saveStore();
      res.json({ screening: store.screening });
      return;
    }

    const next: ScreeningConfig = { ...store.screening };

    const allowEmptyStrings = new Set<keyof ScreeningConfig>([
      'upiId',
      'paymentQrImage',
      'collegeAddress',
      'venueAddress',
      'tagline',
      'director',
      'cast',
      'footerNote',
      'seatingNotice',
    ]);

    (Object.keys(DEFAULT_SCREENING) as (keyof ScreeningConfig)[]).forEach((key) => {
      const val = incoming[key];
      const defaultVal = DEFAULT_SCREENING[key];
      if (typeof defaultVal === 'string' && typeof val === 'string') {
        const trimmed = val.trim();
        if (allowEmptyStrings.has(key) || trimmed.length > 0) {
          (next[key] as string) =
            key === 'paymentQrImage' || key === 'posterUrl' || key === 'venueBannerUrl' ? val : trimmed;
        }
      } else if (typeof defaultVal === 'number' && typeof val === 'number' && Number.isFinite(val)) {
        if (key === 'ticketPrice' && val > 0) {
          next.ticketPrice = Math.round(val);
        } else if (key === 'totalSeats' && val >= 10) {
          next.totalSeats = Math.round(val);
        }
      } else if (typeof defaultVal === 'boolean' && typeof val === 'boolean') {
        (next[key] as boolean) = val;
      }
    });

    store.screening = next;
    saveStore();
    res.json({ screening: store.screening });
  });

  app.post(
    '/api/organizer/bookings/:id/decision',
    requireOrganizer,
    async (req: Request, res: Response) => {
      const booking = store.bookings.find((b) => b.id === req.params.id);
      if (!booking) {
        res.status(404).json({ error: 'Booking not found.' });
        return;
      }
      const { action, ticketId } = req.body as {
        action?: 'approve' | 'revoke' | 'reset_admit';
        ticketId?: string;
      };

      if (action === 'approve') {
        booking.status = 'issued';
        booking.aiVerification = {
          ...booking.aiVerification,
          verified: true,
          status: 'verified',
          summary: 'Payment verified and approved by screening admin.',
          auditoriumNote: `Payment approved! ${booking.ticketCount} single-use entry QR pass(es) ready for ${store.screening.auditorium}. Seating is first-come, first-served.`,
          verifiedAt: new Date().toISOString(),
        };
        const targetTickets = ticketId
          ? booking.tickets.filter((t) => t.ticketId === ticketId)
          : booking.tickets;
        for (const t of targetTickets) {
          if (t.status !== 'admitted') {
            t.status = 'issued';
          }
          if (!t.entryQrDataUrl) {
            t.entryQrDataUrl = await generateTicketQrDataUrl({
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
        booking.entryQrDataUrl =
          booking.tickets.find((t) => t.entryQrDataUrl)?.entryQrDataUrl || null;
        syncBookingAggregateStatus(booking);
      } else if (action === 'revoke') {
        if (ticketId) {
          const target = booking.tickets.find((t) => t.ticketId === ticketId);
          if (target) {
            target.status = 'revoked';
            target.entryQrDataUrl = null;
            target.admittedAt = null;
          }
          booking.entryQrDataUrl =
            booking.tickets.find((t) => t.entryQrDataUrl)?.entryQrDataUrl || null;
          if (booking.tickets.every((t) => t.status === 'revoked')) {
            booking.status = 'revoked';
            booking.entryQrDataUrl = null;
          }
        } else {
          booking.status = 'revoked';
          booking.entryQrDataUrl = null;
          for (const t of booking.tickets) {
            t.status = 'revoked';
            t.entryQrDataUrl = null;
            t.admittedAt = null;
          }
        }
      } else if (action === 'reset_admit') {
        if (ticketId) {
          const ticket = booking.tickets.find((t) => t.ticketId === ticketId);
          if (ticket && ticket.status === 'admitted') {
            ticket.status = 'issued';
            ticket.admittedAt = null;
          }
        } else {
          for (const t of booking.tickets) {
            if (t.status === 'admitted') {
              t.status = 'issued';
              t.admittedAt = null;
            }
          }
        }
        syncBookingAggregateStatus(booking);
      } else {
        res.status(400).json({ error: 'Invalid decision action.' });
        return;
      }

      saveStore();
      broadcastBookingEvent(booking.id, 'booking:updated', { booking: toPublicPass(booking) });
      broadcastAdminEvent('state:updated', { bookingId: booking.id });
      res.json({ booking });
    }
  );

  app.post('/api/organizer/checkin', requireOrganizer, (req: Request, res: Response) => {
    const { payload } = req.body as { payload?: string };
    const raw = (payload || '').trim();
    if (!raw) {
      res.status(400).json({
        valid: false,
        outcome: 'invalid',
        message: 'Scan a QR pass or enter a Ticket Pass Code.',
      });
      return;
    }

    let lookupCode = raw.toUpperCase();
    let signatureFromQr: string | null = null;
    let bookingIdFromQr: string | null = null;
    let ticketIdFromQr: string | null = null;
    let participantNameFromQr: string | null = null;

    if (raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw) as {
          issuer?: string;
          passCode?: string;
          ticketId?: string;
          bookingId?: string;
          guestName?: string;
          sig?: string;
        };
        const isKnownIssuer =
          parsed.issuer === 'LUMIERE_CHRISTMAS' || parsed.issuer === 'LUMIERE_SCREENING';
        if (!isKnownIssuer || !parsed.passCode || !parsed.sig || !parsed.bookingId) {
          res.json({
            valid: false,
            outcome: 'invalid',
            message: 'Unrecognized QR format. Not a valid screening ticket.',
          });
          return;
        }
        lookupCode = parsed.passCode.toUpperCase();
        signatureFromQr = parsed.sig;
        bookingIdFromQr = parsed.bookingId;
        ticketIdFromQr = parsed.ticketId || null;
        participantNameFromQr = parsed.guestName || null;
      } catch {
        res.json({
          valid: false,
          outcome: 'invalid',
          message: 'Corrupted QR payload.',
        });
        return;
      }
    }

    let matchedBooking: OrganizerBookingRecord | undefined;
    let matchedTicket: IndividualTicketPass | undefined;

    for (const b of store.bookings) {
      const ticket = b.tickets.find(
        (t) =>
          t.passCode.toUpperCase() === lookupCode ||
          t.ticketId.toUpperCase() === lookupCode
      );
      if (ticket) {
        matchedBooking = b;
        matchedTicket = ticket;
        break;
      }
    }

    if (!matchedBooking || !matchedTicket) {
      res.json({
        valid: false,
        outcome: 'invalid',
        message: `No ticket found for code "${lookupCode}". Ask guest for their individual ticket QR code.`,
      });
      return;
    }

    if (signatureFromQr && ticketIdFromQr && participantNameFromQr) {
      const expectedSig = signData(
        `${matchedTicket.passCode}|${ticketIdFromQr}|${bookingIdFromQr}|${participantNameFromQr}`,
        store.serverSecret
      );
      if (signatureFromQr !== expectedSig || matchedBooking.id !== bookingIdFromQr) {
        res.json({
          valid: false,
          outcome: 'invalid',
          message: 'Ticket signature verification failed. Possible tampered or forged QR code.',
        });
        return;
      }
    }

    if (matchedBooking.status === 'revoked' || matchedTicket.status === 'revoked') {
      res.json({
        valid: false,
        outcome: 'revoked',
        message: `Ticket ${matchedTicket.passCode} (${matchedTicket.participantName}) was revoked by admin.`,
        booking: toPublicPass(matchedBooking),
        ticket: matchedTicket,
      });
      return;
    }

    if (matchedBooking.status === 'pending_review' || matchedTicket.status === 'pending_review') {
      res.json({
        valid: false,
        outcome: 'pending_review',
        message: `Ticket ${matchedTicket.passCode} is pending admin payment approval and cannot be admitted yet.`,
        booking: toPublicPass(matchedBooking),
        ticket: matchedTicket,
      });
      return;
    }

    if (matchedTicket.status === 'admitted') {
      const timeLabel = new Date(
        matchedTicket.admittedAt || matchedBooking.createdAt
      ).toLocaleTimeString();
      res.json({
        valid: false,
        outcome: 'already_admitted',
        message: `ALREADY USED — Ticket ${matchedTicket.passCode} (${matchedTicket.participantName}${
          matchedTicket.participantRegisterNumber
            ? ` · Reg: ${matchedTicket.participantRegisterNumber}`
            : ''
        }) was already scanned at ${timeLabel}. Another person cannot reuse this QR code.`,
        booking: toPublicPass(matchedBooking),
        ticket: matchedTicket,
      });
      return;
    }

    matchedTicket.status = 'admitted';
    matchedTicket.admittedAt = new Date().toISOString();
    syncBookingAggregateStatus(matchedBooking);
    saveStore();

    broadcastBookingEvent(matchedBooking.id, 'booking:updated', {
      booking: toPublicPass(matchedBooking),
    });
    broadcastAdminEvent('state:updated', { bookingId: matchedBooking.id });

    res.json({
      valid: true,
      outcome: 'admitted',
      message: `Admitted Participant ${matchedTicket.ticketNumber} of ${matchedBooking.ticketCount} · ${matchedTicket.participantName}${
        matchedTicket.participantRegisterNumber
          ? ` (Reg: ${matchedTicket.participantRegisterNumber})`
          : ''
      } · Open Seating (First-Come, First-Served)`,
      booking: toPublicPass(matchedBooking),
      ticket: matchedTicket,
    });
  });

  // Google Apps Script Webhook Proxy (avoids browser CORS when sending real-time rows to Google Sheets)
  const isValidAppsScriptUrl = (url: string): boolean => {
    try {
      const parsed = new URL(url.trim());
      return parsed.protocol === 'https:' && parsed.hostname === 'script.google.com' && parsed.pathname.startsWith('/macros/s/');
    } catch {
      return false;
    }
  };

  app.post('/api/sheets-webhook/configure', (req: Request, res: Response) => {
    const { webhookUrl } = req.body as { webhookUrl?: string };
    const clean = (webhookUrl || '').trim();
    if (clean && !isValidAppsScriptUrl(clean)) {
      res.status(400).json({ error: 'Webhook URL must start with https://script.google.com/macros/s/' });
      return;
    }
    store.googleSheetWebhookUrl = clean;
    saveStore();
    res.json({ ok: true, configured: Boolean(clean) });
  });

  app.post('/api/sheets-webhook/notify', async (req: Request, res: Response) => {
    const targetUrl = (store.googleSheetWebhookUrl || process.env.GOOGLE_SHEETS_WEBHOOK_URL || '').trim();
    if (!targetUrl || !isValidAppsScriptUrl(targetUrl)) {
      res.json({ ok: false, skipped: true });
      return;
    }
    try {
      const { tickets } = req.body as {
        tickets?: Array<{
          bookingId?: string;
          passCode?: string;
          participantName?: string;
          registerNumber?: string;
          email?: string;
          phone?: string;
          ticketCount?: number;
          totalAmount?: number;
          upiReference?: string;
          status?: string;
          createdAt?: string;
        }>;
      };
      const rows = (Array.isArray(tickets) ? tickets : []).slice(0, 10).map((t) => [
        String(t.bookingId || ''),
        String(t.passCode || ''),
        String(t.participantName || ''),
        String(t.registerNumber || '-'),
        String(t.email || '-'),
        String(t.phone || '-'),
        Number(t.ticketCount || 1),
        Number(t.totalAmount || 0),
        String(t.upiReference || '-'),
        String(t.status || 'pending_review'),
        String(t.createdAt || new Date().toISOString()),
      ]);
      const upstream = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows }),
      });
      res.json({ ok: upstream.ok });
    } catch {
      res.json({ ok: false });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Lumiere Christmas Screening listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
