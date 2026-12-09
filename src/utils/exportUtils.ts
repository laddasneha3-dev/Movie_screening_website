import * as XLSX from 'xlsx';
import type { OrganizerStateResponse } from '../types';

export function exportDatabaseToExcel(state: OrganizerStateResponse) {
  const { screening, bookings, stats } = state;
  const wb = XLSX.utils.book_new();

  // Sheet 1: Event Summary
  const summaryRows = [
    { Metric: 'Website / Brand Name', Value: screening.siteName },
    { Metric: 'Movie Screening', Value: screening.title },
    { Metric: 'Show Date & Time', Value: `${screening.showDate} · ${screening.showTime}` },
    { Metric: 'Auditorium', Value: screening.auditorium },
    { Metric: 'Seating Policy', Value: 'First-Come, First-Served (No Assigned Seats)' },
    { Metric: 'Venue Address', Value: screening.venueAddress },
    { Metric: 'College / Campus Address', Value: screening.collegeAddress || '-' },
    { Metric: 'Ticket Price', Value: `${screening.currencySymbol}${screening.ticketPrice}` },
    { Metric: 'Total Capacity', Value: stats.totalSeats },
    { Metric: 'Total Passes Reserved', Value: stats.seatsReserved },
    { Metric: 'Remaining Passes', Value: stats.seatsRemaining },
    { Metric: 'Total Reservations', Value: stats.totalBookings },
    { Metric: 'Guests Admitted at Gate', Value: stats.admittedGuests },
    { Metric: 'Pending Approval', Value: stats.pendingReviews },
    { Metric: 'Total Revenue Generated', Value: `${screening.currencySymbol}${stats.collectedRevenue}` },
    { Metric: 'Exported At', Value: new Date().toLocaleString() },
  ];
  const summarySheet = XLSX.utils.json_to_sheet(summaryRows);
  summarySheet['!cols'] = [{ wch: 28 }, { wch: 52 }];
  XLSX.utils.book_append_sheet(wb, summarySheet, 'Event Summary');

  // Sheet 2: Bookings Database
  const bookingRows = bookings.map((b) => {
    const admittedCount = b.tickets
      ? b.tickets.filter((t) => t.status === 'admitted').length
      : b.status === 'admitted'
      ? b.ticketCount
      : 0;
    const allNames =
      b.participants && b.participants.length > 0
        ? b.participants.map((p) => p.fullName).join(', ')
        : b.guestName;
    const allRegs =
      b.participants && b.participants.length > 0
        ? b.participants.map((p) => p.registerNumber || '-').join(', ')
        : b.registerNumber || '-';
    return {
      'Booking ID': b.id,
      'Participants': allNames,
      [`${screening.registerNumberLabel || 'Register Number'}(s)`]: allRegs,
      'Lead Email': b.guestEmail || '-',
      'Lead Phone': b.guestPhone || '-',
      'Tickets Booked': b.ticketCount,
      'Seating Policy': b.seatingPolicy || 'First-Come, First-Served',
      'Amount Paid': b.totalAmount,
      Currency: screening.currency || 'INR',
      'UTR / Reference': b.upiReference || b.aiVerification?.extractedUtr || '-',
      'Approval Status':
        b.status === 'revoked'
          ? 'Revoked'
          : b.status === 'pending_review'
          ? 'Pending Approval'
          : 'Approved',
      Status: b.status,
      'Checked In': `${admittedCount} / ${b.ticketCount}`,
      'Booked At': new Date(b.createdAt).toLocaleString(),
    };
  });
  const bookingsSheet = XLSX.utils.json_to_sheet(bookingRows);
  bookingsSheet['!cols'] = [
    { wch: 12 },
    { wch: 30 },
    { wch: 24 },
    { wch: 26 },
    { wch: 16 },
    { wch: 14 },
    { wch: 24 },
    { wch: 12 },
    { wch: 10 },
    { wch: 20 },
    { wch: 18 },
    { wch: 15 },
    { wch: 12 },
    { wch: 22 },
  ];
  XLSX.utils.book_append_sheet(wb, bookingsSheet, 'Bookings Database');

  // Sheet 3: Individual Participant Single-Use QR Tickets
  const ticketRows = bookings.flatMap((b) =>
    (b.tickets || []).map((t) => ({
      'Ticket ID': t.ticketId,
      'Pass Code': t.passCode,
      'Booking ID': b.id,
      'Participant Name': t.participantName || b.guestName,
      [screening.registerNumberLabel || 'Register Number']:
        t.participantRegisterNumber || b.registerNumber || '-',
      'Email ID': t.participantEmail || b.guestEmail || '-',
      'Phone Number': t.participantPhone || b.guestPhone || '-',
      'Pass #': `${t.ticketNumber} of ${b.ticketCount}`,
      'Seating Policy': t.seatingPolicy || 'First-Come, First-Served',
      'Ticket Status': t.status,
      'Admitted At': t.admittedAt ? new Date(t.admittedAt).toLocaleString() : 'Not yet',
    }))
  );
  const ticketsSheet = XLSX.utils.json_to_sheet(ticketRows);
  ticketsSheet['!cols'] = [
    { wch: 14 },
    { wch: 16 },
    { wch: 12 },
    { wch: 24 },
    { wch: 18 },
    { wch: 26 },
    { wch: 16 },
    { wch: 12 },
    { wch: 24 },
    { wch: 16 },
    { wch: 22 },
  ];
  XLSX.utils.book_append_sheet(wb, ticketsSheet, 'Participant QR Passes');

  const safeSlug = screening.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32);
  XLSX.writeFile(wb, `${safeSlug}-tickets-database.xlsx`);
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportBookingsToGoogleSheetsCsv(state: OrganizerStateResponse) {
  const regLabel = state.screening.registerNumberLabel || 'Register Number';
  const headers = [
    'Ticket ID',
    'Pass Code',
    'Booking ID',
    'Participant Name',
    regLabel,
    'Email ID',
    'Phone Number',
    'Tickets in Booking',
    'Seating Policy',
    `Booking Total (${state.screening.currencySymbol})`,
    'UTR / Reference',
    'Status',
    'Admitted At',
    'Booked At',
  ];

  const rows = state.bookings.flatMap((b) =>
    (b.tickets || []).map((t) => [
      t.ticketId,
      t.passCode,
      b.id,
      t.participantName || b.guestName,
      t.participantRegisterNumber || b.registerNumber || '',
      t.participantEmail || b.guestEmail || '',
      t.participantPhone || b.guestPhone || '',
      b.ticketCount,
      t.seatingPolicy || 'First-Come, First-Served',
      b.totalAmount,
      b.upiReference || b.aiVerification?.extractedUtr || '',
      t.status,
      t.admittedAt ? new Date(t.admittedAt).toLocaleString() : 'Not yet',
      new Date(b.createdAt).toLocaleString(),
    ])
  );

  const csvContent = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ].join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'screening-attendance-google-sheets.csv';
  a.click();
  URL.revokeObjectURL(url);
}

