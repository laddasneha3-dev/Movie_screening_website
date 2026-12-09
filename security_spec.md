# Security Specification — Home Alone (1990) Screening Box Office

## 1. Data Invariants
1. **Master Gate & PII Isolation**: Full participant PII (`guestEmail`, `guestPhone`, `participants` emails/phones) and `paymentScreenshot` images live exclusively in `/bookings/{bookingId}` and `/bookings/{bookingId}/private/proof` and are readable ONLY by verified Admins (`laddasneha3@gmail.com` or active `/admins/{uid}` members).
2. **Guest Pass Status Isolation**: Guests watch their approval status via `/passLookup/{lookupToken}` (unguessable 24+ char token), which excludes email, phone, and payment screenshots and forbids `list` queries (`allow list: if false;`).
3. **No Self-Approval / No QR Forgery**: Public booking `create` MUST enforce `status == 'pending_review'`, `reviewedBy == ''`, `admittedAt == null`, `ticketCount` in `1..10`, and atomic creation of `/bookings/{bookingId}/private/proof` and `/passLookup/{lookupToken}`.
4. **No Open List Scraping**: Public users cannot `list` `/bookings`, `/passLookup`, `/passIndex`, `/teamCodes`, `/admins`, or `/adminSettings`.
5. **Verified Admin & Secret Team Codes**: Primary admin is `laddasneha3@gmail.com` (`email_verified == true`). Team members may only self-register `/admins/{uid}` if they are email-verified AND supply an active secret code matching `/teamCodes/{codeUsed}`.

## 2. The "Dirty Dozen" Payloads (Must All Return `PERMISSION_DENIED`)
1. **Self-Approved Booking on Create**: `bookings/BK-999` with `status: 'issued'` submitted by unauthenticated guest.
2. **Ghost Field Injection on Booking**: `bookings/BK-999` including unexpected `isFreeVip: true` field.
3. **Oversized Participant Batch (>10)**: `bookings/BK-999` with `ticketCount: 15` and 15 participants.
4. **Orphaned Booking Without Private Proof**: Creating `/bookings/BK-999` alone without `/bookings/BK-999/private/proof` in the same batch.
5. **Blanket PII List Scraping**: Unauthenticated or non-admin user calling `getDocs(collection(db, 'bookings'))`.
6. **Public Read of Team Secret Codes**: Signed-in non-owner user calling `getDocs(collection(db, 'teamCodes'))` or `getDoc(doc(db, 'teamCodes', 'JNC-ADMIN-2026'))`.
7. **Self-Promotion Without Valid Code**: Signed-in user creating `/admins/{uid}` with `codeUsed: 'FAKE-CODE'`.
8. **Spoofed UID on Admin Creation**: Signed-in user `alice` creating `/admins/bob` with `uid: 'bob'`.
9. **Unverified Admin Email Spoof**: Token claiming `email: 'laddasneha3@gmail.com'` with `email_verified: false`.
10. **Guest Mutating Movie Price / UPI ID**: Guest updating `/screening/public` `ticketPrice` to `0` or swapping `upiId`.
11. **Oversized ID Poisoning**: Creating `/bookings/<200-char-invalid-id>` or `/passLookup/short`.
12. **Timestamp Tampering**: Creating `/bookings/BK-999` with backdated client `createdAt` instead of `request.time`.
