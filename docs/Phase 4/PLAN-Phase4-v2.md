# Implementation plan: Phase 4 (v2): milestones 4.1–4.5

**Date:** 9 Nov 2026 · **Supersedes:** [PLAN-Phase4.md](../Phase%203%20Enhancements%20or%20Feedback/PLAN-Phase4.md) (7 Oct) · **Sheet:** "Phase 4 - Updated" in `ATS App - Phase wise Task Items.xlsx` (the updated copy in this folder)

**Companion files:**
- [PLAN-Phase3-UAT-Fixes-Nov.md](PLAN-Phase3-UAT-Fixes-Nov.md): the Phase 3 fixes that run alongside (U01–U11)
- [Phase-4-Milestones.md](Phase-4-Milestones.md): the schedule for Chhaya and Sanghamitra
- [PLAN-Phase3-Now.md](../Phase%203%20Enhancements%20or%20Feedback/PLAN-Phase3-Now.md): conventions (§3: DDL, tests, settings, cron, email safety, changelogs) and release steps (§6). They apply to every item and are not repeated.

**Inputs:**
- [MS_Access_Vendors_Session1_Notes.md](MS_Access_Vendors_Session1_Notes.md) (6 Nov call)
- `Recruitment Reports Format.docx`
- `Email Body Table for CHRO,CEO round and Tech Rounds (with CTCs).docx`
- `Recruitment_Process_Phases (1).xlsx`
- the "Nov 3 Feedback" block of the "Phase 4 - Updated" sheet (rows 60–74)

All paths are relative to `AAPNA-ATS/`. Line numbers were checked on `harish-project-staging-v30` (head `8c4c3a9`). "S:" means `backend/prisma/schema.prisma`.

---

## 1. Context and scope

**What changed since the 7 Oct plan:**
- **MS Access / historical data moved to the top.** All of the following must be in the ATS by **16–20 Feb 2027**, so that the ATS can work as the search database if the Naukri renewal is delayed:
  - the Access data (about 4.82 GB, one table per role, about 253 columns);
  - the Naukri exports for 2023–25 and RESDEX resumes;
  - the bulk resume folder;
  - Rakhi's names-only Excel;
  - the pre-ATS career-form Excels.
- **C2C is approved** (Sanghamitra), so it is no longer on hold.
- **A reports module** is wanted. The Power Automate daily and monthly reports have stopped.
- **Twelve "Nov 3" asks and the 6 Nov call's requests** came in from the recruitment team.

**Decisions (Harish, 9 Nov):**
- Two developers, about 70 h/week in total.
  - **Pankaj:** 4.1 migration, then 4.4.
  - **Harish:** Phase 3 fixes, then **4.2 C2C, then 4.3 Reports**.
- P01–P11 stay in Phase 4, in a new order.
- Joined-and-left candidates are **kept** in the migration mailers; only candidates currently Joined are left out.

**Out of scope here:**
- the Phase 3 UAT fixes (their own plan);
- L03 Flexible stages. The sheet says Yet-to-start, but UAT passed skip and drag-and-drop. **Harish to confirm what, if anything, is left.**

## 2. Milestones and dates

**Assumptions:**
- Today is Mon 9 Nov 2026.
- 21 Dec – 1 Jan runs at about half capacity; 26 Jan is a holiday.
- Capacity to 23 Apr is about **1,600 h**.
- Item hours are estimates. Each milestone carries a contingency line.
- The dates also allow for UAT cycles and the inputs we need from Chhaya.

| Milestone | Owner | Build window | Staging → Production | Hours |
|---|---|---|---|---|
| Fix release 1 (Phase 3 track) | Harish | 9–18 Nov | 20 Nov → **27 Nov** | 36 |
| Fix release 2 (Phase 3 track) | Harish | 23 Nov – 3 Dec | 4 Dec → **11 Dec** | 44 |
| **4.1 MS Access & historical data** | Pankaj | 9 Nov – 5 Feb | approach chosen **27 Nov**; staging rehearsal **22 Jan**; production loads **27 Jan – 5 Feb**; **done 12 Feb** | ~130–230 (depends on the option) |
| **4.2 C2C vendors** | Harish | 7 Dec – 29 Jan | UAT 1–10 Feb → **19 Feb** | ~178 |
| **4.3 Reports** (3 waves) | Harish | 1 Feb – 12 Mar | **19 Feb** daily/weekly · **26 Feb** monthly (first run 1 Mar) · **19 Mar** the rest | ~148 |
| **4.4a Quick asks** (filler during 4.1 waits) | Pankaj | Dec – Jan | **22 Jan** | ~45 |
| **4.4b Remaining asks** | Pankaj | 22 Feb – 12 Mar | **19 Mar** | ~60 |
| **4.5 Platform items** | Both | 22 Mar – 9 Apr | **23 Apr 2027**: Phase 4 complete | ~210 |
| **Total** | | | | **~850–950** |

**Gap between planned hours and capacity:** about 650–750 h. It covers UAT and support, data surprises, production issues and the time spent waiting on inputs. If the inputs arrive early, 4.4 and 4.5 can move forward.

**Rules:**
- **Production freeze 27 Jan – 5 Feb** (hotfixes only) while the production loads run.
- **Contingency:** if the 4.1 staging rehearsal slips past 22 Jan, Harish joins 4.1, and C2C / Reports slip by the same amount.
- **Swap rule:** any 4.4 ask can swap places with an equal-sized C2C or Reports item if the recruitment team needs it sooner.

---

## 3. Milestone 4.1 · MS Access & historical data (Pankaj)

#### M1′ · Discovery and approach
**High · 10 h · Replaces M1 "MS Access feasibility"**