export async function copyDatabaseForGoogleSheets(state: OrganizerStateResponse): Promise<void> {
  const regLabel = state.screening.registerNumberLabel || 'Register Number';
  const headers = [
    'Ticket ID',
    'Pass Code',
    'Booking ID',
    'Participant Name',
    regLabel,
    'Email ID',
    'Phone Number',
    'Seating Policy',
    `Booking Total (${state.screening.currencySymbol})`,
    'UTR / Reference',
    'Status',
    'Booked At',
  ];
  const rows = state.bookings.flatMap((b) =>
    (b.tickets || []).map((t) =>
      [
        t.ticketId,
        t.passCode,
        b.id,
        t.participantName || b.guestName,
        t.participantRegisterNumber || b.registerNumber || '-',
        t.participantEmail || b.guestEmail || '-',
        t.participantPhone || b.guestPhone || '-',
        t.seatingPolicy || 'First-Come, First-Served',
        b.totalAmount,
        b.upiReference || b.aiVerification?.extractedUtr || '-',
        t.status,
        new Date(b.createdAt).toLocaleString(),
      ]
        .map((cell) => String(cell).replace(/\t|\n/g, ' '))
        .join('\t')
    )
  );
  const tsv = [headers.join('\t'), ...rows].join('\n');
  await navigator.clipboard.writeText(tsv);
}
