import type { OrganizerBookingRecord, OrganizerStats, ScreeningConfig } from '../types';

export interface SheetMetadata {
  spreadsheetId: string;
  spreadsheetTitle: string;
  spreadsheetUrl: string;
  sheetTabName: string;
  sheetNames: string[];
}

export function extractSpreadsheetId(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match?.[1]) return match[1];
  return trimmed;
}

function a1Tab(tabName: string): string {
  const escaped = tabName.replace(/'/g, "''");
  return `'${escaped}'`;
}

export function buildRegistrationSheetRows(
  bookings: OrganizerBookingRecord[],
  screening: ScreeningConfig
): (string | number)[][] {
  const regLabel = screening.registerNumberLabel || 'Register Number';
  const headers: (string | number)[] = [
    'Ticket ID',
    'Pass Code',
    'Booking ID',
    'Participant Name',
    regLabel,
    'Email ID',
    'Phone Number',
    'Tickets in Booking',
    'Seating Policy',
    `Booking Total (${screening.currencySymbol})`,
    'UTR / Reference',
    'Booking Status',
    'Ticket Status',
    'Reviewed By',
    'Admitted At',
    'Booked At',
  ];

  const rows = bookings.flatMap((b) =>
    (b.tickets && b.tickets.length > 0
      ? b.tickets
      : [
          {
            ticketId: `${b.id}-01`,
            ticketNumber: 1,
            passCode: b.passCode,
            participantName: b.guestName,
            participantRegisterNumber: b.registerNumber,
            participantEmail: b.guestEmail,
            participantPhone: b.guestPhone,
            seatingPolicy: b.seatingPolicy || 'First-Come, First-Served',
            status: b.status,
            admittedAt: b.admittedAt,
          },
        ]
    ).map((t) => [
      t.ticketId,
      t.passCode,
      b.id,
      t.participantName || b.guestName,
      t.participantRegisterNumber || b.registerNumber || '-',
      t.participantEmail || b.guestEmail || '-',
      t.participantPhone || b.guestPhone || '-',
      b.ticketCount,
      t.seatingPolicy || b.seatingPolicy || 'First-Come, First-Served',
      b.totalAmount,
      b.upiReference || '-',
      b.status,
      t.status,
      b.reviewedBy || '-',
      t.admittedAt ? new Date(t.admittedAt).toLocaleString() : 'Not yet',
      b.createdAt ? new Date(b.createdAt).toLocaleString() : '-',
    ])
  );

  return [headers, ...rows];
}

export function buildSummarySheetRows(
  screening: ScreeningConfig,
  stats: OrganizerStats
): (string | number)[][] {
  return [
    ['Metric', 'Value'],
    ['College', screening.collegeAddress || '-'],
    ['Auditorium', screening.auditorium],
    ['Movie Title', screening.title],
    ['Date & Time', `${screening.showDate} · ${screening.showTime}`],
    ['Ticket Price', `${screening.currencySymbol}${screening.ticketPrice}`],
    ['Total Auditorium Capacity', stats.totalSeats],
    ['Passes Reserved', stats.seatsReserved],
    ['Passes Remaining', stats.seatsRemaining],
    ['Total Reservations', stats.totalBookings],
    ['Pending Approval', stats.pendingReviews],
    ['Approved Passes', stats.issuedPasses],
    ['Admitted at Gate', stats.admittedGuests],
    ['Revenue Collected', `${screening.currencySymbol}${stats.collectedRevenue}`],
    ['Last Synced At', new Date().toLocaleString()],
  ];
}

export async function inspectSpreadsheetMetadata(
  accessToken: string,
  spreadsheetIdOrUrl: string
): Promise<SheetMetadata> {
  const spreadsheetId = extractSpreadsheetId(spreadsheetIdOrUrl);
  if (!spreadsheetId || spreadsheetId.length < 10) {
    throw new Error('Please enter a valid Google Sheets URL or Spreadsheet ID.');
  }

  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties.title`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || 'Could not access that Google Sheet.');
  }

  const sheetNames: string[] = (data.sheets || [])
    .map((s: { properties?: { title?: string } }) => s.properties?.title)
    .filter((name: string | undefined): name is string => Boolean(name));

  return {
    spreadsheetId: data.spreadsheetId || spreadsheetId,
    spreadsheetTitle: data.properties?.title || 'Google Sheet',
    spreadsheetUrl:
      data.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    sheetTabName: sheetNames[0] || 'Registrations',
    sheetNames,
  };
}

export async function createLiveGoogleSheet(
  accessToken: string,
  screening: ScreeningConfig,
  bookings: OrganizerBookingRecord[],
  stats: OrganizerStats
): Promise<SheetMetadata> {
  const title = `${screening.title} — ${screening.auditorium} Registrations`;
  const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: { title },
      sheets: [
        { properties: { title: 'Registrations' } },
        { properties: { title: 'Event Summary' } },
      ],
    }),
  });
  const created = await createRes.json();
  if (!createRes.ok) {
    throw new Error(created.error?.message || 'Could not create Google Sheet.');
  }

  const spreadsheetId: string = created.spreadsheetId;
  const spreadsheetUrl: string =
    created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  await syncBookingsToGoogleSheet(
    accessToken,
    spreadsheetId,
    'Registrations',
    bookings,
    screening,
    stats,
    ['Registrations', 'Event Summary']
  );

  return {
    spreadsheetId,
    spreadsheetTitle: title,
    spreadsheetUrl,
    sheetTabName: 'Registrations',
    sheetNames: ['Registrations', 'Event Summary'],
  };
}

export async function syncBookingsToGoogleSheet(
  accessToken: string,
  spreadsheetId: string,
  sheetTabName: string,
  bookings: OrganizerBookingRecord[],
  screening: ScreeningConfig,
  stats: OrganizerStats,
  knownSheetNames?: string[]
): Promise<number> {
  let targetTab = sheetTabName;
  let availableTabs = knownSheetNames;

  if (!targetTab || !availableTabs) {
    const meta = await inspectSpreadsheetMetadata(accessToken, spreadsheetId);
    targetTab = targetTab && meta.sheetNames.includes(targetTab) ? targetTab : meta.sheetTabName;
    availableTabs = meta.sheetNames;
  }

  const regRows = buildRegistrationSheetRows(bookings, screening);
  const clearRange = `${a1Tab(targetTab)}!A1:P5000`;
  const clearRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(clearRange)}:clear`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    }
  );
  if (!clearRes.ok) {
    const err = await clearRes.json().catch(() => ({}));
    throw new Error(err.error?.message || 'Failed to clear existing Google Sheet rows.');
  }

  const updateRange = `${a1Tab(targetTab)}!A1`;
  const updateRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(updateRange)}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        range: updateRange,
        majorDimension: 'ROWS',
        values: regRows,
      }),
    }
  );
  if (!updateRes.ok) {
    const err = await updateRes.json().catch(() => ({}));
    throw new Error(err.error?.message || 'Failed to write rows to Google Sheet.');
  }

  if (availableTabs?.includes('Event Summary')) {
    const summaryRows = buildSummarySheetRows(screening, stats);
    const summaryRange = `${a1Tab('Event Summary')}!A1`;
    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        spreadsheetId
      )}/values/${encodeURIComponent(summaryRange)}?valueInputOption=USER_ENTERED`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          range: summaryRange,
          majorDimension: 'ROWS',
          values: summaryRows,
        }),
      }
    );
  }

  return Math.max(0, regRows.length - 1);
}

export const GOOGLE_APPS_SCRIPT_SNIPPET = `function doPost(e) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  var data = JSON.parse(e.postData.contents);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow([
      "Booking ID", "Pass Code", "Participant Name", "Register Number",
      "Email", "Phone", "Tickets in Booking", "Total Paid",
      "UTR / Ref", "Status", "Booked At"
    ]);
  }
  var rows = data.rows || [];
  for (var i = 0; i < rows.length; i++) {
    sheet.appendRow(rows[i]);
  }
  return ContentService.createTextOutput(JSON.stringify({ ok: true, added: rows.length }))
    .setMimeType(ContentService.MimeType.JSON);
}`;
