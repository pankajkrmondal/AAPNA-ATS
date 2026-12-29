# MS Access & Vendors – Understanding Session 1

**Date:** 6 Nov 2026 · **Duration:** ~61 min
**Attendees:** Chhaya Verma, Harish Mopuri, Sweta Ganguly (joined later)

> Source: auto-generated meeting transcript. Items marked ⚠ were garbled or unclear in the transcript and need confirming.

---

## A. Points Shared by Chhaya

### 1. MS Access Data (High Priority)
- ~4.82 GB Access data compiled into a single file **"All Data"**, split into multiple sheets/tables (single master sheet was too large).
- Each record has a unique ID (acts as serial number). Headers match the Excel/ATS format shared earlier with Saurabh: date, name, heat ⚠, notice period, HR team, HR quick connect, phone, email.
- 4 additional fields: **Role, Key Skills, Current Company, Gender**.
  - Gender and Current Company are optional. All other fields are mandatory.
  - Role: derive from sheet/table name (e.g., Accounts table → Accounts role). Open to any approach, e.g., tagging profiles against a JD/position.
  - Key Skills: populate where possible (e.g., Accounts, Finance) so the database is searchable.
- "Managerial score" column = Tag 2 / Tag 3 round scores.
- Purpose: searchable central database + mass mailing to bring old candidates back into the pipeline.
- Upload in **phases, one sheet/table at a time** (~253 columns). Start with the smallest sheet: Build & Release (~15–16 records ⚠).
- Data can be exported to Excel and uploaded, instead of uploading directly from Access.
- Tag the uploaded records as **"Access data"** so management can filter and verify the full import.
- Missing-details mailers:
  - Do not bombard candidates.
  - **Exclude candidates with "Joined" status.**
  - Send in phases.

