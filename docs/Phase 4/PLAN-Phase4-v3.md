# Implementation plan: Phase 4 (v3) · old candidate data + Phase 4, one item at a time

**Date:** 20 Nov 2026 · **Supersedes:** [PLAN-Phase4-v2.md](PLAN-Phase4-v2.md) (9 Nov) and its stakeholder page [Phase-4-Milestones.md](Phase-4-Milestones.md)
**Stakeholder version:** Claude Doc "ATS Phase 4 Plan", https://claude.ai/artifact/P1d4ohHAbbH8RmidshAZrE (plain words, hours and weeks, no inputs list)

**Companion files:**
- **Old candidate data (Weeks 1–4):** [PLAN-Legacy-Migration-Stage2-3-Excel-Naukri-Resumes.md](PLAN-Legacy-Migration-Stage2-3-Excel-Naukri-Resumes.md) and [PLAN-MS-Access-Data-Migration-Mapping.md](PLAN-MS-Access-Data-Migration-Mapping.md). They stay the source; this plan only schedules them.
- **Item designs** (v3 changes only what is listed here):
  - [PLAN-Phase4-v2.md](PLAN-Phase4-v2.md) §4 C2C, §5 Reports, §6 recruitment-team asks, §7 platform items.
  - [PLAN-Phase4.md](../Phase%203%20Enhancements%20or%20Feedback/PLAN-Phase4.md) (7 Oct): P01–P11.
  - [PLAN-WhatsApp-Candidate-Pipeline-Messaging.md](PLAN-WhatsApp-Candidate-Pipeline-Messaging.md): P04.
