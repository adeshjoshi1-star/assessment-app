# Demo booking launch, 8 December 2026

The approved weekly allocation contains 321 tutor places for 30-minute demos.
The server expands it into the next 28 IST dates when the booking state is read.
Records have stable IDs, are not duplicated, and retain admin capacity/disabled
settings. A one-time booking_launch_backup preserves state before publication.
Existing bookings and manually configured slots are retained.

Each generated slot is restricted to its approved tutor list. Language pools
share tutor capacity: a booking reserves the tutor inside the existing SQLite
transaction. A 30-minute gap is enforced before and after every active demo,
including operational Trial 2.0 demos. Batch and individual commitments need
only avoid overlapping the demo itself. Cancellation releases the reservation.

ETE working hours, batch schedules and rolling 28-day individual estimates
continue refreshing every 30 seconds. Disabled or removed mapped ETE tutors are
ineligible. Live conflicts reduce the draft capacity; this is not a promise of
321 bookable places each week. The approved allocation remains the upper bound.
The source sheet's DD/MM/YY dates and IST time suffixes are supported; existing
four-digit US dates remain supported. Rescheduled rows do not reserve time.

Administrators and booking callers use booking.html. Teachers see their assigned
portal bookings there. These bookings are still separate from Trial 2.0; no
automatic student notification or new sheet-write integration is introduced.

Roll back the deployment if necessary. Disable generated slots using the
existing admin controls to stop selling them without altering confirmed demos.