**Goal**
- **Today:** we don't know the data's format or volume, so no design can be fixed yet.
- **Change:** gather what's needed to choose one of the options below (or a mix), and agree the business rules.
- **Done when:** by **27 Nov**, the option is chosen and the open decisions in §3.3 are answered. A detailed `docs/Phase 4/MIGRATION-PLAN.md` follows by **4 Dec**.

**What to gather (from Chhaya, by 13 Nov):**
- the final folder list;
- the smallest Access table (Build & Release) and one large one;
- row counts and column headers per source;
- the status values that mean Joined / Joined and left;
- the resume count and file formats;
- whether the original Access file(s) can be shared, with format, size and password.

**Why the normal HR Manual Upload can't carry this as it is** (found 9 Nov):
- **Every Excel row goes through the AI, one at a time:** about 7 s a row, roughly 8 days for 100k rows. See `backend/src/services/hrUpload.service.js:1226-1232` and the N41 measurements in [PLAN-N41-upload-speed.md](../Phase%203%20Enhancements%20or%20Feedback/PLAN-N41-upload-speed.md).
- **Only the first sheet is read** (:1173-1174).
- **Data is lost or wrong:**
  - the round scores are dropped on create (:1607-1671);
  - `createdAt` is set to "now";
  - the spreadsheet is saved as each row's resume (:1201-1216; fixed by U01).
- **Emails go out at once:** the welcome and missing-data emails are sent straight away (`runPostProcessing` :1887, :1928-1931).
- **Rows with no email are rejected** (:1324-1343).
- **Dedup is the wrong way round for this:**
  - it matches email or phone only, newest match first (`findExistingCandidateMatch` :489-506);
  - the new value wins (`prefer` :564);
  - phones are not normalised.
- **No way to label or filter:** there is no `intake_source`, no tag that isn't tied to a JD, and no source filter on Search Candidate (`backend/src/services/candidate.service.js:627`).

### 3.1 Options

| Option | How it works | Best when | Watch-outs | Rough effort* |
|---|---|---|---|---|
| **A · Mapped import script (no AI)** | Each Access table, and each Naukri or career-form sheet, is exported to CSV/Excel. A one-off script maps the columns per source and loads them into the candidate table in batches, with a dry run and a per-row report. | Columns are reasonably clean; any volume (100k+ rows in hours, not days) | Mapping work per source; developer-run, so the team has no screen for it | ~130–170 h |
| **B · Excel fast path in HR Manual Upload** | Extend the existing upload: map known headers without the AI (N41 H2) and run several rows at once (H1). An "import mode" reads all sheets, keeps the first record and sends no emails. The recruitment team uploads sheet by sheet. | Moderate volume (tens of thousands of rows) and the team wants to upload in phases itself. It also speeds up everyday and future ad-hoc bulk uploads | Slower at large volume; runs inside the web server (memory; first-sheet-only today); duplicates go to manual review unless an auto-merge is added | ~110–150 h |
| **C · Direct MS Access integration** | Read the Access file itself, table by table, with no manual export per sheet. The reader can be the pure-JS `mdb-reader` library, `mdb-export`, or ODBC on a Windows machine with the Access Database Engine. Then map and load through the same mapping layer as A. | Chhaya can share the Access file(s) rather than Excel exports; many tables; avoids Excel's 1,048,576-row sheet limit and the effort of exporting each sheet; can be re-run if the Access data changes | Needs the original `.accdb` / `.mdb`. Access caps a file at 2 GB, so 4.82 GB probably means several files, or that the data is already in Excel. A password or encryption blocks it. ODBC needs Windows (the servers run Linux), so it would run locally or use `mdb-reader` | ~140–190 h |

\*Each figure covers the import, resume matching, the source filter, the phased mailer and the rollout. A mix shares the mapping layer and the mailer.