- **Bugs:** [BUGS-2026-11-18-candidate-profile-form.md](BUGS-2026-11-18-candidate-profile-form.md) (PF-0 to PF-4).
- **Security and scale.** These are **not copied** into this repo, because they list exploitable findings and the DB host. They live in `D:\Projects\ATS\V31\AAPNA-ATS\docs\security\`:
  - `ATS-SECURITY-PLAN.md`: Steps 1–6.
  - `ATS-ANTI-HACKING-PLAN.md`: Steps 7–14 and findings 1–43.
  - `ATS-DB-SCALE-READINESS-PLAN.md`: WS0–WS6.
- **Conventions:** [PLAN-Phase3-Now.md](../Phase%203%20Enhancements%20or%20Feedback/PLAN-Phase3-Now.md) §3 (DDL, tests, settings, cron, email safety, changelogs) and §6 (release steps) apply to every item.

All paths are relative to `AAPNA-ATS/`. Line numbers were checked on `harish-project-staging-v32` (head `ec7082c`) on 20 Nov 2026.

---

## 1. What changed since 9 Nov

| v2 (9 Nov) | v3 (20 Nov) |
|---|---|
| Two fix releases: 27 Nov and 11 Dec | One release (R16) went live on 16 Nov. All Phase 3 UAT feedback is complete and in production (Harish, 20 Nov), including the 18–19 Nov follow-ups in `ec7082c` |
| 4.1 historical data: Pankaj, done by 12 Feb | Pankaj does all three stages on staging and production, each batch gated by HR. Target live by about 11 Dec (Weeks 1–4, ~84 h). MS Access has been on staging since 17 Nov |
| Two developers in parallel, ~70 h/week | One item at a time at ~30 h/week after the migration. Harish also has Playwright work outside the ATS. Items run in parallel only when time allows |
| 4.2 C2C, 4.3 Reports, 4.4a/b asks, 4.5 platform; finish 23 Apr | The same items in a new order, plus Quick fixes, Safety part 1, old-candidate emails (M5) and Safety & speed part 2. 43 weeks; optional end about 10 Sep 2027 |
| No security work | The V31 security and scale plans are folded in as Safety part 1 (item 5) and Safety & speed part 2 (item 11) |
| — | New feedback on 20 Nov: E09 (blank rows in the interview email; previews don't show the table data; fill before sending) and E10 (half ratings) |
| — | The Internship option has been in the MRF Employment Type since 18 Nov (`frontend/src/pages/MrfSubmit.jsx`) |
| — | Commit `02247c7` put candidate-data spreadsheets in `docs/Phase 4/` (§12) |
| L03 and L04 "Yet-to-start" on the sheet | Both are done in Phase 3. L03 was delivered by L02-C plus flexible stage moves (16–19 Oct; HR UAT "Skip stages: Pass"). L04 was built on 23 Oct, with production flags on 16 Nov |

## 2. Team, capacity and the week table

- **Weeks 1–4 (18 Nov – 11 Dec):** Pankaj does all of the migration, staging and production. The per-batch hours come from the Stage 2–3 plan §2.3:
  - MS Access 21 = plan docs 4 + Step 0 6 + proof script and reporting 8 + Wave 1 3.
  - Excel & Naukri 26 = build 20 + loads 6.
  - Resumes 37 = build 29 + loads 8.
- **Week 5 on (from about 14 Dec):** one item at a time at ~30 h/week. Weeks 6–7 (Christmas, New Year) count as 15 h each, and Week 11 counts as 24 h (26 Jan).
- **Dates:** the optional dates are a guide only. The week numbers and hours are the plan.

| # | Item | IDs | Hours | Weeks | Dates (optional) |
|---|---|---|---|---|---|
| 1 | Old candidate data: MS Access | Stage 1, Step 0, proof script, Wave 1 | 21 | 1–2 | 18–27 Nov |
| 2 | Old candidate data: Excel & Naukri | Stage 2, Wave 2 | 26 | 1–3 | 18 Nov – 4 Dec |
| 3 | Old candidate data: old resumes | Stage 3, Wave 3 | 37 | 2–4 | 23 Nov – 11 Dec |
| 4 | Quick fixes | E09, E10, carry-overs | 40 | 5–6 | 14–24 Dec |
| 5 | Safety, part 1 | S1 | 50 | 6–8 | 21 Dec – 8 Jan |
| 6 | Bring old candidates back | M5, M2–M4 | 37 | 9–10 | 11–22 Jan |
| 7 | Your requests, part 1 | E03/E04, E05, E06, E07, P09 | 41 | 10–11 | 18–29 Jan |
| 8 | Your requests, part 2 | E01, E02, E08 | 60 | 11–13 | 25 Jan – 12 Feb |
| 9 | Reports (3 waves) | R00–R08, R10 | 148 | 13–18 | 8 Feb – 19 Mar |
| 10 | C2C vendors | C0–C12, R09 | 178 | 18–24 | 15 Mar – 30 Apr |
| 11 | Safety & speed, part 2 | S2 | 300 | 24–34 | 26 Apr – 9 Jul |
| 12 | Platform items | P01, P03–P06, P10, P11, L05 | 256 | 34–43 | 5 Jul – 10 Sep |
| | **Total** | | **1,194** | **43** | about 10 Sep 2027 |

**Week maths (items 4–12 = 1,110 h).**
- Cumulative capacity from Week 5: 30, 45, 60, 90, 120, 150, 174, then +30 a week.
- Where each item ends (cumulative hours → week): Quick fixes 40 → W6; S1 90 → W8; M5 127 → W10; part 1 168 → W11; part 2 228 → W13; Reports 376 → W18 (Wave 1 ~W15, Wave 2 ~W16, Wave 3 ~W18); C2C 554 → W24; S2 854 → W34; Platform 1,110 → W43.
- Each item goes live about a week after its last build week, once HR has checked it on staging. Each data batch goes live only after HR approves its report.

**Rules**
- **Parallel rule:** when a second developer is free, take the next item whose dependencies are met.
  - Safety part 1 goes before M5, because M5 sends profile links.
  - M5's campaign log goes before E02's per-mail-out counts.
  - R01 goes before R02–R08.
  - C12 needs HR's templates.
  - P04 needs the WhatsApp number and Meta onboarding (1–3 weeks).
- **Slip rule:** if an item runs late, every later item moves by the same number of weeks, and the stakeholder doc is updated.
- **Releases:** code first, data never on the same day (migration rule). The v2 production freeze of 27 Jan – 5 Feb is dropped, because the data loads now end in Week 4.

## 3. Old candidate data (Weeks 1–4, Pankaj)
- **Source:** the Stage 2–3 plan's week table and runbook. Pankaj keeps its "Where we stand" log (§9) up to date.
- **HR gate:** each batch goes live only after HR approves its staging report. In anything HR reads, say "report" or "detailed report", never "certificate".
- **Performance check:** the check after each staging wave (Stage 2–3 plan §3.1) can pull the WS1 indexes forward into Safety part 1, or ahead of the next production wave if search is clearly slower.
- **Out of scope for the migration:** the outreach emails to archive candidates are item 6 (M5).

## 4. Quick fixes (Weeks 5–6, 40 h)

### E09 · The candidate table in the email preview; blanks filled before sending (~16 h)
**Goal**
- **Today:**
  - Abhijit got a CEO-round invite with blank rows.
  - The table data doesn't show in the Schedule window's previews (HR, 20 Nov).
  - There is no way to fill a blank row before the email goes out. HR wants to fill it at that moment, not in Search → Edit.
- **Change:** the panel email preview shows the candidate table exactly where and how it will be sent. Any blank fillable row can be filled right there, and the values are saved on the candidate.
- **Done when:**
  - A recruiter scheduling a Tech or CEO round sees the table inside the panel email preview.
  - They fill a blank notice period (with a last working day) and an Evalground score, then send.
  - The panel's email shows both values, and the next invite for the same candidate shows them without re-entry.

**Current behaviour**
- **The preview API already builds the table:** `candidate_table_html` comes from `previewScheduleEmails` (`backend/src/services/interviewSchedule.service.js:931`) and the reschedule preview (:1487), both through `panelTableFor` (:833). The routes are `GET /api/pipeline/:id/interview-preview` and `/:id/interview/reschedule-preview` (`backend/src/routes/pipeline.routes.js:142, :146`).
- **The drawer shows it only as a separate, read-only frame** under the panel editor: `CandidateTablePreview` (`frontend/src/components/pipeline/PipelineDrawer.jsx:179-196`), rendered at :3796 inside a Collapse item that starts closed. The editor's own Preview tab shows the body without the table.
- **The table is placed only at send time:** at its placeholder, or else last (`placeCandidateTable`, `backend/src/utils/panelCandidateTable.js:571-577`).
- **"Send JD, CV & report to panel"** (`PipelineDrawer.jsx` ~4462–4560; `sendPanelPack`, `frontend/src/services/pipeline.js:235`) has no preview at all.
- **Rows:** `panelTableRows` (`panelCandidateTable.js:501-532`). The facts come from `rpa_cv` (`backend/src/services/interviewPanelPack.service.js:415-445`).
  - Notice period is `rpa_cv.NoticePeriod`.
  - Evalground comes only from Evalground results (`evalgroundText`, `panelCandidateTable.js:446-454`, row :517). There is no manual fallback.
  - Zeko falls back to the uploaded score (`zeko_uploaded`).
- **Notice period in Edit** is a fixed list (`NOTICE_PERIOD_OPTIONS`, `frontend/src/constants/candidateFields.js:14`). It has no "serving notice" option or last working day.

**Design**
- **Confirm first** on staging, in the browser, why the data doesn't show:
  - the collapsed frame;
  - the missing table in the Preview tab;
  - or an empty `candidate_table_html` (look for "Panel table could not be built" in the logs).
- **Preview.** The panel email's Preview tab renders the body with `candidate_table_html` at its placeholder (else at the end), as `placeCandidateTable` will. Compose it server-side as `panel.preview_html`, so the browser and the send use the same function. The separate frame is removed.
- **Fill box.**
  - Beside the preview, "Blank in this email" lists only the empty, fillable rows:
    - notice period (the list plus "Serving notice", with a last working day date);
    - qualification;
    - total experience;
    - Evalground score (a number or a %);
    - Zeko score, when there is no Zeko result or uploaded score;
    - current and expected CTC, on HR / CHRO / CEO rounds only (`showsCtc`).
  - Values already on file are not shown, so nothing is overwritten.
  - The preview re-renders with the typed values: the previews accept `table_fill` and save nothing.
- **Save on send.**
  - Schedule, reschedule and send-pack accept `table_fill`.
  - The values are validated with `backend/src/utils/candidateFieldRules.js` and saved on `rpa_cv` before the pack is built.
  - One timeline note is written: "Filled before the Tech 2 invite by <user>: notice period, Evalground score".
- **DDL** (additive, both databases, with a rollback): `rpa_cv.last_working_day date` and `rpa_cv.evalground_manual_score varchar(20)`. Don't reuse `IQScore`: it is the Excel upload's own column, and P11 maps it separately.
- **Table and dossier.**
  - The notice row prints "Serving notice · last working day 22 Nov 2026" when the date is set.
  - The Evalground row falls back to "72% (entered by HR)" when there is no Evalground result.
- **Send JD, CV & report** gets the same preview and fill box, from a new `GET /api/pipeline/interview/:scheduleId/send-pack-preview`.

**Files**
- `PipelineDrawer.jsx`: the Schedule / Reschedule window and the send-pack modal.
- `interviewSchedule.service.js`: the previews and the schedule and reschedule send.
- `interviewPanelPack.service.js`: the facts and the save.
- `panelCandidateTable.js`: the rows, fallbacks and placement.
- `backend/src/controllers/pipeline.controller.js`, `pipeline.routes.js`, `frontend/src/services/pipeline.js`.
- The DDL and its rollback.

**Tests**
- **Unit:** which rows count as blank and fillable for each round; the fallbacks; validation.
- **Integration on staging** (Graph intercepted, nothing sent): fill → saved → the table shows the values → the next preview has no blank.
- **Playwright:** the preview shows the table; filling refreshes it.
- **One real send** to our own address, checked in Outlook desktop and OWA, together with the open U03c check.

### E10 · Half ratings easy to give and visible (~3 h)
- **Today:**
  - The interviewer scorecard already stores halves: `<Rate allowHalf>` in `RatingRow` (`frontend/src/pages/InterviewScorecard.jsx:316-322`; skills :230; Final rating :275), rounded to 0.5 by `normalizeRating` (`backend/src/services/interviewScorecard.service.js:619-624`) and stored as `Decimal(2,1)` (`backend/prisma/schema.prisma:1194`).
  - The page shows no number, and a half star needs a click on the left half of a star, so HR read it as whole numbers only.
- **Change:**
  - Show the value beside each rating row ("3.5 / 5").
  - Add a hint ("Click the left half of a star for .5") and a small 0.5-step number box beside the stars.
  - The backend is unchanged.
- **Tests:** Playwright on the public scorecard page: 3.5 is given, shown and saved; the dossier shows 3.5.

### Carry-overs (~21 h)
- **A1–A6** from [PLAN-Phase3-UAT-Fixes-Nov.md](PLAN-Phase3-UAT-Fixes-Nov.md) ("After 16 Nov"):
  - A1: the panel report leaves out skipped rounds.
  - A2: no share link for a cancelled booking's recording.
  - A3: the leadership report's earlier-role bookings.
  - A4: the staff resume upload's text.
  - A5: the Excel orphan re-link.
  - A6: the fixture path.
- **PF-2, PF-3, PF-4** from the 18 Nov bug list. PF-1 is in S1.
- **U03c / U03d checks:**
  - one real send to our own address (Outlook / OWA);
  - the Zeko red-flags decision (fetching the Zeko report adds one Zeko API call per invite);
  - opening a real dossier download from the drawer.
- **MRF link fix, production steps:**
  - Run `backend/scripts/relink-orphan-mrfs.mjs` (report first, then `--apply` / `--link=`).
  - Confirm that the on-behalf designee is set and that `MRF_DELEGATE_DECISION_ENABLED=true`.
- **Still deferred by the owner,** listed so it isn't lost: screening reads the MRF budget by joining `rpa_mrf_jd_send` on email + role, not `mrf_id` (`backend/src/services/screening.service.js` ~686).

## 5. Safety, part 1 (Weeks 6–8, 50 h)
These are the High findings of the anti-hacking plan that reach data today, plus what must be in place before old candidates are mailed.

| Change | From | h |
|---|---|---|
| **Profile links:** a random stored token with an expiry; drop the base64 and email fall-backs; a dedicated rate limiter. An old link opens a "send me a new link" page that mails a fresh link to the email on file, so there is no mass re-send | Finding 1 / PF-1 (`emailNotification.service.js:507`, `candidate.controller.js:404-414, :430, :544`, `screening.service.js:2356`) | 10 |
| Email links built only from `config.cors.frontendUrl` | Finding 2 (`mrf.controller.js:157, 903, 1212, 1231`) | 2 |
| MRF prefill behind a manager-link token; only the form's fields returned | Finding 3 (`mrf.routes.js:73`, `mrf.controller.js:609-631`) | 4 |
| Recent uploads, stats and recruiter breakdown: staff only; `limit` capped at 50 | Findings 4, 35 (`dashboard.routes.js:14, 45, 51`) | 1 |
| Public MRF submit: Turnstile, its own limiter, a smaller file limit; `parent_id` only with the manager-link token. **This replaces P08** | Finding 7 | 4 |
| Vendor scope fails closed on a blank email; vendor reprocess checks ownership | Findings 9, 10 (`utils/vendorScope.js`, `vendor.controller.js:565`) | 3 |
| Refresh tokens removed (the screens never use them) | Finding 5 (`auth.service.js:123-132`, `auth.controller.js:147-199`) | 3 |
| Secrets encrypted (dotenvx); unlock keys out of the project folder; AI deny rules | Security Step 1 | 8 |
| Nightly `pg_dump -Fc` off the DB VM (7 daily, 4 weekly) and a monthly restore test (server admin); runbook entry | DB WS0 | 3 |
| DB network: Postgres firewalled with SSL; a Redis password (server admin, no dev hours) | Security Step 3 | — |
| Scale indexes (`CREATE INDEX CONCURRENTLY`), if a post-wave performance check flags them | DB WS1 | 8 |
| Tests and release | | 4 |

- **What users notice:** old profile links stop working, and a candidate can ask for a new one. Hiring managers see a captcha and get a personal MRF link (decision 2 in §13).

## 6. Bring old candidates back (Weeks 9–10, 37 h)

### M5 · "Please update your details" emails to archive candidates (~30 h)
- **Rules (v2 §3.2, 6 Nov call):**
  - Small daily batches, with a daily cap and a per-minute rate.
  - Joined candidates are excluded. Joined-and-left candidates are kept (decided 9 Nov), although Stage 2–3 plan O4 still lists this as a question for HR.
  - C2C candidates are never mailed, nor anyone without a valid email.
  - The first (pilot) batch only goes out after HR approves its wording and list.
- **Design:**
  - Tables for campaigns, recipients and suppressions.
  - A sender that honours the cap, with 429 handling and retry. Today's sender has neither (`emailNotification.service.js:72`).
  - An opt-out link plus a suppression list (DPDP).
  - The profile links use S1's random tokens with an expiry.
  - The campaign log (sent, delivered, form completed) feeds E02's "responses per mail-out".
- **Settings:** sending mailbox, daily cap, per-minute rate, pause.

### M2–M4 · Scheduled backup export (7 h)
- As in [PLAN-Phase4.md](../Phase%203%20Enhancements%20or%20Feedback/PLAN-Phase4.md) §4: a weekly CSV-in-ZIP export to an admin-only OneDrive folder.
- It now runs once the archive is live, because the ATS is then the only copy of the historical data.

## 7. Your requests, part 1 (Weeks 10–11, 41 h) and part 2 (Weeks 11–13, 60 h)
- **Designs:** v2 §6.
- **Part 1:** E03/E04 9 h, E05 14 h, E06 2 h, E07 3 h, P09 6 h, contingency 7 h. P08 moved to S1.
- **Part 2:** E01 10 h, E02 24 h, E08 16 h, contingency 10 h. E02's per-mail-out counts read M5's campaign log.

## 8. Reports (Weeks 13–18, 148 h)
- **Design:** v2 §5 (R00–R08, R10; P02 → R02, P07 → R10).
- **Waves:**
  - Wave 1 (R00–R02) ends ~Week 15.
  - Wave 2 (R03–R05) ends ~Week 16; its first monthly run is on the 1st after it goes live.
  - Wave 3 (R06–R08, R10) ends ~Week 18.
- **Recipients:** Chhaya and Sweta first.

## 9. C2C vendors (Weeks 18–24, 178 h)
- **Design:** v2 §4 (C0–C12, R09).
- **C12:** Internship is already an MRF Employment Type option, so C12 still adds C2C and Direct Consultant plus the three document templates.

## 10. Safety & speed, part 2 (Weeks 24–34, 300 h)

| Work | Source | h |
|---|---|---|
| Repo clean-up and guard rails: gitleaks history scan, untrack the items in finding 9 and the spreadsheets in §12, DB host replaced in docs, pre-commit hook, push protection | Security Step 2 | 8 |
| App hardening: no login token in URLs, scrypt hashing, hashed session tokens, HttpOnly cookie with CSRF, log masking, `npm audit` | Security Step 4 | 36 |
| Azure Key Vault (only if Azure access is confirmed) | Security Step 5 | 8 |
| Bots and crawlers: `robots.txt`, `X-Robots-Tag`, no-referrer, proxy rules | Anti-hacking 7b | 8 |
| Sign-in, sessions, live updates, account lockout; second factor for admins | Anti-hacking 8, 8b | 45 |
| HTML and script injection: escaped templates, server-side cleaning, safe links, CSP | Anti-hacking 9 | 20 |
| Uploads and libraries: multer 2, an `xlsx` replacement, zip limits, intake byte check, body limits | Anti-hacking 10 | 20 |
| AI guard rails and provider data settings | Anti-hacking 11 | 20 |
| Company separation (0.5 day if one company is live) | Anti-hacking 12 | 4 |
| Input checks and small fixes | Anti-hacking 13 | 16 |
| Audit trail, alerts, log retention, incident checklist | Anti-hacking 14 | 24 |
| `pg_stat_statements`, staging and production isolation, `resume_tsvector` DDL into the repo | DB WS0 (rest) | 6 |
| Candidate identity table (email / phone lookups served by an index) | DB WS2 | 24 |
| Query hardening (keyword / JD search, candidate list, analytics, dashboard, Redis `KEYS`) | DB WS3 | 32 |
| Archiving of append-only logs and email bodies | DB WS4 | 16 |
| Operations follow-through | DB WS6 | 4 |
| Full regression (Playwright sign-in flow, UAT walkthrough) | | 5 |
| Change every key, the week after the release | Security Step 6 | 4 |

- **User impact:** everyone signs in once more, and admins set up a second factor.
- **Optional:** an outside penetration test against staging after the release (not in the hours).

## 11. Platform items (Weeks 34–43, 256 h)
- **Design:** v2 §7, with one change: P04 follows the WhatsApp plan (Meta Cloud API direct, ~70 h; v2 had 24 h).
- **Hours:** P01 16, P03 48, P04 70, P05 20, P06 20, P10 12, P11 20, L05 24, contingency 26.
- **Meta onboarding** (business verification, number, template approval) starts at least 3 weeks before P04.

## 12. Repo note: candidate data in `docs/Phase 4/`
- **What:** commit `02247c7` ("Sweta Bug", 18 Nov), now in `project-staging`, added two spreadsheets:
  - `docs/Phase 4/proof-pack-ms-access-staging-20261117-1001.xlsx`;
  - `docs/Phase 4/MS Access Migration - Detailed Report for HR (Staging, 17 Nov 2026).xlsx`.
- **Contents:** both hold candidate personal data.
  - The not-imported sheet has 77 rows with name, phone, email and company.
  - The side-by-side field values cover 140 candidates.
- **The rule:** the Stage 2–3 plan §3 and §6.1 keep evidence files outside the repository, in the HR-only folder.
- **Owner's choice (20 Nov):** Harish and Pankaj handle it themselves; this plan changes nothing in git. The natural slot is Security Step 2 (item 11), unless they act sooner.
- **Options:**
  - Untrack the files and add an ignore rule. They stay in history.
  - Rewrite history on the shared branch. That needs a force-push and coordination.
  - Check that the GitHub repo is private.
- **Until then,** add no further evidence files under `docs/`.

## 13. Inputs and decisions register
Not in the stakeholder doc (owner's choice). Ask for each input before the week shown.

| # | Input / decision | Item | Owner | Before | Recommended |
|---|---|---|---|---|---|
| 1 | Zeko red flags in panel packs (one Zeko API call per invite) | Carry-over | Harish | Week 5 | — |
| 2 | Hiring-manager MRF form: a personal link instead of a typed email (anti-hacking decision 4) | S1 | Chhaya / Sanghamitra | Week 6 | Personal link |
| 3 | Old profile links: "send me a new link" page, or re-send to every pending candidate | S1 | Harish / Chhaya | Week 6 | "Send me a new link" page |
| 4 | Mailer: sending mailbox, daily cap, wording; joined-and-left in or out (Stage 2–3 plan O4) | M5 | Chhaya | Week 9 | Dedicated mailbox; ~2,000/day; joined-and-left kept; one reminder after 7 days |
| 5 | Recording retention: 18 or 24 months | E06 | Sanghamitra | Week 10 | 18 months |
| 6 | Who may replace a JD; hold / closed email wording and the stages left out | E01, E08 | Chhaya | Week 11 | HR Admin Recruiter and above; leave out documents, offer, hired |
| 7 | Priority scale, recruiter owner, cost rates, who enters manual costs, meaning of "Selected" | R01, R06, R07 | Chhaya | Week 13 | 1–3 scale; one owner per MRF; recruiter, monthly; "Selected" = has an offer |
| 8 | Website sender pattern | R10 | RT / IT | Week 16 | — |
| 9 | C2C data model; candidate contacts from Zeko Functional under the NDA; no-contact upload for placement vendors | C0, C10, C11 | Sanghamitra / Chhaya | Week 18 | `rpa_cv` + `candidate_type`; yes, from Zeko Functional; not now |
| 10 | Document templates: Full-time, C2C, Intern | C12 | Chhaya | Week 18 | — |
| 11 | Anti-hacking owner decisions 1, 2, 3, 5, 6: companies live, email intake in production, second-factor type, AI provider data settings, Cloudflare | S2 | Harish / owner | Week 24 | As in that plan |
| 12 | Azure access for Key Vault | S2 (Step 5) | Owner / IT | Week 24 | — |
| 13 | WhatsApp Business number and Meta business verification | P04 | Sweta / Harish | Week 31 | Meta Cloud API direct |
| 14 | Migration questions O1, O3, O4, O5 | Items 1–3 | As in that plan | As in that plan | — |

## 14. Coverage

| Source | v3 item |
|---|---|
| v2 M1′, migration build & load; MS Access, Excel / Naukri, resume stages | 1–3 (scheduled from the Stage 1 and Stage 2–3 plans) |
| v2 M2–M4 backup export | 6 |
| v2 phased mailer (4.1) | 6 (M5) |
| v2 C0–C12, R09 | 10 |
| v2 R00–R08, R10 | 9 |
| v2 E03/E04, E05, E06, E07, P09 | 7 |
| v2 P08 | 5 (S1, finding 7) |
| v2 E01, E02, E08 | 8 |
| v2 P01, P03, P04, P05, P06, P10, P11, L05 | 12 |
| v2 P02 → R02, P07 → R10 | 9 |
| v2 P12 | Done as L11 (Phase 3) |
| L03 flexible stages, L04 MRF hold | Done in Phase 3 |
| 20 Nov feedback: blank rows / previews, half ratings | 4 (E09, E10) |
| A1–A6, PF-2/3/4, U03c / U03d checks, MRF relink | 4 (carry-overs) |
| PF-1 / anti-hacking findings 1–5, 7, 9, 10, 35; Security Steps 1 and 3; DB WS0 backups, WS1 | 5 (S1) |
| Security Steps 2, 4, 5, 6; anti-hacking 7b, 8–14; DB WS0 (rest), WS2–WS4, WS6 | 11 (S2) |
| DB WS5 (legacy migration) | Superseded by the Stage 1 and Stage 2–3 plans (items 1–3) |

## 15. Verification of this plan
- **Hours:** the item hours in §2 add up to 1,194 (migration 84 + Phase 4 1,110).
- **Weeks:** the week ranges follow the cumulative capacity in §2.
- **Stakeholder doc:** shows the same twelve rows, hours, weeks and optional dates.
- **Workbook:** the "Phase 4 - Updated" sheet carries the same week ranges (updated 20 Nov).
