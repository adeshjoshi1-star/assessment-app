# Shared telecaller booking

Share /book-demo.html. No account is needed. Callers filter date, language,
tutor and time of day, then enter caller name, student name, phone and age.
The server creates an anonymous session solely to scope booking retries.
The shared endpoints never expose existing student records or admin data.

POST /api/booking/public/bookings uses the same immediate SQLite transaction,
live ETE and operational-sheet checks, tutor reservation and 30-minute demo gap
as authenticated booking. A full slot disappears. If another eligible tutor is
free at the same time, remaining capacity stays available. Language pools share
the tutor reservation. Viewing or selecting a card does not reserve it; only a
confirmed booking does. All callers refresh automatically every 20 seconds,
with an authoritative check when confirming. Repeat IDs are idempotent within
the originating session. Administrators handle cancellations and changes.

Caller names are self-reported, saved with the booking, and visible to admins.
Existing account-based caller access continues to work. No Trial 2.0 write or
student notification is introduced.
