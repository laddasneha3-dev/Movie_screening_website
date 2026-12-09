import type { ScreeningConfig } from './types';

export const OPEN_SEATING_LABEL = 'First-Come, First-Served';

export const DEFAULT_TEAM_CODES: Array<{ code: string; label: string }> = [
  { code: 'JNC-ADMIN-2026', label: 'Core Student Council Admin' },
  { code: 'JYOTHI-GATE-90', label: 'Jyothi Auditorium Gate Team' },
  { code: 'COUNCIL-SCAN-10', label: 'Hospitality & Ticketing Desk' },
];

export const DEFAULT_SCREENING: ScreeningConfig = {
  siteName: 'JNC Student Council',
  navScreeningLabel: 'Screening',
  navBookLabel: 'Book Tickets',
  navMyTicketsLabel: 'My Tickets',
  navAdminLabel: 'Admin Portal',
  navCtaLabel: 'Reserve Passes',
  footerNote: 'Online Box Office & Auditorium QR Admission',

  heroKicker: 'Jyothi Nivas College Autonomous · The Student Council Presents',
  title: 'Home Alone (1990)',
  tagline:
    'An eight-year-old troublemaker must protect his house from a pair of burglars when he is accidentally left home alone by his family during Christmas vacation.',
  description:
    'Eight-year-old Kevin McCallister is accidentally left behind when his family rushes off on a Christmas trip to Paris. At first delighted to have the whole house to himself, Kevin quickly puts his wits and holiday ingenuity to the test when two bumbling burglars try to break in on Christmas Eve.\n\nAuditorium seating at Jyothi Auditorium is strictly on a first-come, first-served basis—no specific seats are assigned. Come in soon and select your favorite spots to watch Home Alone with us!',
  directorLabel: 'Directed By',
  director: 'Chris Columbus',
  castLabel: 'Featuring',
  cast: 'Macaulay Culkin, Joe Pesci, Daniel Stern, Catherine O’Hara, John Heard',
  duration: '103 min',
  language: 'English',
  rating: 'PG · 1990 Holiday Classic',
  seatingNotice:
    'Seats are strictly on a first-come, first-served basis (no assigned seating). Come in soon and select your favorite spots to watch Home Alone with us!',
  heroPrimaryCta: 'Book 1–10 Tickets',
  heroSecondaryLink: 'Already booked? Check approval & QR passes',

  stripDateLabel: 'Date & Showtime',
  showDate: 'Thursday, Dec 10, 2026',
  showTime: '12:20 PM',
  stripAuditoriumLabel: 'Auditorium & College',
  auditorium: 'Jyothi Auditorium',
  venueAddress: 'Hosur Road, Bangalore',
  collegeAddress: 'Jyothi Nivas College Autonomous',
  stripPriceLabel: 'Admission',
  stripAvailabilityLabel: 'Open Seating Capacity',

  ticketPrice: 60,
  currency: 'INR',
  currencySymbol: '₹',
  totalSeats: 500,
  posterUrl: '/assets/aistudio/Movie_screening__af1d65ab.png',
  venueBannerUrl: '/src/assets/images/christmas_auditorium_hall_1796396931585.jpg',

  upiId: '',
  upiDisplayName: 'JNC Student Council Screening',
  paymentQrImage: '',
  paymentQrHeading: 'Organizer Payment QR Code',
  paymentInstructions:
    'Scan our official payment QR code or pay via the UPI ID below for your exact total. After paying, upload a screenshot or take a camera photo of your payment confirmation. The admin will be notified right away to verify your payment and issue your QR passes.',

  bookingKicker: 'Box Office Registration',
  bookingHeading: 'Register Participants & Upload Payment Proof',
  guestNameLabel: 'Participant Full Name',
  registerNumberLabel: 'Register Number',
  requireRegisterNumber: true,
  guestEmailLabel: 'Email ID',
  guestPhoneLabel: 'Phone Number',
  howItWorksHeading: 'How Entry & Seating Work',
  howItWorksStep1:
    'Choose 1 to 10 tickets and enter the full name, register number, email ID, and phone number for each participant.',
  howItWorksStep2:
    'Pay the exact total via the organizer payment QR code or UPI ID and upload your payment screenshot or camera photo.',
  howItWorksStep3:
    'Your proof notifies the admin immediately. Once approved, each participant gets a single-use QR pass. Seating is first-come, first-served.',

  findPassKicker: 'Check Approval & Retrieve Passes',
  findPassHeading: 'Find Your Auditorium Entry Pass',
  findPassDescription:
    'Enter your Pass Code, Booking ID, Register Number, email ID, or phone number to check payment approval status and open your entry QR codes.',
  findPassButtonLabel: 'Look Up Pass',
};