### 2. Other Data Sources to Consolidate
- **Bulk resume folder:** good profiles shortlisted over the years from personal laptops. May or may not exist in Access rows.
- **Naukri year-end exports (2023, 2024, 2025):** Naukri Excels + RESDEX resumes. Naukri Excel format differs from ATS. Map only matching ATS fields (name, title, contact, email, salary). No new fields. Unmapped items (e.g., designation) can go into Key Skills.
- **Rakhi ma'am's shared profiles Excel:** name only. Further details via mailer.
- **Last year's Naveen/Chhaya records:** maintained in make.com, evaluation forms in separate sheets. Different format, to be reviewed later.
- **Pre-ATS career form data (before Feb/Mar 2026):** available in OneDrive Excels. Include in this upload.
- Some folders are out of scope (e.g., "Mera Monitor", Chhaya's old sales data). **Chhaya to confirm the final folder list.**

### 3. Duplicate Handling Rule
- **Keep the first submitted record**, not the latest. The action-required mailer will refresh old data for 2026–27.

### 4. Deadline
- **All Access/historical data must be in the ATS by 16–20 Feb 2027 (max)** ⚠ (both dates mentioned).
- Reason: Naukri renewal in Feb/Mar can be delayed by approvals/negotiation. ATS must work as the internal search database during that gap.

### 5. Vendor Scope (Approved by Sanghamitra ma'am)
- Old links discontinued. **Everything now runs through the ATS** (scorecards, etc.).
- Three vendor types:

| Vendor Type | Status |
|---|---|
| Placement vendors (Urmi, Works Consulting) | Covered in Phase 3 |
| Direct freelancers | Same as full-time process. Work order instead of appointment letter. Some rounds skipped. Covered in Phase 3 |
| C2C vendors without candidate contact details | **New build required.** E.g., auto-pick vendor email ID. Personal IDs usually received at Zeco functional stage |

- **Internship:** covered via skip-candidate option + MRF. Only needs a different documentation template.
- **Documentation templates** required for: Full-time, C2C, Intern.
- **Reports module:** separate per type. **Chhaya to share report formats by Tuesday** (on leave Monday).
- Integrations (WhatsApp, sales team, etc.): good-to-have, later stage. Not yet researched by Chhaya.
- Requested Phase 4 split into milestones (e.g., 4.1 = MS Access done, then C2C).

### 6. Reports & Recipients
- **Do not send reports directly to Sanghamitra ma'am or Abhijit Sir initially.**
- Route to the recruitment team first for validation and cleanup before forwarding. Management expects error-free data.

### 7. Testing Feedback

| Area | Chhaya's Point |
|---|---|
| Dossier – CHRO/CEO | Too verbose (move history, activity logs, "what's in this pack"). Abhijit Sir and Rakhi ma'am want only key tracker fields. |
| Dossier – Tech 1/2 Interviewer | Show prior stages only: Zeco HR (optional), Zeco functional, Evalground score, Tech 1 scorecard (for Tech 2/3), recording. Plus date, name, notice period, qualification, email, experience. **Exclude CTC/ECTC for interviewers.** |
| Dossier format | **Table in email body** preferred (higher visibility). Attachment acceptable for now. Chhaya to share interviewer format, labelled "Interviewer" vs "CHRO/CEO". |
| Green rows in tracker | Completed. Notes on them are enhancements only. |
| Approval option | Not visible to Chhaya in staging. Harish to check or demo in production. |
| Question update | Only question text needs updating. |
| JD attachment | Must go in **every stage** (JD filtering, keyword filtering, Zeco, Evalground, Tech 1/2/3). Currently not received. |
| JD editing | **New requirement:** admin/recruiter needs hiring-manager rights to replace the JD file post-approval. HMs often upload vague or old JDs; candidates may claim a skill "wasn't in the JD". |
| Secondary email/phone search | Optional. Search by secondary contact did not find candidates during testing. |
| JD tagging | Broadly working. Naveen earlier raised a name/tag mismatch. Needs detailed check on large data. |
| Resume attachment | Must go in every stage. **If no resume exists, send no attachment** (currently sends a junk Excel-like file). |
| Zeco phone reminder | Phone capture must **not block** the test. Wants 1–2 WhatsApp reminders ("test expiring soon") via Sweta's official number or Naveen's forwarded number. Optional. |
| Form responses module | New in-ATS sub-module (not email): filter by date range and JD, select/reject candidates from there. |

---

## B. Discussion Points / Harish's Responses

- MS Access set as **high priority**. C2C and other items in parallel based on bandwidth.
- Detailed migration plan with dates to follow after the understanding phase.
- C2C module requires fresh development since current dedup/matching relies on email and phone.
- ATS holds website data from ~Feb/Mar 2026. Older data in OneDrive Excels to be merged into the MS Access upload.
- Power Automate daily/monthly reports stopped. To be resumed via ATS.
- Report recipients: **Staging → Harish's team. Production → Chhaya + Sweta for 1–2 months**, then switch to management.
- JD changes: link or MRF can be updated, but replacing the PDF file itself is not supported today. To explore.
- AI JD summary is generated once at JD upload.
- Zeco link cannot be integrated. Missing contact details currently requested via separate email. Option discussed: pop-up before Zeco link.
- WhatsApp/SMS requires an official number + licences. Moved to Phase 4 integration.
- Form-response view is ~80% available in Analytics → position detail. Needs refinement.
- **Sweta's query on tagging:** duplicate uploads against a second JD are rejected at HR manual upload, so the tag stays on the first JD. Tags apply only when the recruiter uploads against a JD. Not linked to the candidate-filled "position applied" field.

---

## C. Action Items

| Owner | Action |
|---|---|
| Chhaya | Confirm folders/files to migrate. Share Access, Naukri, and resume data |
| Chhaya | Share report formats (Tuesday) |
| Chhaya | Share interviewer dossier/email format (labelled) |
| Chhaya | Share documentation templates (Full-time, C2C, Intern) |
| Harish | Phase 4 plan with milestones and dates. MS Access first, complete before 16–20 Feb |
| Harish | Check approval visibility for Chhaya in staging |
| Harish | Fix JD attachment across all stages. Add JD-replace rights for admin/HM |
| Harish | Skip resume attachment when no resume exists |
| Harish | Trim dossier: CHRO/CEO view, interviewer view without CTC, table in email body |
| Harish | Refine form-responses view (date range + JD filter + select/reject) |
| Harish | Verify secondary email/phone search and JD tag accuracy on large data |

---

## D. Open Risks / Gaps to Close Before Planning

1. **Dedup key not defined.** "Keep first record" is meaningless without an agreed match key (email / phone / name+phone). Old Naukri data will have changed contacts.
2. **"First record" vs data quality.** A sparse 2023 Access row would override a richer 2025 Naukri row. Confirm whether blank fields should be backfilled from later duplicates.
3. **Mass mailer risk.** High-volume "update your details" mails risk domain spam flagging. Needs batching, throttling, and opt-out. Bulk-mailing old candidates may raise consent questions under India's DPDP Act (to be validated, not legal advice).
4. **Deadline is tight.** ~14 weeks (including December holidays) for 4.82 GB Access + 3 years of Naukri + resume parsing + dedup, alongside C2C, reports, and testing fixes. Folder list needed this week.
5. **JD-editing request is scope creep** presented as testing feedback. Log as a Phase 4 change request.
6. **WhatsApp via personal/forwarded numbers** violates WhatsApp Business terms and risks a number ban. Requires the official WhatsApp Business API.
