# Demo booking extension — build status

## Release candidate — November 28, 2026 (latest)

Security dependencies remediated with user approval: bcrypt 6, compatible
dependency patches, ExcelJS uuid override and rimraf glob override. Clean npm ci
reports zero known vulnerabilities. All 37 tests pass, including old bcrypt hash
compatibility, real-server admin/tutor sessions, assessment validation and access
guards, tutor self-service availability, atomic booking, and Excel import tests.
Browser tests verified tutor availability saves and displays correctly, and the
page uses the existing style.css tokens and Inter font. New bookings remain
separate from Trial 2.0; batch schedules are imported via Excel, not live CRM sync.

Built from production baseline bfd3930, excluding unrelated local commit 45fce4d.
Release changes add navigation links only to existing HTML; existing assessment
handlers and Google Sheets write logic are unchanged. No production student data
was used by tests. Real Google Sheets submissions were not tested end-to-end.
Roll back using the prior Railway deployment listed below if live checks fail.

Earlier build notes below are retained as history, not current release status.

## November 28, 2026 update (supersedes the original checklist below)

Implemented locally, NOT deployed. All 34 automated tests pass. A disposable
browser test successfully created a booking and reassigned its tutor.
Persistence, authentication/role checks, UI, Excel previews/apply, atomic
reservations, cancellation/reassignment and existing-sheet conflict guards are
now implemented. Availability recalculates on requests and every 60 seconds
while the page is visible. Confirmed bookings are never automatically moved.

Booking uses separate `booking.db` storage and `/api/booking` routes. Existing
assessment routes and sheet writes are unchanged; existing pages only gain
navigation links. Initialization errors disable booking without stopping
assessments. New bookings do NOT write to Trial 2.0 yet. A stale operational
sheet cache pauses bookings. Batch CRM integration currently uses Excel imports.

Release is held for dependency review: npm audit reports 14 vulnerabilities
(8 moderate, 4 high, 2 critical), including existing proxy-addr and tar paths.
Suggested tar remediation upgrades bcrypt 5 to 6, affecting authentication.
Do not blindly run audit fix --force. ExcelJS introduces a moderate uuid advisory.
No production push or deployment has been performed. Existing source-assertion
regression tests are not equivalent to a complete live end-to-end submission.

Preserve unrelated local commit 45fce4d. Build the release from production
baseline bfd393004b26c02354964a08ec38338048113787 with only extension changes.
Keep npm/package-lock deployment; do not introduce the local pnpm lockfiles into
production. Re-test authentication and Google Sheets sync after any dependency
remediation. Previous successful Railway deployment for rollback reference:
1d31b821-f1e6-4c8a-9490-cacdc213c13d.

Original foundation-stage notes follow for historical context.

## Implemented locally

`lib/demo-scheduling.js` is a pure, independently tested scheduling foundation.
It supports date-specific tutor availability, full-time/demo categorisation,
language/age/custom-parameter pools, slot capacity, timetable blocks, 45-minute
individual sessions, reasoned tutor unavailability, and periodic reassessment.
Past/full slots are hidden. Capacity is limited by free qualified tutors. Agents
can express no tutor preference; the backend still reserves a tutor so capacity
cannot be counted twice across pools. Confirmed bookings never move automatically.
Conflicts are returned for admin review, including unavailability reasons.

The worker defaults to 60-second refresh; invoke `refresh()` after any schedule
write as well. No worker is registered in the current assessment server yet.
No production database, sheet, deployment, or existing assessment route changed.

## Integration still required (not production-ready)

1. Add persistent booking tables via an explicit, backed-up migration. Use a
   database transaction to reload scheduling state, call `planBooking`, insert
   the reservation, and commit atomically. Never trust browser availability.
   Add idempotency keys and a duplicate-booking policy. Test competing requests.
2. Bind actors to authenticated user IDs. Tutors may block only themselves;
   admins may view all reasons; callers see availability, not private reasons.
   Add telecaller authentication without granting administrator privileges.
3. Add `/booking` single-URL caller UI, admin slot/capacity controls, tutor
   unavailability form, and an admin conflict/rescheduling review queue.
4. Add weekly recurrence expansion in Asia/Kolkata, with effective-date bounds,
   including overnight windows. Expand imports into date-specific intervals.
5. Excel templates/import preview for tutor availability and batch CRM. Match
   existing identities, flag ambiguous names and row errors, stage changes for
   admin acceptance, and never overwrite schedules directly from an upload.
6. Compare new batch CRM uploads with current entries using stable batch IDs;
   show additions, removals and modifications plus affected booked demos.
7. Connect the existing batch CRM after read-only schema inspection. Preserve
   existing assessment identity and Trial 2.0 linking safeguards. Existing
   sheet demos must also count as occupied tutor time before bookings go live.
8. Register periodic reassessment and event-triggered refresh against persisted
   state; expose current available slots and restricted admin conflicts.
9. Verify role isolation, timezone handling, concurrent booking/cancellation,
   import rollback, stale availability rejection and assessment regression tests
   in staging. Production release requires backup and migration approval.

## Suggested import templates

Tutor availability: Tutor ID, Tutor Name, Tutor Type, Languages, Minimum Age,
Maximum Age, Weekday, Start Time IST, End Time IST, Effective From, Effective To.

Batch CRM: Batch ID, Tutor ID, Language, Weekday, Start Time IST, End Time IST,
Effective From, Effective To, Status.

Use one row per recurring window. Never infer unspecified availability as free.
Additional eligibility parameters must be configured explicitly. Tutor-created
unavailability must always include a reason. Changes affecting booked demos are
flagged, not automatically cancelled or reassigned.
