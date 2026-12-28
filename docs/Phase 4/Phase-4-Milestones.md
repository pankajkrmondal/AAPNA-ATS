# ATS Phase 4: milestones and dates

**For:** Chhaya Verma, Sanghamitra Roy (copy: Sweta Ganguly) · **From:** Harish Mopuri · **Date:** 9 November 2026

## In short
- **All historical data (MS Access, Naukri, resumes, old career forms) will be in the ATS by Friday 12 February 2027.** That is ahead of the 16–20 February deadline.
- **The issues you found in testing are fixed in two releases:** live on **27 November** and **11 December**.
- **After that:**
  - **C2C vendors** go live on **19 February**;
  - **Reports** start on **19 February** (daily) and **1 March** (first monthly report);
  - **your 3 November requests** arrive between **22 January** and **19 March**.
- **Phase 4 is complete by 23 April 2027.**
- Two developers work in parallel. **Pankaj** works on the historical data. **Harish** works on the testing fixes, then C2C, then reports.

## Milestones

| # | Milestone | What you get | Ready to test | Live |
|---|---|---|---|---|
| Fix 1 | Testing fixes, part 1 | Resume attachment fixed; JD attached at every stage; comma filters; search by second email/phone; Approve option; laptop question | 20 Nov | **27 Nov** |
| Fix 2 | Testing fixes, part 2 | Candidate table in the interview email; moved candidates; Zeko phone and reminder; daily list of completed forms | 4 Dec | **11 Dec** |
| 4.1 | Historical data | Access, Naukri 2023–25, resume folder and old career forms in the ATS, searchable and marked by source; phased "update your details" mailers | rehearsal 22 Jan | **12 Feb** |
| 4.4a | Quick requests | Resume upload and edit from Search; notes with @mentions; longer recording storage; recording-only sharing; captcha on the MRF form; Zeko 90-day check | 15 Jan | **22 Jan** |
| 4.2 | C2C vendors | C2C vendor registration, JD sharing, uploads without candidate contacts, C2C portal and reports, document templates for Full-time / C2C / Intern | 1–10 Feb | **19 Feb** |
| 4.3 | Reports, wave 1 | Daily 8 pm position report, Monday HM update, 15-day MRF report | 12 Feb | **19 Feb** |
| 4.3 | Reports, wave 2 | Monthly hiring, offer and open-to-close reports (first run 1 March) | 22 Feb | **26 Feb** |
| 4.3 | Reports, wave 3 | Cost to hire, placement vendor tracker and scorecard, internship report, website candidates report | 12 Mar | **19 Mar** |
| 4.4b | Remaining requests | Form-responses screen with response counts; replace a JD after approval; hold / closed position mailers | 12 Mar | **19 Mar** |
| 4.5 | Platform items | Hiring-manager view, WhatsApp/SMS reminders (needs the official number), reminder settings in one place, prompt settings, drop-out rules, other items | 9 Apr | **23 Apr** |

"Ready to test" means available on staging for your team to check. "Live" means in production.

---

## The testing fixes (Phase 3)

**Live 27 November:**
- **Resume attachment.** A candidate who came from an Excel upload no longer gets the whole spreadsheet attached as their "resume". If there is no resume, nothing is attached. The fix also stops other candidates' details from reaching an interviewer.
- **JD at every stage.** The JD goes with every email that moves a candidate forward: JD and keyword shortlist, Zeko, Evalground, and Tech 1/2/3.
- **Commas in skills and location.** Several skills or locations can be typed, separated by commas; "Delhi" also finds "New Delhi". The screen shows exactly which terms it searched for.
- **Second email or phone.** A candidate can be found by any of their emails or numbers, typed in any format.
- **Approve option.** We'll check your role on staging and walk you through approving and deciding on someone's behalf.
- **Laptop question.** The form will read: "Do you have a personal laptop (with 8 GB RAM) that you can use for the initial few days?"