**Initial lean: probably a mix.**
- The large Access tables go through **C** if the file is available and readable, otherwise **A**.
- The smaller Excel sources (the Naukri years, the career forms, Rakhi's list) and **future ad-hoc bulk uploads** go through **B**, so the team can run them from the upload screen.

**Resumes** (the bulk folder and RESDEX) need text extraction and contact matching whichever option is chosen. The AI is used only for resumes that match no one.

### 3.2 Rules that hold for every option
- **Marker:** every record carries an "Access data" source marker (or the source name, e.g. "Naukri 2024"), and Search Candidate can filter on it, so management can verify the full import.
- **Duplicates:** keep the **first** record; fill only blanks from later copies; never overwrite a current ATS candidate's values.
- **During the import:** no emails, no AI insights, no per-row OneDrive upload.
- **Dates:** the original record dates are kept, so legacy rows don't count as "new this month" on dashboards.
- **Missing-details mailers** go in phases:
  - throttled, with an opt-out link;
  - **candidates currently Joined are excluded; joined-and-left candidates are kept;**
  - C2C candidates are never mailed.
  - Today's sender has no throttle and no 429 handling (`backend/src/services/emailNotification.service.js:72`), so the mailer needs both.
- **Rollout:** staging rehearsal → Chhaya verifies → production in phases, with a `pg_dump` before each load.

### 3.3 Open decisions (Chhaya unless noted, by 20 Nov)

| # | Decision | Recommended |
|---|---|---|
| D-M1 | Dedup key | Email or phone, normalised; never the name alone |
| D-M2 | A legacy row matches a current ATS candidate | Never overwrite; fill blanks only |
| D-M3 | Name-only rows (e.g. Rakhi's list) | Not imported; listed for the team to complete. They can't be mailed without an email address |
| D-M4 | Mailer: sending mailbox, daily cap, phase order, reminders (Chhaya / Harish, by 8 Jan) | A dedicated mailbox if possible; about 2,000/day pending the tenant limit; newest data first; one reminder after 7 days; opt-out link (DPDP) |
| D-M5 | Which legacy status values mean "Joined" (excluded) and "Joined and left" (kept) | Listed by Chhaya during discovery |
| D-M6 | Imported candidates are visible in Screening as well as Search | Yes, labelled with their source |

### 3.4 Dates
- **Chhaya delivers:** the folder list and samples by **13 Nov**; all files by **4 Dec**.
- **Approach:** option chosen by **27 Nov**; detailed migration plan by **4 Dec**.
- **Staging:** full dry run on staging by **18 Dec**; rehearsal of all sources, plus the mailer, by **22 Jan**.
- **Production:** loads **27 Jan – 5 Feb**; **done 12 Feb** (deadline 16–20 Feb).
- **Mailers:** the pilot phase (200–500) around **10 Feb**, after Chhaya approves; later phases weekly into March.

#### M2–M4 · Scheduled backup export
**Medium · 7 h · 15–19 Feb (Pankaj)**

As designed in the [old plan](../Phase%203%20Enhancements%20or%20Feedback/PLAN-Phase4.md) §4 (M2–M4). It now runs after go-live, because the ATS becomes the only copy of the historical data.

---

## 4. Milestone 4.2 · C2C vendors (Harish)

**Scope (6 Nov):** C2C vendors send candidates without contact details; the business example is "auto-pick the vendor email ID". Personal contact details usually arrive at the Zeko Functional stage. Placement vendors and direct freelancers are already covered in Phase 3. Freelancers follow the full-time process with a work order; interns use skip + MRF and need their own document template.

| ID | Task | h |
|---|---|---|
| C0 | Data-model decision | 4 |
| C1 | Database schema | 6 |
| C2 | Vendor registration | 4 |
| C3 | Share JD with vendors | 8 |
| C4 | Upload, dedup and persistence | 16 |
| C5 | Review queue | 9 |
| C6 | C2C screening and main-pool exclusions | 12 |
| C7 | C2C portal | 10 |
| C8 | Verification | 22 |
| C9 | Documentation | 1 |
| C10 | Upload with no candidate email or phone | 6 |
| C11 | Contact details at the Zeko Functional stage | 8 |
| C12 | Document templates by engagement type | 12 |
| R09 | C2C reports and the monthly reporting-manager feedback form | 30 |
| | Contingency (20%) | 30 |
| | **Total** | **178** |

#### C0 · Data-model decision
**High · 4 h · by 11 Dec**

**Goal:** choose where C2C candidates live before anything is built.

**Current behaviour**
- The old design stores C2C candidates in a separate `rpa_cv_c2c` table.
- The whole pipeline hangs off `rpa_cv`: `rpa_shortlisted_candidates.cv_id` is a foreign key to it (S:343), and the dossier, scheduling, Zeko, Evalground and offer modules all read `rpa_cv`.
- So a separate table would also need every one of those modules taught to read it. The old plan's 83 h did not cover that.
- Nothing C2C-related exists in the code yet (no `vendor_type`, `rpa_cv_c2c`, `share-jd` or `SOURCE_PROFILE`).

**Design (recommended):** C2C candidates live in `rpa_cv`, with `candidate_type` (`main` | `c2c`), `c2c_vendor_id` and `already_in_main_pool`. The pipeline, dossier, scheduling and offer are reused as they are. Instead of a separate table:
- **Candidate-facing emails go to the vendor's email** until the recruiter records the candidate's own contact details at Zeko Functional (C11).
- **No 90-day lock** (`vendorLockExpiry()` is skipped).
- **Main-pool exclusions:** dedup, screening, Search Candidate, dashboards, mailers and analytics leave out `candidate_type='c2c'` unless a filter asks for them (C6).
- **Main-pool match:** a C2C upload that matches a main-pool candidate (name + any known contact) sets `already_in_main_pool`. It never merges.

**Open decision** (Sanghamitra): this model, and whether storing the candidate's contact details from the Zeko stage onward is allowed under the vendor NDA. Recommended: yes, from the Zeko stage only.

#### C1–C9 · Old work packages, re-cut to the C0 model
The task rows are those of the [old plan](../Phase%203%20Enhancements%20or%20Feedback/PLAN-Phase4.md) §3.2 (workbook rows 3–42). They change as follows:

- **C1 Schema:**
  - `rpa_users`: `vendor_type`, `contact_number`, `vendor_skills`. NULL means placement.
  - `rpa_cv`: `candidate_type`, `c2c_vendor_id`, `already_in_main_pool`.
  - `rpa_upload_jobs.vendor_type`.
  - New `rpa_mrf_vendor_shares`.
  - No `rpa_cv_c2c` tables and no UNION view.
- **C3 Share JD:** as planned. `generateMrfEmailTable` moves to `backend/src/services/mrfEmail.helpers.js`. The JD is attached with `getMrfJdAttachment` (`backend/src/services/jdAttachment.service.js:83`). Vendors see only the MRFs shared with them; `listUploadMrfs` (`backend/src/controllers/vendor.controller.js:206-216`) shows every open JD today.
- **C4 Upload:**
  - A `SOURCE_PROFILE` in `runBatchParsing` (`hrUpload.service.js:1108`) with a `c2c_vendor` profile: insert with `candidate_type='c2c'`, `applyLock:false`, `notifyCandidate:false`, `crossCheckMainPool:true`.
  - Routed by `req.user.vendor_type` in `uploadResumes` (`vendor.controller.js:223`).
  - The default profiles must behave exactly as today.
- **C5 Review queue:** C2C duplicates (same vendor + name, or a contact match) use the existing review queue with a C2C tab. Staff only.
- **C6 Screening:** C2C search and the three-axis score as planned (skills / CTC-rate / notice). **Plus the main-pool exclusions above**, with a test per query family.
- **C7 Portal:** a C2C vendor portal with no contact fields and an NDA banner; the dashboard C2C variant.
- **C8 Verification:** as planned, rewritten for the single-table model.
  - The personal-data check becomes: no candidate contact is stored before C11, and no email goes to a C2C candidate's own address.
  - **Row 41 (the full placement regression) stays the release gate:** `vendorIsolation`, `vendorNotification`, `vendorNotification.integration`, `csvExport`.
- **Line references corrected** from the old plan: `rpa_mrf` is at S:173, `runBatchParsing` at :1108, `runPostProcessing` at :1887, `uploadResumes` at `vendor.controller.js:223`.

#### C10 · Upload with no candidate email or phone
**High · 6 h**
- **Today:** a resume with no valid email is rejected (`hrUpload.service.js:1324-1343`), and an HR alert is sent per row.
- **Change:** under the `c2c_vendor` profile, the email is optional. The vendor's email is recorded as the contact. Dedup within C2C uses vendor + name + any contact found.
- **Open decision** (Chhaya): do placement vendors also get the no-contact upload? (Phase 1–2 UAT asked for it.) Recommended: not in 4.2; revisit after C2C has run for a month.

#### C11 · Contact details at the Zeko Functional stage
**High · 8 h**
- At Zeko Functional, the recruiter enters the candidate's email and phone (from the vendor) in the Zeko modal.
- Before that, Zeko and every candidate email go to the vendor's email.
- Every later email uses the candidate's own address. The change is logged on the timeline.

#### C12 · Document templates by engagement type
**Medium · 12 h**
- **Today:** one global document checklist (`rpa_document_checklist_items`, S:1274-1284; `requestDocuments`, `backend/src/services/documentCollection.service.js:218`).
- **Change:**
  - an `engagement_type` column on the checklist (Full-time / Direct consultant / C2C / Intern);
  - the request uses the journey's MRF engagement type;
  - MRF `employment_type` (S:193; options at `frontend/src/pages/MrfSubmit.jsx:89-90`) gains Intern, C2C and Direct Consultant (free text, no DDL).
- **Needs:** Chhaya's three templates by **8 Jan**.

#### R09 · C2C reports and the monthly reporting-manager feedback form
**Medium · 30 h**
- **The C2C vendor-wise tracker** uses the same metrics as R07, filtered to C2C.
- **The C2C resource-wise monthly report:**
  - a small `rpa_engaged_resources` record per joined C2C candidate: reporting-manager email, start/end date, contract rate, NDA / work-order flags, status (Active / Inactive / On hold), renewal and conversion;
  - filled at offer or joining.
- **The monthly feedback form:**
  - a no-login form to the reporting manager each month, rating Skill / Quality / Timeliness / X-factor from 1 to 5 with comments, plus tasks assigned, expectations and a final comment;
  - **two reminders, two days apart.**
  - **Reuse:** the scorecard token, public route and single-use claim (`backend/src/services/interviewScorecard.service.js`); the rating table pattern (`rpa_interview_scorecard_skill`, S:1217-1227).
  - Reminders come from a new sweep with its own settings. The shared `reminder_interval_days` / `reminder_max_count` in `backend/src/jobs/reminderScheduler.js` apply to every type, so they can't be used here.
  - The new link type is listed in Forms & Links (`backend/src/services/formsLinks.service.js`).

---

## 5. Milestone 4.3 · Reports (Harish)

**Formats:** `Recruitment Reports Format.docx`.
**Recipients (6 Nov):** never straight to Sanghamitra or Abhijit at first. Staging goes to Harish's team; production goes to **Chhaya and Sweta for 1–2 months**, then the agreed management list.

**What the data supports today:**
- **Outcomes:** `rpa_candidate_pipeline.final_outcome` / `closed_at` (S:814, :820; values in `backend/src/config/pipelineStages.js:142-152`).
- **Offers:** `rpa_offers` (S:1302-1321). Re-recording "shared" overwrites `shared_at` (`backend/src/services/offer.service.js:191-196`); `created_at` keeps the first date.
- **"Hired" means two things:**
  - `HIRED_OUTCOMES` (`pipelineStages.js:183`) is "approved or joined";
  - `JOINED_OUTCOMES` (`backend/src/services/pipelineAnalytics.helpers.js:259`) is "joined or joined-and-left";
  - so each report must name which one it uses.
- **Joined can be assumed rather than confirmed:** `runPostJoiningAutoClose` (`backend/src/jobs/offerSweep.js:122`) marks Joined 90 days after the planned joining date.

**What the data doesn't support:**
- leaving date;
- confirmed actual joining date;
- MRF priority on the 1–3 scale;
- a recruiter owner per MRF;
- intern details;
- cost rates and job-board costs.

| ID | Task | h |
|---|---|---|
| R00 | Report foundation | 20 |
| R01 | Data capture for reports | 14 |
| R02 | Position reports: daily 8 pm, weekly HM update, 15-day, monthly | 16 |
| R03 | Monthly hiring and recruiter/vendor-wise joining | 10 |
| R04 | Monthly offer report | 6 |
| R05 | Position open-to-close days | 5 |
| R06 | Cost to hire | 14 |
| R07 | Placement vendor tracker and scorecard | 12 |
| R08 | Internship report | 14 |
| R10 | Website candidates report (was P07) | 12 |
| | Contingency (20%) | 25 |
| | **Total** | **148** |

**Waves:**
- **Wave 1:** R00–R02. Staging 12 Feb → production **19 Feb**.
- **Wave 2:** R03–R05. Staging 22 Feb → production **26 Feb**; first monthly run **1 Mar**.
- **Wave 3:** R06–R08 and R10. Staging 12 Mar → production **19 Mar**.

#### R00 · Report foundation
**High · 20 h**
- **Runner:** one job per schedule under `runJob` (`backend/src/utils/jobRunner.js`), in India time. Several existing jobs run on server-local time (`offerSweep`, `documentReminder`, `reminderScheduler`); copy `backend/src/jobs/mrfHoldSweep.js:57` instead.
  - Schedules: daily 20:00, Monday 09:00, the 1st and 16th 09:00, the 1st 09:00.
- **Run once per period:** a new table `rpa_report_runs` (report key, period, status, sent_at). The claim stops a local backend that shares the staging database from sending twice; see the comment in `jobRunner.js:10-13`.
- **Output:**
  - an xlsx/CSV attachment (`buildCsv`, `backend/src/utils/csvExport.js:191`; workbook pattern `renderDossierWorkbook`, `backend/src/exports/candidateDossier.export.js:916`);
  - plus an HTML summary table in the body (`wrapBrandedEmail`, `backend/src/services/emailLayout.service.js:161`).
- **Recipients:** one flow key per report in `backend/src/config/emailRecipients.js`, static and modelled on `scorecardSubmitted` (:92). They are editable in the Email Routing tab.
- **Screen:** a "Reports" page to download any period, or "Send now" (admin).

#### R01 · Data capture for reports
**High · 14 h · DDL**
- **MRF priority** on the client's scale (1 / 1.2 / 1.5 / 2 / 2.5 / 3), set at approval or by the recruiter. Today only `required_in` exists (S:179).
- **MRF recruiter owner(s):** `rpa_mrf` has no recruiter field.
- **Journey:** the actual joining date (confirmed by the recruiter, not assumed), the leaving date and the leaving reason, for `joined_and_left`. Today "there is no leave column" (`backend/src/services/pipeline.service.js:1862-1867`).
- **Settings:** cost rates (Evalground, Zeko, resume download, job post, mass mailer, panel hour, recruiter hour).

#### R02 · Position reports: daily 8 pm, weekly HM update, 15-day MRF report, monthly
**High · 16 h · absorbs P02**
- One row per open position, with the 18 fields of the daily report format. Built on `getOpenPositions` / `buildRow` (`backend/src/services/openPositions.service.js:289, :179`), which already give applied, shortlisted, rejected, in pipeline, moved forward, interviews, offers, joined, days open and stage reach for any range (`backend/src/utils/analyticsRange.js:52, :63`).
- **Added:**
  - tests shared / cleared (assessment invites and Zeko links);
  - first / second round counts (`rpa_interview_schedule`, held);
  - client interaction;
  - final and joining status;
  - priority and recruiter ownership from R01.
- **The same data in four windows:** daily (8 pm); weekly on Monday as the **HM update** (this replaces P02's separate digest); every 15 days as the "MRF report"; monthly.
- The weekly HM update goes to the recruitment team first. Sending it straight to hiring managers is a later switch of its flow key.

#### R03 · Monthly hiring report and recruiter/vendor-wise joining
**Medium · 10 h · 1st of the month**
- Total hiring, Joined, Yet to join, Joined and left, Did not join, Reference candidate (`rpa_cv.is_referral`, S:154-156); per recruiter / vendor.
- **Build on:**
  - `getPipelineAnalytics` (`pipeline.service.js:2479`): its vendor table (:2696-2722) is extended to the four joining states;
  - `getRecruiterBreakdown` (`backend/src/services/dashboard.service.js:416`) for recruiter names.
- "Hiring difficulty level" comes from the R01 priority.

#### R04 · Monthly offer report
**Medium · 6 h**
- Candidate, offer release date (`rpa_offers.created_at`), closure owner (`acted_by` on the closing event; empty when auto-closed), position criticality (R01), position, candidate status, recruiter.

#### R05 · Position open-to-close days
**Medium · 5 h**
- The documents-submitted date (the latest `rpa_candidate_documents.uploaded_at`) minus the position open date (`decided_at`, else `created_at`; same rule as `mrfTiming`, `backend/src/services/openPositions.helpers.js:273-279`).
- Add a documents step to `positionMilestones` (:249).

#### R06 · Cost to hire
**Medium · 14 h · per offer**
- **Counted:**
  - Evalground tests attempted (`rpa_assessment_results` with a `pipeline_id`);
  - Zeko interviews completed (`rpa_zeko_candidate_pipeline`);
  - panel hours (held bookings × panel size);
  - mass mailers (the 4.1 mailer).
- **Entered by hand per MRF:** job posts, resume downloads, recruiter hours, one-time vendor cost.
- **Rates** come from R01.
- **Open decision** (Chhaya): who enters the manual costs, and when.

#### R07 · Placement vendor tracker and scorecard
**Medium · 12 h · monthly**
- **The 11 metrics** in the format, per vendor (`rpa_upload_jobs.vendor_email`, vendor-source journeys, offers, outcomes).
- **"Positions assigned"** has no source until C3 vendor sharing exists. Until then it uses the distinct MRFs each vendor uploaded against.
- **The weighted scorecard:**
  - **derived:** profile quality (shortlist rate), conversion, turnaround (upload minus open date), joining and retention;
  - **monthly manual ratings:** commercial and compliance.
- **Caveat:** only some vendor uploads carry a `cv_id` (`pipeline.service.js:2702-2707`), so the ratios are marked "approximate" until enough data exists.

#### R08 · Internship report
**Medium · 14 h**
- Intern fields captured at the documents stage for Intern engagements (C12): college, current semester, year of passing, CGPA, stipend, duration, department / project, reporting manager.
- HR Ops review fields (Review 1/2, HR feedback, overall rating, completion, conversion, reason for leaving) are entered in the ATS.
- Existing sources: `a10th` / `a12th` / `graduation` (S:118-120), Evalground %, joining date.

#### R10 · Website candidates report (was P07)
**Medium · 12 h · daily 08:00 + the 1st**
- As designed in the old plan's P07, except the intake source comes from 4.1's source marker instead of a new column.
- Needs RT/IT to confirm the website sender pattern.

---

## 6. Milestone 4.4 · Recruitment-team asks (Pankaj)

**4.4a (filler during 4.1 waits, release 22 Jan):** E03/E04, E05, E06, E07, P08, P09.
**4.4b (22 Feb – 12 Mar, release 19 Mar):** E01, E02, E08.

| ID | Task | h | Release |
|---|---|---|---|
| E03/E04 | Resume upload and edit from Search Candidate | 9 | 4.4a |
| E05 | Recruiter notes with @mentions | 14 | 4.4a |
| E06 | Recording retention of 18 months or more | 2 | 4.4a |
| E07 | Recording-only sharing outside the ATS | 3 | 4.4a |
| P08 | Captcha on the public MRF form | 4 | 4.4a |
| P09 | Zeko 90-day re-interview check | 6 | 4.4a |
| | Contingency | 7 | 4.4a |
| E01 | Replace the JD file after approval | 10 | 4.4b |
| E02 | Form-responses module | 24 | 4.4b |
| E08 | Hold / closed mailers to pipeline candidates | 16 | 4.4b |
| | Contingency | 10 | 4.4b |
| | **Total** | **105** | |

#### E01 · Replace the JD file after approval
**Medium · 10 h · 6 Nov "JD editing" (logged as a change request)**
- **Today:** the JD link or MRF can be edited, but the PDF file itself can't be replaced. Hiring managers sometimes upload vague or old JDs.
- **Change:**
  - admin / recruiter can upload a replacement JD on an approved MRF;
  - the old file is kept as a version (who, when, why);
  - the AI JD summary is re-run;
  - JD attachments use the new file (clear the `getMrfJdAttachment` cache);
  - candidates already contacted are not re-mailed.
- **Open decision** (Chhaya): which roles may replace it. Recommended: HR Admin Recruiter and above.

#### E02 · Form-responses module
**High · 24 h · Nov 3 #4, #5, #8, #10; Process Phases "Filled form responses"**
- **Today:** about 40% exists:
  - Analytics → position → "Responded" list (`backend/src/services/mrfApplicants.service.js:86-100`), with no actions;
  - the Search Candidate "Details completed in" filter (Today / 7 / 30, no JD);
  - the per-candidate bell (N44);
  - the U10 daily digest.
- **Change:** a "Form responses" page:
  - presets for 1 / 3 / 7 / 30 days plus a custom range, and a JD filter;
  - "quickest responders first";
  - Shortlist / Reject from the list (the existing endpoints);
  - **per-campaign counts: sent / responded / % responded** (from the 4.1 mailer's campaign log; a `batch_id` on `rpa_email_log` covers other bulk sends).
- **Overlap:** it covers most of P01's "Responders only" need; P01 is reduced in 4.5.

#### E03/E04 · Resume upload and edit from Search Candidate
**Medium · 9 h · Nov 3 #1, #3**
- **Today:** there is no staff route to attach a resume (`backend/src/routes/candidate.routes.js:87` takes no file). Edit already opens in place on Search (`frontend/src/pages/Candidates.jsx:246-313`), but email is read-only there.
- **Change:**
  - a staff "Upload / replace resume" action on each row. It reuses the upload logic of the public form (`backend/src/controllers/candidate.controller.js:553-608`), never replaces a resume with a spreadsheet (U01), and works for candidates who are not in any pipeline;
  - Edit gets the secondary contact fields from U05.

#### E05 · Recruiter notes with @mentions
**Medium · 14 h · Nov 3 #2, #7**
- **Today:** there is only `HRQuickcomments`, a single free-text field that is overwritten each time.
- **Change:**
  - a new `rpa_candidate_notes` table (cv_id, body, created_by, created_at, mentions[]);
  - a notes timeline in Edit and in the pipeline drawer;
  - `@name` notifies that colleague through the bell (`notify()`), with an optional email.
- Notes are staff-only and never appear in candidate-facing or vendor views.

#### E06 · Recording retention of 18 months or more
**Low · 2 h · Nov 3 #6**
- **Today:** recordings are deleted 12 months after the journey closes (`MS_RECORDING_RETAIN_MONTHS=12`, `backend/src/config/index.js:229`; `backend/src/jobs/interviewRecordings.js:506-547`). The candidate invite says "12 months" (`backend/src/services/interviewSchedule.service.js:680`).
- **Change:** set it to 18 (or 24) in the staging and production env files, and render the invite text from the config value.
- **Open decision** (Sanghamitra): 18 or 24 months, and whether the "12 months" already told to past candidates matters.

#### E07 · Recording-only sharing outside the ATS
**Low · 3 h · Nov 3 #9, #11**
- **Mostly delivered by L13:** "Copy link for outside the ATS" mints a 14-day no-login link to the recording only, with no dossier and no CTC.
- **This item:** check it on a real recording (the check from the L08–L16 handoff), demo it to Chhaya, and fix anything small.

#### E08 · Hold / closed mailers to pipeline candidates
**Medium · 16 h · Nov 3 #12**
- **Today:**
  - closing an MRF only rings the bell (`closeMrfIfFilled` / `closeMrfManually`, `backend/src/services/mrfClosure.service.js:133, :360`);
  - an approved MRF can't be put on hold; the `paused_*` columns exist but nothing writes them (S:227-230).
- **Change:**
  - a "Put on hold" action for approved MRFs (writes `paused_*`);
  - on hold or close, a preview → send of a template to every open journey **except** the documents stage and hired;
  - opt-out per send;
  - "position reopened" when a hold ends.
- **Open decision** (Chhaya): the wording, and whether the offer stage is also excluded.

#### P08 · Captcha on public MRF form; P09 · Zeko 90-day re-interview check
- As designed in the old plan (P08, P09).
- P09 matters more now: the migration will bring old candidates back into the pipeline.

---

## 7. Milestone 4.5 · Platform items (both)

Designs as in the [old plan](../Phase%203%20Enhancements%20or%20Feedback/PLAN-Phase4.md) §5, with these changes:

| ID | Task | h | Change from the old plan |
|---|---|---|---|
| P01 | Responded status & source marker | 16 (was 32) | The source marker comes from 4.1; response counting from E02. What remains is the stored response status and the late-responder ranking |
| P03 | Hiring-manager read-only role | 48 | Unchanged; after R02's weekly HM update has run |
| P04 | SMS / WhatsApp reminders | 24 | **Needs an official WhatsApp Business number and a provider.** A personal or forwarded number would break WhatsApp's terms and risks a ban. The Zeko expiry reminder (U08) is the first message to move here |
| P05 | Prompt configuration | 20 | Unchanged |
| P06 | Reminder settings in one place | 20 | Now also covers the U08 Zeko expiry, R09 feedback and 4.1 mailer reminders |
| P10 | Admin Config UI polish | 12 | Unchanged |
| P11 | Excel scores to round scorecards | 20 | Unchanged. Legacy scores from 4.1 stay on the candidate record (no journeys) |
| L05 | Drop-out rules (carried over) | 24 | As in PLAN-Phase3-in-Phase4 L05 |
| | Contingency (15%) | 26 | |
| | **Total** | **210** | |

**Merged elsewhere:** P02 → R02 (weekly HM update); P07 → R10; P12 → done as L11.

---

## 8. Cross-cutting tables

### DDL (expected; final names in each item's DDL file)

| Change | Item |
|---|---|
| Source marker and import log for historical data (exact shape after discovery) | 4.1 |
| Mail campaign, recipient and suppression tables | 4.1 mailer |
| `rpa_users.vendor_type`, `contact_number`, `vendor_skills`; `rpa_cv.candidate_type`, `c2c_vendor_id`, `already_in_main_pool`; `rpa_upload_jobs.vendor_type`; `rpa_mrf_vendor_shares` | C1 |
| `rpa_document_checklist_items.engagement_type` | C12 |
| `rpa_engaged_resources`; the monthly feedback form tables | R09 |
| `rpa_report_runs` | R00 |
| MRF priority and recruiter owner; journey actual joining / leaving date and reason | R01 |
| `rpa_candidate_notes` | E05 |
| JD file versions | E01 |
| Old-plan DDL for P01, P04, P05, P10, P11 | 4.5 |

### New cron jobs

| Job | Schedule (IST) | Item |
|---|---|---|
| Mailer campaign sender | every few minutes, throttled | 4.1 |
| Backup export | weekly Sunday 02:00 + the 1st | M2–M4 |
| C2C feedback form send + reminders | monthly + every 2 days ×2 | R09 |
| Position reports | daily 20:00, Monday 09:00, the 1st/16th 09:00, the 1st 09:00 | R02 |
| Monthly hiring / offer / open-to-close / vendor / intern | the 1st 09:00 | R03–R08 |
| Website report | daily 08:00 + the 1st | R10 |

### Emails

| Email | Item |
|---|---|
| "Please update your details" (phased campaign) | 4.1 |
| Vendor JD share; C2C vendor-only upload alert | C3, C4 |
| Monthly reporting-manager feedback form + 2 reminders | R09 |
| All reports, to the recruitment team | R00–R10 |
| Position on hold / closed / reopened, to pipeline candidates | E08 |
| @mention notification | E05 |

### Feature flags / settings
- Each report's flow key (recipients).
- Mailer throttle (per minute, per day) and pause.
- C2C feedback reminder interval and count.
- `MS_RECORDING_RETAIN_MONTHS`.
- Old-plan keys for P04 and P06.

## 9. Open decisions register

| # | Decision | Item | Owner | By | Recommended |
|---|---|---|---|---|---|
| 1 | Which option (or mix) for the migration | 4.1 | Harish / Pankaj | 27 Nov | Decided after discovery; lean: C or A for Access, B for Excel sources |
| 2 | Dedup key | 4.1 | Chhaya | 20 Nov | Email or phone, normalised |
| 3 | Legacy row matches a current candidate | 4.1 | Chhaya | 20 Nov | Fill blanks only |
| 4 | Name-only rows | 4.1 | Chhaya | 20 Nov | Not imported; listed |
| 5 | Mailer: mailbox, cap, order, reminder | 4.1 | Chhaya / Harish | 8 Jan | Dedicated mailbox; ~2,000/day; newest first; 1 reminder; opt-out |
| 6 | Legacy "Joined" / "Joined and left" values | 4.1 | Chhaya | 20 Nov | Listed in discovery; joined-and-left are mailed (decided 9 Nov) |
| 7 | C2C data model; contact details from the Zeko stage under NDA | C0, C11 | Sanghamitra | 11 Dec | `rpa_cv` + `candidate_type`; yes from Zeko |
| 8 | No-contact upload for placement vendors too | C10 | Chhaya | 11 Dec | Not in 4.2 |
| 9 | Document templates (Full-time / C2C / Intern) | C12 | Chhaya | 8 Jan | — |
| 10 | Priority scale, recruiter owner, meaning of "Selected" | R01, R07 | Chhaya | 22 Jan | Client's 1–3 scale; one owner per MRF; Selected = has an offer |
| 11 | Who enters manual costs | R06 | Chhaya | 22 Jan | Recruiter, monthly |
| 12 | Who may replace a JD | E01 | Chhaya | 12 Feb | HR Admin Recruiter and above |
| 13 | Recording retention, 18 or 24 months | E06 | Sanghamitra | 8 Jan | 18 months |
| 14 | Hold / closed mailer wording; exclude the offer stage | E08 | Chhaya | 12 Feb | Exclude documents, offer and hired |
| 15 | WhatsApp official number and provider | P04 | Harish + RT | 12 Mar | Shortlist MSG91 / Gupshup / Twilio |
| 16 | What is left of L03 | — | Harish | 27 Nov | Confirm against the UAT pass |

## 10. Coverage: every source ask → item

| Source | Ask | Item |
|---|---|---|
| 6 Nov §1 | MS Access data into the ATS, "Access data" tag, keep first, phased mailers excluding Joined | 4.1 |
| 6 Nov §2 | Bulk resume folder, Naukri 2023–25 + RESDEX, Rakhi's list, pre-ATS career forms | 4.1 |
| 6 Nov §3 | Keep the first submitted record | 4.1 §3.2 |
| 6 Nov §4 | Deadline 16–20 Feb | 4.1 §3.4 |
| 6 Nov §5 | C2C without contact details; auto-pick the vendor email; contacts at Zeko Functional | C0–C12 |
| 6 Nov §5 | Documentation templates for Full-time, C2C, Intern | C12 |
| 6 Nov §5 | Reports module per type | 4.3 (R00–R10), R09 |
| 6 Nov §5 | Integrations (WhatsApp, sales) | P04 (WhatsApp); sales integration not planned yet |
| 6 Nov §5 | Phase 4 split into milestones | §2 |
| 6 Nov §6 | Reports to the recruitment team first | R00 recipients |
| 6 Nov §7 | Dossier / email format for CHRO-CEO and interviewers | U03 |
| 6 Nov §7 | Approval option not visible | U06 |
| 6 Nov §7 | Question text update | U09 |
| 6 Nov §7 | JD attachment at every stage | U02 |
| 6 Nov §7 | JD editing by admin / recruiter | E01 |
| 6 Nov §7 | Secondary email / phone search | U05 |
| 6 Nov §7 | JD tagging on large data | 4.1 checks after the load |
| 6 Nov §7 | Resume attachment: none when no resume | U01 |
| 6 Nov §7 | Zeko phone must not block; WhatsApp reminders | U08, P04 |
| 6 Nov §7 | Form-responses module | E02 (+ U10) |
| 6 Nov §B | Power Automate reports resumed via the ATS | R02, R03, R10 |
| Process Phases | JD attachment (Fail) | U02 |
| Process Phases | Keyword contact details (Partially) | U05 |
| Process Phases | Keyword criteria match: commas (Fail) | U04 |
| Process Phases | Tagging in JD (Due) | 4.1 checks after the load |
| Process Phases | Move to JD: attach JD, earlier dossier to the interviewer | U07 |
| Process Phases | Zeko contact number & reminder (Fail) | U08 |
| Process Phases | Resume & dossier attachment in scheduling (Partially) | U01, U03 |
| Process Phases | Filled form responses (Partially): daily notification | U10, E02 |
| Process Phases | Processing time (Due) | 4.1 checks after the load |
| Process Phases | Approve option (Due) | U06 |
| Process Phases | Laptop question | U09 |
| Process Phases 1&2 | Vendor resumes without email / phone | C10 |
| Nov 3 #1 | Upload / update resume from Search | E03/E04 |
| Nov 3 #2 | Recruiter notes | E05 |
| Nov 3 #3 | Edit without leaving Search | E03/E04 |
| Nov 3 #4 | Notifications for recent form responses | U10, E02 |
| Nov 3 #5 | Prioritise quick responders | E02, P01 |
| Nov 3 #6 | Keep recordings 1.5 years | E06 |
| Nov 3 #7 | Tag colleagues in notes | E05 |
| Nov 3 #8 | Response counts for campaigns | E02 (with the 4.1 mailer) |
| Nov 3 #9 | Share the recording without sensitive details | E07 |
| Nov 3 #10 | Response history with 1 / 3 / 7 / 30-day filters | E02 |
| Nov 3 #11 | Share a recording with people outside the ATS | E07 |
| Nov 3 #12 | Hold / closed mailers to pipeline candidates | E08 |
| Reports docx | Monthly hiring; recruiter-wise joining | R03 |
| Reports docx | Offer report | R04 |
| Reports docx | Cost to hire | R06 |
| Reports docx | Position open-to-close days | R05 |
| Reports docx | Internship report | R08 |
| Reports docx | Daily report (8 pm), HM update (Monday), 15-day MRF, monthly | R02 |
| Reports docx | Placement vendor tracker + scorecard | R07 |
| Reports docx | C2C vendor tracker; C2C resource-wise; monthly manager feedback | R09 |
| Email table docx | Candidate table in the interview email body | U03 |
| Old plan | C2C C1–C9; MS Access M1–M4; P01–P11 | 4.2; 4.1; 4.4–4.5 |

## 11. ID index

| ID | Task |
|---|---|
| M1′ | Migration discovery and approach |
| M2–M4 | Scheduled backup export |
| C0 | C2C data-model decision |
| C1–C9 | C2C schema, registration, Share JD, upload, review, screening, portal, verification, docs |
| C10 | C2C upload with no candidate email or phone |
| C11 | Contact details at the Zeko Functional stage |
| C12 | Document templates by engagement type |
| R00 | Report foundation |
| R01 | Data capture for reports |
| R02 | Position reports (daily, weekly HM update, 15-day, monthly) |
| R03 | Monthly hiring and recruiter/vendor-wise joining |
| R04 | Monthly offer report |
| R05 | Position open-to-close days |
| R06 | Cost to hire |
| R07 | Placement vendor tracker and scorecard |
| R08 | Internship report |
| R09 | C2C reports and monthly reporting-manager feedback form |
| R10 | Website candidates report (was P07) |
| E01 | Replace the JD file after approval |
| E02 | Form-responses module |
| E03/E04 | Resume upload and edit from Search Candidate |
| E05 | Recruiter notes with @mentions |
| E06 | Recording retention of 18 months or more |
| E07 | Recording-only sharing outside the ATS |
| E08 | Hold / closed mailers to pipeline candidates |
| P01, P03–P06, P08–P11 | As in the old plan (P02 → R02, P07 → R10, P12 → L11) |
| L05 | Drop-out rules (carried over) |
