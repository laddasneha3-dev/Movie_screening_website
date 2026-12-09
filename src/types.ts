export interface ScreeningConfig {
  // Site & Navigation Labels
  siteName: string;
  navScreeningLabel: string;
  navBookLabel: string;
  navMyTicketsLabel: string;
  navAdminLabel: string;
  navCtaLabel: string;
  footerNote: string;

  // Movie & Hero Content
  heroKicker: string;
  title: string;
  tagline: string;
  description: string;
  directorLabel: string;
  director: string;
  castLabel: string;
  cast: string;
  duration: string;
  language: string;
  rating: string;
  seatingNotice: string;
  heroPrimaryCta: string;
  heroSecondaryLink: string;

  // Venue, College & Operational Strip
  stripDateLabel: string;
  showDate: string;
  showTime: string;
  stripAuditoriumLabel: string;
  auditorium: string;
  venueAddress: string;
  collegeAddress: string;
  stripPriceLabel: string;
  stripAvailabilityLabel: string;

  // Ticket Pricing & Media
  ticketPrice: number;
  currency: string;
  currencySymbol: string;
  totalSeats: number;
  posterUrl: string;
  venueBannerUrl: string;

  // Payment QR & UPI
  upiId: string;
  upiDisplayName: string;
  paymentQrImage: string;
  paymentQrHeading: string;
  paymentInstructions: string;

  // Booking Section & Field Labels
  bookingKicker: string;
  bookingHeading: string;
  guestNameLabel: string;
  registerNumberLabel: string;
  requireRegisterNumber: boolean;
  guestEmailLabel: string;
  guestPhoneLabel: string;
  howItWorksHeading: string;
  howItWorksStep1: string;
  howItWorksStep2: string;
  howItWorksStep3: string;

  // Find Pass Section
  findPassKicker: string;
  findPassHeading: string;
  findPassDescription: string;
  findPassButtonLabel: string;
}

export interface PublicScreeningResponse {
  screening: ScreeningConfig;
  seatsBooked: number;
  seatsRemaining: number;
  generatedUpiQrUrl: string | null;
}

export interface ParticipantInfo {
  participantNumber: number;
  fullName: string;
  registerNumber: string;
  email: string;
  phone: string;
}

export interface AiVerificationInfo {
  verified: boolean;
  status: 'verified' | 'needs_review';
  extractedAmount: string;
  extractedUtr: string;
  paymentApp: string;
  summary: string;
  auditoriumNote: string;
  verifiedAt: string;
}

export type BookingStatus = 'issued' | 'pending_review' | 'admitted' | 'revoked';

export interface IndividualTicketPass {
  ticketId: string;
  ticketNumber: number;
  passCode: string;
  participantName: string;
  participantRegisterNumber: string;
  participantEmail: string;
  participantPhone: string;
  seatingPolicy: string;
  entryQrDataUrl: string | null;
  qrPayload?: string | null;
  status: BookingStatus;
  admittedAt: string | null;
}

export interface PublicBookingPass {
  id: string;
  passCode: string;
  lookupToken?: string;
  guestName: string;
  registerNumber: string;
  guestEmail: string;
  guestPhone: string;
  ticketCount: number;
  participants: ParticipantInfo[];
  seatingPolicy: string;
  tickets: IndividualTicketPass[];
  totalAmount: number;
  currencySymbol: string;
  upiReference: string;
  aiVerification: AiVerificationInfo;
  entryQrDataUrl: string | null;
  status: BookingStatus;
  reviewedBy?: string;
  admittedAt: string | null;
  createdAt: string;
}

export interface OrganizerBookingRecord extends PublicBookingPass {
  paymentScreenshot: string;
  hasScreenshot?: boolean;
}

export interface OrganizerStats {
  totalBookings: number;
  seatsReserved: number;
  seatsRemaining: number;
  totalSeats: number;
  issuedPasses: number;
  pendingReviews: number;
  admittedGuests: number;
  collectedRevenue: number;
}

export interface OrganizerStateResponse {
  screening: ScreeningConfig;
  bookings: OrganizerBookingRecord[];
  stats: OrganizerStats;
}

export interface AdminNotification {
  id: string;
  bookingId: string;
  guestName: string;
  registerNumber: string;
  ticketCount: number;
  totalAmount: number;
  currencySymbol: string;
  upiReference: string;
  createdAt: string;
}

export interface CheckInResult {
  valid: boolean;
  outcome: 'admitted' | 'already_admitted' | 'invalid' | 'revoked' | 'pending_review';
  message: string;
  booking?: PublicBookingPass;
  ticket?: IndividualTicketPass;
}

export interface TeamCodeRecord {
  code: string;
  label: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminMemberRecord {
  uid: string;
  email: string;
  teamLabel: string;
  codeUsed: string;
  grantedAt: string;
}

export interface AdminSettingsConfig {
  spreadsheetId: string;
  spreadsheetTitle: string;
  spreadsheetUrl: string;
  sheetTabName: string;
  autoSyncSheets: boolean;
  googleSheetWebhookUrl: string;
  updatedAt: string;
}