**Live 11 December:**
- **Candidate table in the interview email.** Your table (date applied, name, role, source, notice, qualification, email, experience, Zeko, Evalground, CTCs, Tech 1 and Tech 2 feedback and recordings) appears in the body of every interview invite, filled with the rounds done so far. The downloadable dossier stays as it is.
- **Moved candidates.** The new JD goes to the candidate by default, and the next interviewer also sees the scores and recordings from the earlier role.
- **Zeko.** A phone number can be added in the Zeko step, but it never blocks the test. The candidate gets 1–2 "your test expires soon" emails before the deadline. WhatsApp comes later, in 4.5.
- **Completed forms.** Each morning, the recruitment mailbox gets the list of candidates who completed their details the day before, grouped by JD.

---

## 4.1 Historical data (Pankaj)

**The steps:**
1. **Understand the data (until 27 November).** Together we look at the folders, the smallest table (Build & Release), one large table, the row counts and the status values. Then we choose how to load it.
2. **Three possible ways, chosen once we have seen the data:**
   - **A.** Export each Access table to Excel/CSV, and load it with a one-off import that maps the columns.
   - **B.** Teach the normal HR upload screen to read clean Excel columns quickly, so your team can upload sheet by sheet. This also helps with future bulk uploads.
   - **C.** Read the Access file directly, table by table, with no manual exports. This needs the original Access file(s).
   - The likely answer is a mix: **C or A** for the big Access tables, and **B** for the Naukri, career-form and other Excel files.
3. **A full trial on staging by 22 January.** Your team checks the counts and spot-checks records, using the "Access data" filter.
4. **Production loads from 27 January to 5 February,** one source at a time, smallest first, with a full backup before each load.
5. **Done by 12 February.** The first "please update your details" mailer goes out around 10 February, after you approve it. Later batches follow weekly into March.

**The rules we follow (as agreed on 6 November):**
- **Marked by source.** Every imported record is marked "Access data" (or "Naukri 2024", and so on), so management can filter it and check the whole import.
- **Duplicates.** When the same person appears more than once, the first record is kept. Later copies only fill in empty fields. Current ATS candidates are never overwritten.
- **No emails go to anyone during the import.** The original dates are kept, so old records don't show up as "new this month".
- **Mailers go out in batches, with a daily limit and an unsubscribe link.**
  - Candidates who are currently **Joined** are left out.
  - Candidates who **joined and later left** are included.
  - C2C candidates are never mailed.

---

## 4.2 C2C vendors (Harish)

- **Vendors and JDs:** C2C vendors are registered with their type, contact number and skills. Recruiters share a JD with chosen vendors, with rate and duration.
- **Uploads:** C2C vendors upload candidates with no candidate email or phone. Until the candidate's own details arrive, the vendor's email is used for everything.
- **Zeko Functional:** at this stage, the recruiter adds the candidate's contact details, and from then on emails go to the candidate.
- **The main pool is kept separate.** C2C candidates don't appear in normal searches, mailers or dashboards unless chosen. A C2C candidate who is already in the main pool is flagged, never merged.
- **Templates:** document templates for **Full-time, C2C and Intern**.
- **C2C reports:**
  - the vendor tracker;
  - the resource-wise monthly report;
  - a **monthly feedback form** sent to the reporting manager, with two reminders two days apart.

---

## 4.3 Reports (Harish)

- **Who receives them:** reports go to **Chhaya and Sweta** for the first 1–2 months. After that, they go to the management list you choose. On staging, they go only to Harish's team.
- **Formats:** each report arrives by email with a table in the body and an Excel file attached. It can also be downloaded any time from a new "Reports" page.
- **From 19 February:** the daily 8 pm position report. The same report goes out every Monday as the HM update, every 15 days as the MRF report, and monthly.
- **From 1 March:** the monthly hiring report (with recruiter- and vendor-wise joining), the offer report, and position open-to-close days.
- **From 19 March:** cost to hire, the placement vendor tracker and scorecard, the internship report, and the website candidates report.

**New fields for these reports:**
- **On the MRF:** priority (your 1 / 1.2 / 1.5 / 2 / 2.5 / 3 scale) and the owning recruiter.
- **For joined candidates:** the actual joining date, and the leaving date and reason when someone leaves.
- **For cost to hire:** the rates.

---

## 4.4 Your 3 November requests

