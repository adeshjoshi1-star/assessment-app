# ETE schedule integration

ETE Calling & Task Manager is the schedule source. The assessment app polls its authenticated, read-only `/api/integrations/assessment/schedule` endpoint every 30 seconds. Each snapshot covers today through the next 90 days in Asia/Kolkata. Payroll rules are selected by effective month; batch timetable and tutor changes are selected by effective date. Deleted batches disappear from future snapshots. No payroll amounts or student information are exported.

Configure ASSESSMENT_SCHEDULE_SYNC_SECRET on ETE and the identical ETE_SCHEDULE_SYNC_SECRET on assessment-app (at least 32 random characters). Enable ETE_SCHEDULE_SYNC_ENABLED=true only after the ETE endpoint has deployed and been verified. Secrets belong in Railway variables, never Git.

The assessment app stores the last complete snapshot atomically in its existing booking database. Invalid, stale, or failed exports retain the previous display but pause new bookings. Confirmed demos remain fixed and are flagged if their tutor becomes unavailable. Local batch/time-off blocks remain effective. ETE hours supersede local availability for linked tutors; local rows are preserved for rollback.

Tutor identities link automatically only for unique normalized name matches and remain linked by stable source ID after renaming. On availability.html administrators can resolve unmatched identities using existing tutor logins. One login cannot link to multiple ETE tutor IDs. Missing source batch tutor/times and ambiguous identities pause new bookings and appear in the status panel. Booking eligibility (languages, ages, slot capacity and tutor profiles) still requires the existing Admin setup; synchronization does not invent these values.

Deploy order: ETE endpoint first, verify authenticated export and missing/wrong credential rejection; then deploy assessment code with the secret and enabled flag. Check /api/health and /api/booking/schedule-sync using the administrator session. The last synced timestamp should advance and display current source counts. Test scheduling changes with disposable fixtures, not real payroll edits. To stop the connection, set ETE_SCHEDULE_SYNC_ENABLED=false and restart assessment-app; the original local availability remains available.

ETE baseline: b8f4aa6 on codex/direct-call-sim-picker, NOT the outdated main branch. Preserve the existing APK and release assets when staging a Railway upload. Assessment baseline: 5b25591 on main. No ETE database migration is required. The assessment app creates only its own snapshot and identity-link tables.