| Request | When |
|---|---|
| Upload or replace a resume, and edit, without leaving Search | 22 Jan |
| Recruiter notes, with @mentions to tag a colleague | 22 Jan |
| Keep interview recordings for 18 months or more | 22 Jan |
| Share only the recording with someone outside the ATS (mostly already there; we'll demo it) | 22 Jan |
| See who responded to a form, by 1 / 3 / 7 / 30 days and by JD, quickest first, with shortlist / reject; response count after a mass mail | 19 Mar |
| Replace a JD file after approval | 19 Mar |
| Emails to pipeline candidates when a position is put on hold or closed | 19 Mar |

**If one of these is needed sooner,** we can swap it with a C2C or report item of the same size. Just tell us which one.

---

## What we need from you

| What | From | By |
|---|---|---|
| Final list of folders and files to migrate | Chhaya | **Fri 13 Nov** |
| Build & Release table and one large Access table (or the Access file itself) | Chhaya | **Fri 13 Nov** |
| Answers to the decisions marked "20 Nov" below | Chhaya | **Fri 20 Nov** |
| All migration files: Access, Naukri 2023–25 + RESDEX, resume folder, career-form Excels | Chhaya | **Fri 4 Dec** |
| UAT of fix release 1 on staging | Chhaya | 23–25 Nov |
| UAT of fix release 2 on staging | Chhaya | 7–9 Dec |
| C2C decisions (see below) | Sanghamitra | **Fri 11 Dec** |
| Document templates: Full-time, C2C, Intern | Chhaya | **Fri 8 Jan** |
| Mailer details: sending mailbox, daily limit, batch order | Chhaya | **Fri 8 Jan** |
| Report details: priority scale, owning recruiter, cost rates, who enters manual costs | Chhaya | **Fri 22 Jan** |
| Check the staging trial of the historical data | Chhaya + team | 18–22 Jan |
| UAT of C2C on staging | Chhaya | 1–10 Feb |
| Official WhatsApp Business number and provider (for 4.5) | Sweta / Harish | **Fri 12 Mar** |

## Decisions we need

| Decision | Owner | By | Our suggestion |
|---|---|---|---|
| How duplicates are matched | Chhaya | 20 Nov | By email or phone number; never by name alone |
| A historical record matches a current ATS candidate | Chhaya | 20 Nov | Keep the current record; only fill empty fields |
| Records with only a name (no email or phone) | Chhaya | 20 Nov | Don't import; list them for the team to complete, since they can't be mailed |
| Which old status values mean "Joined" and "Joined and left" | Chhaya | 20 Nov | You list them; joined-and-left are mailed |
| CTC in the interview email table | Chhaya / Sanghamitra | 20 Nov | Show CTC for HR / CHRO / CEO rounds only, not for technical interviewers |
| Send the new JD to a moved candidate by default | Chhaya | 27 Nov | Yes |
| "Decide on behalf" for MRF approvals in production | Sanghamitra | 27 Nov | Yes, for HR Admin Recruiter and above |
| C2C: store the candidate's contact details from the Zeko stage | Sanghamitra | 11 Dec | Yes, from Zeko Functional onward |
| C2C: allow placement vendors to upload without candidate contacts too | Chhaya | 11 Dec | Not now; review after a month of C2C |
| Recording storage: 18 or 24 months | Sanghamitra | 8 Jan | 18 months |
| Mailer: sending mailbox, daily limit, batch order, one reminder | Chhaya | 8 Jan | A separate mailbox if possible; about 2,000 a day; newest data first; one reminder after 7 days |
| Priority scale, owning recruiter, meaning of "Selected" | Chhaya | 22 Jan | Your 1–3 scale; one owner per MRF; "Selected" = has an offer |
| Who may replace a JD after approval | Chhaya | 12 Feb | HR Admin Recruiter and above |
| Hold / closed mailers: wording; skip the offer stage | Chhaya | 12 Feb | Skip candidates at documents, offer and joined |

## How we keep the dates
- **No production releases from 27 January to 5 February,** except urgent fixes, while the historical data loads.
- **If the historical-data trial runs late,** Harish joins Pankaj on it. C2C and reports then move back by the same amount, and we'll tell you the new dates straight away.
- **The dates depend on the inputs above arriving on time.** If an input is late, the item that needs it moves by the same amount.
