import prisma from '../config/database.js';
import { rangeForResponse } from '../utils/analyticsRange.js';
import { fmtDateTimeIst } from '../utils/dateFormat.js';
import { zekoCandidateLink } from '../utils/zekoLinkModel.js';
import logger from '../config/logger.js';
import config from '../config/index.js';
import redis from '../config/redis.js';
import { generateEmbedding, saveCandidateVector, rerankCandidates } from './vectorStore.service.js';
import { clearScreeningRoleCache } from './candidateSync.service.js';
import { compileTemplate, sendGraphEmail, sendGraphReply, describeEmailError, logFailedEmail, injectTrackingPixel } from './emailNotification.service.js';
import { wrapBrandedEmail } from './emailLayout.service.js';
import { v4 as uuidv4 } from 'uuid';
import { resolveRecipients, nonProdSafeCandidateEmail } from '../config/emailRecipients.js';
import { STAGE_KEYS, ZEKO_ROUND_STAGES, normalizeZekoRoundStage, isMrfClosed, LEGACY_MRF_CLOSED_STATUS, SHORTLIST_STATUSES } from '../config/pipelineStages.js';
import AppError, { AIModelError } from '../utils/AppError.js';
import { generateContentWithFallback } from '../utils/geminiHelper.js';
import { createPipelineJourney, findRecentRejection } from './pipeline.service.js';
import { fmtIstDate } from '../utils/missingDetails.js';
import { getCooldownCutoff, REAPPLICATION_COOLING_OFF_MONTHS } from '../utils/rejectionCooldown.js';
import { Prisma } from '@prisma/client';
import { emailMatchesSql } from '../utils/emailMatch.js';
import { matchesQualification, getCandidateEducationCategories } from '../utils/educationCategories.js';
// Shared with screeningV2.service.js (Phase 3 N01); identical to the local copy it replaced.
import { splitSkillPhrases, parseScreeningFilters } from '../utils/screeningFilters.js';
import { roleCacheKey, isCacheableRecency } from '../utils/screeningCacheKeys.js';
import { activityForSearch } from './candidateActivitySettings.service.js';
import { stageVisitStart } from './stageState.service.js';
import {
  parseActiveFirst, compareActivity, compareResponseSpeed, countActivity, activitySummaryText,
} from '../utils/candidateActivity.js';
import { firstValidPhone, toIndianE164, maskPhone } from '../utils/phone.js';
import {
  jdLinkHtml, phoneConfirmHtml, insertAfterIntro, INTRO_SLOT_ATTR, placeJdLink, hasJdLinkSlot,
} from '../utils/candidateEmailBlocks.js';
import {
  getMrfJdAttachment, getMrfJdCandidateLink, jdForCandidateEmail, jdWantedForTemplate, NO_JD_FOR_EMAIL,
} from './jdAttachment.service.js';
import { tagCandidatesSafe, tagsForMrf } from './candidateTag.service.js';
import { tagSourceForShortlist, mrfCandidateBlock, MRF_OPEN_SELECT } from '../utils/candidateTag.js';
import { tracedFetch } from '../utils/externalCall.js';
import { withZekoToken, resolveZekoClientId } from './zeko.service.js';

/**
 * GET /api/screening/roles
 *
 * Every approved MRF, one entry per requisition (N19). This used to be
 * DISTINCT ON (position_hiring_for), which collapsed four ".NET Developer"
 * MRFs into the newest one, so recruiters could not pick the older ones at all.
 * Each entry now carries its reference and date, and `isLatest` marks the
 * newest open MRF for each role name.
 *
 * Open MRFs come first, grouped by role name, newest first within a name.
 * With `includeClosed` (N20) the filled / closed ones follow, most recently
 * closed first, flagged `closed` with when and why — JD screening can then
 * still find a role such as QA Automation after its MRF closed.
 *
 * @param {{ includeClosed?: boolean }} [opts]
 * @returns {Promise<Array<{ id: number, ref: string, role: string, number_of_positions: number,
 *   created_at: Date, isLatest: boolean, closed: boolean, closed_at: Date|null, closure_reason: string|null }>>}
 */
export async function getApprovedRoles({ includeClosed = false } = {}) {
  const mrfList = await prisma.$queryRawUnsafe(
    `SELECT id,
        position_hiring_for AS role,
        number_of_positions,
        created_at,
        filled_at,
        closed_at,
        closure_reason,
        approval_status
    FROM rpa_mrf
    WHERE (
            approval_status = 'approved'
         OR (approval_status = 'completed' AND approved_by_abhijit IN ('approved', 'true'))
            -- Pre-migration rows closed by the old lossy path (isMrfFilled):
            -- only ever listed as closed, never as open.
         OR ($1::boolean AND approval_status = $2)
          )
      -- Filled requisitions leave JD filtering. This used to happen implicitly
      -- because closure overwrote approval_status to 'closed'; that was lossy
      -- (see mrfClosure.service.js) so fill state now lives in its own column
      -- and has to be filtered explicitly.
      -- The approval test above MUST stay parenthesised: AND binds tighter than
      -- OR, so without the brackets plain 'approved' rows would skip this check.
      -- …and manually closed ones too (Q34, 2026-08-26). A requisition the
      -- business cancelled — budget pulled, role withdrawn, hired externally —
      -- had no representation at all before closed_at existed, so it sat in
      -- this dropdown forever. THIS is the line that takes it out; the partial
      -- index idx_rpa_mrf_open was widened to match both predicates.
      -- includeClosed (N20) lifts both, on request only.
      AND ($1::boolean OR (filled_at IS NULL AND closed_at IS NULL))
    ORDER BY position_hiring_for, created_at DESC, id DESC;`,
    includeClosed,
    LEGACY_MRF_CLOSED_STATUS,
  );

  const rows = mrfList.map((mrf) => {
    const closed = isMrfClosed(mrf);
    return {
      id: Number(mrf.id),
      ref: `MRF-${Number(mrf.id)}`,
      role: mrf.role,
      number_of_positions: Number(mrf.number_of_positions || 0),
      created_at: mrf.created_at,
      isLatest: false,
      closed,
      closed_at: closed ? (mrf.closed_at || mrf.filled_at || null) : null,
      closure_reason: closed ? (mrf.closure_reason || null) : null,
    };
  });

  // Rows arrive grouped by name, newest first: the first OPEN row of each name
  // is the latest. Role names are free text, so compare them loosely.
  const seen = new Set();
  for (const r of rows) {
    const name = String(r.role || '').trim().toLowerCase();
    if (!r.closed && !seen.has(name)) {
      r.isLatest = true;
      seen.add(name);
    }
  }

  const open = rows.filter((r) => !r.closed);
  const closedRows = rows
    .filter((r) => r.closed)
    .sort((a, b) => new Date(b.closed_at || 0) - new Date(a.closed_at || 0));
  return [...open, ...closedRows];
}

/**
 * The public missing-details form (candidate-facing) lists each role NAME
 * once — no MRF references or dates — and submits the role text (N19).
 * @returns {Promise<Array<{ id: number, role: string, number_of_positions: number, created_at: Date }>>}
 */
export async function getPublicRoleNames() {
  const roles = await getApprovedRoles();
  return roles
    .filter((r) => r.isLatest)
    .map(({ id, role, number_of_positions, created_at }) => ({ id, role, number_of_positions, created_at }));
}

/**
 * Helper: Parse Education Percentages
 */
export function parseEduScores(c) {
  const result = {};
  if (c.a10th != null && c.a10th !== 'null' && String(c.a10th).trim() !== '') {
    result['10th'] = parseFloat(String(c.a10th).replace('%', '').trim());
  }
  if (c.a12th != null && c.a12th !== 'null' && String(c.a12th).trim() !== '') {
    result['12th'] = parseFloat(String(c.a12th).replace('%', '').trim());
  }
  if (c.graduation != null && c.graduation !== 'null' && String(c.graduation).trim() !== '') {
    result['graduation'] = parseFloat(String(c.graduation).replace('%', '').trim());
  }
  if (c.postGraduation != null && c.postGraduation !== 'null' && String(c.postGraduation).trim() !== '') {
    result['postgraduation'] = parseFloat(String(c.postGraduation).replace('%', '').trim());
  }
  return result;
}

/**
 * Helper: Parse Max Tenure in Years
 */
export function parseMaxTenureYears(employmentHistory) {
  try {
    const data = typeof employmentHistory === 'string' ? JSON.parse(employmentHistory) : employmentHistory;
    const companies = data?.companies;
    if (!Array.isArray(companies) || companies.length === 0) return 0;

    let maxYears = 0;
    for (const job of companies) {
      let tenureYears = 0;
      const yw = parseFloat(job.YearsWorked);
      if (!isNaN(yw) && yw > 0) {
        tenureYears = yw;
      } else {
        if (!job.StartDate) continue;
        const start = new Date(job.StartDate);
        const endRaw = job.EndDate;
        const end = !endRaw || String(endRaw).toLowerCase() === 'present' ? new Date() : new Date(endRaw);
        if (isNaN(start.getTime()) || isNaN(end.getTime())) continue;
        const months = (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth());
        if (months <= 0) continue;
        tenureYears = months / 12;
      }
      if (tenureYears > maxYears) maxYears = tenureYears;
    }
    return maxYears;
  } catch {
    return 0;
  }
}


/**
 * 8-Parameter Scoring Logic
 */
function scoreTotalExperience(candidateExp, roleTotalYears) {
  if (roleTotalYears > 0 && candidateExp > roleTotalYears) return 0;
  const diff = candidateExp - roleTotalYears;
  if (diff === 0) return 10;
  if (diff <= 2) return 8;
  if (diff <= 4) return 6;
  if (diff <= 6) return 4;
  return 2;
}

function scoreRelevantExperience(candidateTotalExp, roleRelevantYears) {
  if (roleRelevantYears > 0 && candidateTotalExp < roleRelevantYears) return 0;
  const expGap = candidateTotalExp - roleRelevantYears;
  if (expGap === 0) return 10;
  if (expGap <= 1) return 8;
  if (expGap <= 2) return 6;
  if (expGap <= 3) return 4;
  return 2;
}

export function scoreJobStability(maxTenureYears, totalExpYears) {
  if (maxTenureYears === 0) return 4;
  const goodThreshold = Math.max(totalExpYears - 2, 0);
  if (goodThreshold === 0) return 4;
  if (maxTenureYears >= goodThreshold) return 10;
  if (maxTenureYears >= goodThreshold * 0.6) return 8;
  if (maxTenureYears >= goodThreshold * 0.3) return 6;
  if (maxTenureYears >= 0.67) return 4;
  return 2;
}

function scoreEducation(eduScores, candidateDegrees, roleQualification) {
  const qualMatches = matchesQualification(candidateDegrees, roleQualification);
  if (!qualMatches) return 0;
  const known = ['10th', '12th', 'graduation']
    .map((k) => eduScores[k])
    .filter((v) => v !== undefined && v !== null && !isNaN(v));
  if (known.length === 0) return 4;
  const belowCount = known.filter((s) => s < 60).length;
  if (known.every((s) => s >= 70)) return 10;
  if (known.every((s) => s >= 60)) return 8;
  if (belowCount === 1) return 6;
  if (belowCount === 2) return 4;
  return 2;
}

function scoreCommunication(rating) {
  const r = Math.round(parseFloat(rating)) || 0;
  if (r >= 5) return 10;
  if (r >= 4) return 8;
  if (r >= 3) return 6;
  if (r >= 2) return 4;
  if (r >= 1) return 2;
  return 6;
}

/**
 * Deterministic JD skill matching scorer (parity with n8n scoreJDMatch).
 * Compares candidate Top5KeySkills against role mandatory+good-to-have skills.
 */
function scoreJDMatch(top5Skills, roleSkills) {
  if (!top5Skills || !roleSkills) return 4;
  const skills = Array.isArray(top5Skills)
    ? top5Skills.map((s) => String(s).toLowerCase().trim())
    : String(top5Skills).split(',').map((s) => s.toLowerCase().trim());
  if (skills.length === 0) return 4;
  const keywords = roleSkills
    .toLowerCase()
    .split(/[\s,;]+/)
    .filter((w) => w.length > 2);
  if (keywords.length === 0) return 4;
  let matchCount = 0;
  for (const skill of skills) {
    if (keywords.some((kw) => skill.includes(kw) || kw.includes(skill))) matchCount++;
  }
  const pct = (matchCount / skills.length) * 100;
  if (pct >= 90) return 10;
  if (pct >= 70) return 8;
  if (pct >= 50) return 6;
  if (pct >= 30) return 4;
  return 2;
}

/** Parse Top5KeySkills which may be a JS array, a Postgres array literal, or a comma string. */
export function parseDeclaredSkills(top5) {
  if (Array.isArray(top5)) return top5.map((s) => String(s).trim()).filter(Boolean);
  if (!top5) return [];
  const str = String(top5).trim().replace(/^\{|\}$/g, ''); // strip Postgres {..} braces if present
  return str
    .split(',')
    .map((s) => s.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
}

/** Parse resume_technical_terms (JSON column) into a normalized [{term, count}] array. */
export function parseTechnicalTerms(raw) {
  let arr = [];
  try {
    arr = Array.isArray(raw) ? raw : typeof raw === 'string' ? JSON.parse(raw) : [];
  } catch {
    arr = [];
  }
  if (!Array.isArray(arr)) return [];
  return arr
    .map((t) => (typeof t === 'string' ? { term: t, count: 1 } : { term: t.term, count: t.count || 1 }))
    .filter((t) => t.term);
}

/** Fuzzy bidirectional containment match (parity with the P6 grounding block). */
function skillMatchesTerm(skillLower, termLower) {
  if (!skillLower || !termLower) return false;
  return termLower.includes(skillLower) || skillLower.includes(termLower);
}

/**
 * Keyword coverage matcher. For each searched term, checks whether it appears in the
 * candidate's declared skills, resume technical terms, OR resume full text (with
 * name/position/company as a weak fallback). Returns how many terms matched so the
 * caller can score by coverage (more terms matched → higher score/rank).
 */
function matchKeywordTerms(terms, candidate) {
  const total = terms.length;
  if (total === 0) return { matchedCount: 0, total: 0, perTerm: [], evidenceScore: 0 };

  const declared = parseDeclaredSkills(candidate.Top5KeySkills).map((s) => s.toLowerCase());
  const techTerms = parseTechnicalTerms(candidate.resume_technical_terms); // [{ term, count }]
  const resumeText = String(candidate.resume_full_text || '').toLowerCase();
  const weak = [candidate.Name, candidate.PositionApplied, candidate.CurrentCompany]
    .map((x) => String(x || '').toLowerCase())
    .join(' ');

  let declaredCount = 0;
  let totalFreq = 0;
  let resumeOnlyCount = 0;

  const perTerm = terms.map((term) => {
    const t = term.toLowerCase().trim();
    const inSkills = declared.some((d) => skillMatchesTerm(t, d));
    const matchedTech = techTerms.find((x) => skillMatchesTerm(t, String(x.term || '').toLowerCase()));
    const inTerms = Boolean(matchedTech);
    const count = matchedTech ? matchedTech.count || 1 : 0;
    const inResumeText = t.length > 0 && resumeText.includes(t);
    const inWeak = t.length > 0 && weak.includes(t);
    const matched = inSkills || inTerms || inResumeText || inWeak;
    if (matched) {
      if (inSkills) declaredCount++;
      totalFreq += count;
      if (inResumeText && !inSkills && !inTerms) resumeOnlyCount++;
    }
    return { term, inSkills, inTerms, inResumeText, count, matched };
  });

  // Tiebreak evidence (used only among candidates with equal coverage):
  // 1) terms present in the candidate's declared key-skills dominate,
  // 2) then total resume technical-term frequency,
  // 3) then terms found only in the resume body.
  const evidenceScore = declaredCount * 1e9 + totalFreq * 1000 + resumeOnlyCount;

  return { matchedCount: perTerm.filter((p) => p.matched).length, total, perTerm, evidenceScore };
}

/**
 * Maps keyword term coverage to a 0-10 skill-match score.
 * 0 matched terms → 0 (candidate is filtered out); otherwise scaled by the fraction
 * of searched terms present, so matching more terms ranks higher.
 */
function coverageSkillScore(match) {
  if (!match || match.total === 0) return 4;
  if (match.matchedCount === 0) return 0;
  const coverage = match.matchedCount / match.total;
  if (coverage >= 1) return 10;
  if (coverage >= 0.66) return 8;
  if (coverage >= 0.5) return 7;
  if (coverage >= 0.34) return 6;
  return 5;
}

/**
 * Display-only JD skill signal builder (does NOT affect scoring).
 * For each JD skill (mandatory + good-to-have) records whether the skill is found in
 * the resume signals (resume_technical_terms) and/or the candidate's declared skills
 * section (Top5KeySkills), and derives a status the UI uses to explain the profile.
 *
 *   status:
 *     evidenced    - in resume signals AND declared skills
 *     signals_only - in resume signals but NOT declared (recruiter's key case)
 *     listed_only  - declared but not surfaced as a resume signal
 *     missing       - neither
 */
function buildJdSkillSignals(candidate, mandatorySkills, goodToHaveSkills) {
  const terms = parseTechnicalTerms(candidate.resume_technical_terms);
  const declared = parseDeclaredSkills(candidate.Top5KeySkills).map((s) => s.toLowerCase());
  const resumeText = String(candidate.resume_full_text || '').toLowerCase();

  const classify = (skill) => {
    const skillLower = skill.toLowerCase();
    const matchedTerm = terms.find((t) => skillMatchesTerm(skillLower, String(t.term).toLowerCase()));
    // A skill counts as an evidenced resume signal if it's a technical term OR it
    // appears in the resume body text.
    const inResumeText = skillLower.length > 0 && resumeText.includes(skillLower);
    const inSignals = Boolean(matchedTerm) || inResumeText;
    const inSkillsSection = declared.some((d) => skillMatchesTerm(skillLower, d));
    let status;
    if (inSignals && inSkillsSection) status = 'evidenced';
    else if (inSignals && !inSkillsSection) status = 'signals_only';
    else if (!inSignals && inSkillsSection) status = 'listed_only';
    else status = 'missing';
    return {
      skill,
      count: matchedTerm ? matchedTerm.count || 1 : 0,
      inSignals,
      inSkillsSection,
      inResumeText,
      status,
    };
  };

  return {
    mandatory: splitSkillPhrases(mandatorySkills).map(classify),
    goodToHave: splitSkillPhrases(goodToHaveSkills).map(classify),
  };
}

function scoreCTCAlignment(expectedCTC, budgetMin, budgetMax) {
  const exp = parseFloat(expectedCTC);
  const bMax = parseFloat(budgetMax);
  if (isNaN(exp) || isNaN(bMax) || bMax <= 0) return 0;
  if (exp <= bMax) return 10;
  const overshoot = ((exp - bMax) / bMax) * 100;
  if (overshoot <= 15) return 8;
  if (overshoot <= 30) return 6;
  if (overshoot <= 50) return 4;
  return 2;
}

export function scoreAvailability(noticePeriodDays) {
  const days = parseFloat(noticePeriodDays);
  if (isNaN(days)) return 6;
  if (days <= 15) return 10;
  if (days <= 30) return 8;
  if (days <= 45) return 6;
  if (days <= 60) return 4;
  return 2;
}

/**
 * Robust parsed_jd_json field lookup.
 * The JSON column may store keys as snake_case, camelCase, or with spaces.
 */
function getJdJsonField(parsedJd, ...keys) {
  if (!parsedJd || typeof parsedJd !== 'object') return '';
  for (const key of keys) {
    if (parsedJd[key] != null && String(parsedJd[key]).trim() !== '') {
      return String(parsedJd[key]).trim();
    }
  }
  return '';
}

/**
 * Resolve the AI profile for a candidate: prefer the freshly-generated insights
 * for this search, but fall back to the candidate's own cached ai_profile_insights
 * so any previously-analyzed candidate still shows their AI Insights in the drawer,
 * even when they rank outside this search's top-N (which is the only set re-analyzed).
 */
export function resolveProfile(insights, candidate) {
  if (insights && insights.profile) return insights.profile;
  let cached = candidate && candidate.ai_profile_insights;
  if (!cached) return null;
  if (typeof cached === 'string') {
    try { cached = JSON.parse(cached); } catch { return null; }
  }
  if (!cached || typeof cached !== 'object') return null;
  return cached.profile || (cached.summary ? cached : null);
}

export function mapStars(score) {
  // N35: one wording for both tabs, matching the Strong / Moderate / Weak
  // chips (Strong = 4–5★, Moderate = 3★, Weak = 1–2★).
  if (score >= 9) return { stars: 5, label: 'Excellent match' };
  if (score >= 7) return { stars: 4, label: 'Strong match' };
  if (score >= 5) return { stars: 3, label: 'Moderate match' };
  if (score >= 3) return { stars: 2, label: 'Weak match' };
  return { stars: 1, label: 'Poor match' };
}

/**
 * Single-Batch Gemini Profile Insights & Skill Matching Evaluator
 */
export async function generateProfileInsights(roleContext, candidates) {
  if ((!config.gemini.apiKey && !config.openrouter?.apiKey) || candidates.length === 0) {
    return candidates.map((c) => ({
      id: c.id,
      skillMatchScore: 4,
      skillMatchReason: 'Gemini not configured',
      profile: {
        summary: `Candidate has ${c.TotalExperienceYears} years of experience in ${c.CurrentLocation}.`,
        fitVerdict: 'Moderately fits criteria.',
        shortlistRecommendation: 'Maybe',
        redFlags: [],
        skillGap: {
          mandatory: { present: [], missing: [] },
          goodToHave: { present: [], missing: [] },
        },
        careerProgression: 'Steady progression.',
        scoreReasons: {
          totalExperience: 'Fulfills basic criteria',
          relevantExperience: 'Shows basic overlap',
          jobStability: 'Acceptable tenures',
          education: 'Meets qualification requirements',
          communication: 'Adequate English capabilities',
          jdMatching: 'Semantic overlap checked',
          ctcAlignment: 'Fulfills budget metrics',
          availability: 'Fits notice period criteria',
        },
      },
    }));
  }

  const prompt = `
You are a recruitment profile analyst. Generate a profile insights JSON object for each candidate based on the role requirements and candidate data below.

<role_requirements>
${JSON.stringify(roleContext, (k, v) => typeof v === 'bigint' ? Number(v) : v, 2)}
</role_requirements>

<candidates>
${JSON.stringify(
  candidates.map((c) => ({
    id: typeof c.id === 'bigint' ? Number(c.id) : c.id,
    Name: c.Name,
    TotalExperienceYears: c.TotalExperienceYears,
    CurrentCompany: c.CurrentCompany,
    ExpectedCTC_LPA: c.ExpectedCTC_LPA,
    NoticePeriod: c.NoticePeriod,
    Top5KeySkills: c.Top5KeySkills,
    EnglishCommunicationRating: c.EnglishCommunicationRating,
    graduationdegree: c.graduationdegree,
    postgraduationdegree: c.postgraduationdegree,
    a10th: c.a10th,
    a12th: c.a12th,
    graduation: c.graduation,
    EmploymentHistory: c.EmploymentHistory || c.employment_history,
    resume_technical_terms: c.resume_technical_terms
  })),
  (k, v) => typeof v === 'bigint' ? Number(v) : v,
  2
)}
</candidates>

Generate a detailed profile block for each candidate. Specifically, the summary must be a detailed 3-4 sentences detailing the total experience vs requirement, key skills matching the role, current/expected CTC vs budget alignment, notice period, and availability of employment history.
Return ONLY a valid JSON object in this exact structure — no markdown, no explanation, no preamble:
{
  "candidates": [
    {
      "id": <candidate id as number or string>,
      "skillMatchScore": <integer 0-10 based on how well their skills match the role mandatory and good to have skills>,
      "skillMatchReason": "<one sentence explaining the score>",
      "profile": {
        "summary": "<A detailed 3-4 sentence recruiter-friendly candidate summary. Specifically mention their total experience vs the requirement, key skills matching the role, current/expected CTC vs budget alignment, notice period readiness, and whether their employment history is available. For example: 'Sneha Gupta has 4 years of total experience, below the required 5, but possesses strong AI-relevant skills including Python, AI Integration, and LLM APIs. Currently at Civic Infotech with a 10-day notice period, she shows high education scores and good communication. However, her expected CTC of 5.30 LPA may not align with budget (not specified). Employment history is not available.'>",
        "fitVerdict": "<one sentence verdict relative to the search>",
        "shortlistRecommendation": "<Yes | No | Maybe> — <one-line reason>",
        "redFlags": ["<specific red flag with data, or empty array if none>"],
        "skillGap": {
          "mandatory": {
            "present": ["<mandatory skills present in resume>"],
            "missing": ["<mandatory skills missing from resume>"]
          },
          "goodToHave": {
            "present": ["<good-to-have skills present>"],
            "missing": ["<good-to-have skills missing>"]
          }
        },
        "careerProgression": "<one sentence summarizing career timeline progression>",
        "scoreReasons": {
          "totalExperience": "<concise explanation referencing candidate experience vs requirement>",
          "relevantExperience": "<concise explanation referencing candidate relevant experience vs requirement>",
          "jobStability": "<concise explanation referencing longest job tenure and job hops>",
          "education": "<concise explanation referencing graduation/postgraduation degree vs qualification criteria>",
          "communication": "<concise explanation referencing communication rating>",
          "jdMatching": "<concise explanation referencing skill match score>",
          "ctcAlignment": "<concise explanation referencing expected CTC vs budget max>",
          "availability": "<concise explanation referencing notice period in days>"
        }
      }
    }
  ]
}
`;

  try {
    const rawText = await generateContentWithFallback(prompt, {
      generationConfig: { responseMimeType: 'application/json' }
    });
    let cleanText = rawText;
    if (cleanText) {
      cleanText = cleanText.trim();
      if (cleanText.startsWith('```')) {
        cleanText = cleanText.replace(/^```json\s*/i, '').replace(/```\s*$/g, '').trim();
      }
    }
    const parsed = JSON.parse(cleanText);
    return parsed.candidates || [];
  } catch (err) {
    logger.error('Failed to generate profile insights via Gemini:', { error: err.message });
    throw new AIModelError('AI processing failed. Please try again or contact support.');
  }
}

/**
 * POST /api/screening/roles/:id/search
 */
export async function searchRoleCandidates(mrfId, force = false, { addedWithinDays = null, taggedOnly = false, activeFirst = true } = {}) {
  // N38 "Added within": validated by the shared parser (whole days, 1–3650).
  const recencyDays = parseScreeningFilters({ addedWithinDays }).addedWithinDays;
  const cacheable = isCacheableRecency(recencyDays);
  // N15 "Tagged to this JD only": just the candidates uploaded for or
  // shortlisted to this MRF (rpa_candidate_mrf_tags).
  const tagged = taggedOnly === true;
  // L01 "Active candidates first" (default on): its own cache entry.
  const ordered = parseActiveFirst(activeFirst);
  // Check cache first (skipped on an explicit refresh so fresh results are recomputed)
  const cacheKey = roleCacheKey(mrfId, recencyDays, tagged, ordered);
  if (!force && cacheable) {
    try {
      const cachedData = await redis.get(cacheKey);
      if (cachedData) {
        logger.info(`Serving screening results for MRF ${mrfId} from Redis cache`);
        return JSON.parse(cachedData);
      }
    } catch (err) {
      logger.warn('Failed to read from Redis cache:', { error: err.message });
    }
  }

  // 1) Fetch MRF Job details via unified SQL query with fallbacks
  const mrfRows = await prisma.$queryRawUnsafe(
    `SELECT
        m.id,
        m.position_hiring_for AS role,
        CASE
            WHEN UPPER(TRIM(COALESCE(m.mandatory_skills,''))) = 'SAME AS JD'
                 OR TRIM(COALESCE(m.mandatory_skills,'')) = ''
            THEN m.parsed_jd_json->>'mandatory_skills'
            ELSE m.mandatory_skills
        END AS mandatory_skills,
        CASE
            WHEN UPPER(TRIM(COALESCE(m.good_to_have_skills,''))) = 'SAME AS JD'
                 OR TRIM(COALESCE(m.good_to_have_skills,'')) = ''
            THEN m.parsed_jd_json->>'good_to_have_skills'
            ELSE m.good_to_have_skills
        END AS good_to_have_skills,
        CASE
            WHEN UPPER(TRIM(COALESCE(m.roles_responsibilities,''))) = 'SAME AS JD'
                 OR TRIM(COALESCE(m.roles_responsibilities,'')) = ''
            THEN m.parsed_jd_json->>'roles_and_responsibilities'
            ELSE m.roles_responsibilities
        END AS roles_responsibilities,
        m.number_of_positions,
        m.requirement_for_team,
        m.total_years_of_experience,
        m.relevant_years_of_experience,
        CASE
            WHEN LOWER(m.desired_qualification) LIKE '%be/btech%'
              OR LOWER(m.desired_qualification) LIKE '%mca%'
              OR LOWER(m.desired_qualification) LIKE '%any%'
            THEN 'TECH_GRADUATE'
            WHEN LOWER(m.desired_qualification) LIKE '%pg%'
            THEN 'POST_GRADUATE'
            WHEN LOWER(m.desired_qualification) LIKE '%graduate%'
            THEN 'GRADUATE'
            WHEN LOWER(m.desired_qualification) LIKE '%other%'
            THEN 'OTHER'
            ELSE 'ANY'
        END AS required_qualification,
        CASE
            WHEN LOWER(m.desired_qualification) LIKE '%pg%'
            THEN m.pg_information
            WHEN LOWER(m.desired_qualification) LIKE '%graduate%'
            THEN m.graduate_other_information
            WHEN LOWER(m.desired_qualification) LIKE '%other%'
            THEN m.other_qualification_more_info
            ELSE NULL
        END AS required_qualification_stream,
        j.budget_min,
        j.budget_max
    FROM rpa_mrf m
    LEFT JOIN rpa_mrf_jd_send j
        ON LOWER(TRIM(j.role)) = LOWER(TRIM(m.position_hiring_for))
        AND j.email = m.submitter_email
    WHERE m.id = $1
    LIMIT 1`,
    BigInt(mrfId)
  );

  if (mrfRows.length === 0) {
    throw new AppError('MRF request not found.', 404);
  }
  const mrf = mrfRows[0];
  const roleName = (mrf.role || '').trim();
  const mandatorySkills = mrf.mandatory_skills || '';
  const goodToHaveSkills = mrf.good_to_have_skills || '';
  const rolesResponsibilities = mrf.roles_responsibilities || '';

  let budgetMin = Number(mrf.budget_min || 0);
  let budgetMax = Number(mrf.budget_max || 0);
  if (budgetMin > 1000) budgetMin = budgetMin / 100000;
  if (budgetMax > 1000) budgetMax = budgetMax / 100000;

  const roleTotalYearsVal = Number(mrf.total_years_of_experience || 0);
  const roleRelevantYearsVal = Number(mrf.relevant_years_of_experience || 0);

  const roleContext = {
    position: roleName,
    role_title: roleName,
    requirement_for_team: mrf.requirement_for_team || '',
    role_team: mrf.requirement_for_team || '',
    number_of_positions: Number(mrf.number_of_positions || 0),
    role_openings: Number(mrf.number_of_positions || 0),
    mandatory_skills: mandatorySkills,
    role_mandatory_skills: mandatorySkills,
    good_to_have_skills: goodToHaveSkills,
    role_good_to_have_skills: goodToHaveSkills,
    roles_and_responsibilities: rolesResponsibilities,
    role_responsibilities: rolesResponsibilities,
    total_experience: roleTotalYearsVal,
    role_total_years_of_experience: roleTotalYearsVal,
    relevant_experience: roleRelevantYearsVal,
    role_relevant_years_of_experience: roleRelevantYearsVal,
    required_qualification: mrf.required_qualification || 'ANY',
    role_required_qualification: mrf.required_qualification || 'ANY',
    required_stream: mrf.required_qualification_stream || null,
    role_required_qualification_stream: mrf.required_qualification_stream || null,
    budget_min: budgetMin,
    role_budget_min: budgetMin,
    budget_max: budgetMax,
    role_budget_max: budgetMax,
  };

  // 2) Semantic PGVector Search — enriched query with responsibilities (n8n parity)
  const searchQuery = `${roleName} ${mandatorySkills} ${goodToHaveSkills} ${rolesResponsibilities}`.trim();
  logger.info(`Performing vector similarity search for query: "${searchQuery}"`);

  const embedding = await generateEmbedding(searchQuery);
  const vectorStr = `[${embedding.join(',')}]`;

  // Candidates rejected for THIS MRF within the cooldown window stay excluded
  // below; the cutoff is flat across all MRFs for now (see rejectionCooldown.js).
  const rejectionCutoff = getCooldownCutoff();

  // Query vector DB (joined with rpa_cv to apply hard pre-filtering matching n8n logic).
  // No match cap at all — every WHERE-matching candidate is fetched and reranked
  // (rerankCandidates batches + bounds Cohere concurrency, not candidate count),
  // so a real deterministic score threshold decides what "matches", not a row limit.
  const dbCandidates = await prisma.$queryRawUnsafe(
    `SELECT
        c.id, c."Name", c."NoticePeriod", c."ContactNumber", c."EmailID", c."HighestQualification",
        c."TotalExperienceYears", c."LastCompanyExperienceYears", c."CurrentLocation", c."CTC_LPA",
        c."ExpectedCTC_LPA", c."JobSource", c."RecruiterInfoAAPNA", c."PositionApplied", c."Top5KeySkills",
        c."CurrentCompany", c."Gender", c."EnglishCommunicationRating", c."PreferredShift", c."ReasonForJobChange",
        c."WillingToTakeOnlineTest", c."HasLaptopForInitialDays", c."EducationalScoresPercentage",
        c."LinkedInProfile", c."MetaData", c."statusActive", c."missingData", c."cvMissingToken",
        c."cvMissingTokenStatus", c."createdAt", c."modifiedAt", c."vendorName", c."lockForNinetyDays", c.details_requested_at, c.details_completed_at,
        c."VendorEmail", c."a10th", c."a12th", c."graduation", c."postGraduation", c."Heat",
        c."HRQuickcomments", c."IQScore", c."TechScore", c."FinalStatus", c."TechRoundOne", c."TechRoundTwo",
        c."ManagerialOrCEOFeedback", c."HRInterview", c."ZekoInterviewScore", c."ZekoCodingScore",
        c."ZekoCommunicationScore", c."TechRoundThree", c.graduationdegree, c.graduationspecialization,
        c.postgraduationdegree, c.postgraduationspecialization, c.employment_history, c."cvVectorLock",
        c."cvFileUrl", c.resume_technical_terms, c.ai_profile_insights, v.text, v.embedding <=> $1::vector as distance,
        sl.shortlisted_by, sl.shortlisted_at, rj.rejected_by, rj.rejected_at
     FROM public.rpa_cv_vectors v
     JOIN public.rpa_cv c ON c.id = v.candidate_id
     LEFT JOIN LATERAL (
         SELECT rsc.shortlisted_by, rsc.shortlisted_at
         FROM public.rpa_shortlisted_candidates rsc
         -- "Not rejected", not "= shortlisted". From 2026-08-26 closure writes
         -- terminal values here (hired / withdrawn / …), and an equality test
         -- made the shortlisting recruiter's name VANISH from the record at the
         -- moment their candidate was hired. Same instrument error the
         -- leaderboard carried. The reject LATERAL below stays an equality test:
         -- it genuinely means only 'rejected'.
         WHERE rsc.cv_id = c.id AND rsc.mrf_id = $4::bigint AND rsc.pipeline_status <> 'rejected'
         ORDER BY rsc.shortlisted_at DESC NULLS LAST, rsc.id DESC
         LIMIT 1
     ) sl ON true
     LEFT JOIN LATERAL (
         SELECT rsc.shortlisted_by AS rejected_by, rsc.shortlisted_at AS rejected_at
         FROM public.rpa_shortlisted_candidates rsc
         WHERE rsc.cv_id = c.id AND rsc.mrf_id = $4::bigint AND rsc.pipeline_status = 'rejected'
         ORDER BY rsc.shortlisted_at DESC NULLS LAST, rsc.id DESC
         LIMIT 1
     ) rj ON true
     WHERE
         (
             $2::numeric = 0
             OR c."TotalExperienceYearsNumeric" IS NULL
             OR c."TotalExperienceYearsNumeric" <= $2::numeric
         )
         AND (
             $3::numeric = 0
             OR c."ExpectedCTCNumeric" IS NULL
             OR c."ExpectedCTCNumeric" <= $3::numeric
         )
         AND NOT EXISTS (
             SELECT 1 FROM public.rpa_shortlisted_candidates rsc
             WHERE rsc.cv_id = c.id AND rsc.mrf_id = $4::bigint AND rsc.pipeline_status = 'rejected'
               AND rsc.modified_at > $5::timestamp
         )
         -- N38 "Added within": NULL = no filter; undated rows drop out when set.
         AND ($6::int IS NULL OR c."createdAt" >= now() - make_interval(days => $6::int))
         -- N15 "Tagged to this JD only".
         AND (NOT $7::boolean OR EXISTS (
             SELECT 1 FROM public.rpa_candidate_mrf_tags t
             WHERE t.cv_id = c.id AND t.mrf_id = $4::bigint))
     ORDER BY distance ASC`,
    vectorStr,
    roleTotalYearsVal,
    budgetMax,
    BigInt(mrfId),
    rejectionCutoff,
    recencyDays,
    tagged
  );

  // Rerank the full candidate pool using Cohere (batched under the hood if needed).
  // Gracefully degrades to a bounded, unranked (base vector-distance) list if the
  // Rerank API fails — see rerankCandidates() for the alerting/fallback behavior.
  const { candidates: hardFiltered, degraded, degradedReason } = await rerankCandidates(searchQuery, dbCandidates);

  if (hardFiltered.length === 0) {
    const totalCandidates = await prisma.rpa_cv.count();
    return {
      role: roleContext,
      candidates: [],
      summary: {
        total: totalCandidates,
        hardFilteredOut: totalCandidates,
        shown: 0,
        summaryText: `0 matched (${totalCandidates} removed by exp/CTC filter)`,
        degraded,
        degradedReason,
      },
    };
  }

  // 3) Pre-Score candidates using deterministic p6 baseline to identify top matches
  const preScored = hardFiltered.map((c) => {
    const eduScores = parseEduScores(c);
    const maxTenureYears = parseMaxTenureYears(c.employment_history);

    const cExp = parseFloat(c.TotalExperienceYears) || 0;
    const cCTC = parseFloat(c.ExpectedCTC_LPA) || 0;
    const cNotice = parseFloat(c.NoticePeriod) || 0;
    const cComm = parseFloat(c.EnglishCommunicationRating) || 0;

    const p1 = scoreTotalExperience(cExp, roleTotalYearsVal);
    const p2 = scoreRelevantExperience(cExp, Number(mrf.relevant_years_of_experience || 0));
    const p3 = scoreJobStability(maxTenureYears, cExp);
    const p4 = scoreEducation(
      eduScores,
      { graduationdegree: c.graduationdegree, postgraduationdegree: c.postgraduationdegree },
      mrf.required_qualification || 'ANY'
    );
    const p5 = scoreCommunication(cComm);
    const p6 = scoreJDMatch(c.Top5KeySkills, mandatorySkills);
    const p7 = scoreCTCAlignment(cCTC, budgetMin, budgetMax);
    const p8 = scoreAvailability(cNotice);

    const finalScore = parseFloat(((p1 + p2 + p3 + p4 + p5 + p6 + p7 + p8) / 8).toFixed(2));

    return {
      c,
      p1, p2, p3, p4, p5, p6, p7, p8,
      finalScore,
      maxTenureYears
    };
  });

  // Sort and select top 10 for Gemini processing
  const top10 = preScored
    .filter((item) => item.finalScore >= 5 && item.p6 >= 3)
    .sort((a, b) => b.finalScore - a.finalScore)
    .slice(0, 10);

  // If no candidates pass the threshold, take top 5 sorted by score to ensure we still show insights
  const candidatesToAnalyze = top10.length > 0 
    ? top10.map(item => item.c) 
    : preScored.sort((a, b) => b.finalScore - a.finalScore).slice(0, 5).map(item => item.c);

  // 4) Build insightsMap from database cached insights first, backfill missing ones
  const insightsMap = {};
  const missingInsightsCandidates = [];

  for (const c of candidatesToAnalyze) {
    if (c.ai_profile_insights) {
      let insightsObj = c.ai_profile_insights;
      if (typeof insightsObj === 'string') {
        try {
          insightsObj = JSON.parse(insightsObj);
        } catch (e) {
          logger.warn('Failed to parse cached ai_profile_insights string', { error: e.message });
        }
      }
      if (insightsObj && (insightsObj.profile || insightsObj.summary)) {
        insightsMap[String(c.id)] = {
          skillMatchScore: insightsObj.skillMatchScore ?? 5,
          skillMatchReason: insightsObj.skillMatchReason ?? 'Cached insights loaded',
          profile: insightsObj.profile ?? insightsObj
        };
        continue;
      }
    }
    missingInsightsCandidates.push(c);
  }

  if (missingInsightsCandidates.length > 0) {
    logger.info(`Requesting batch Gemini insights for ${missingInsightsCandidates.length} candidates missing cached insights...`);
    try {
      const enrichedInsights = await generateProfileInsights(roleContext, missingInsightsCandidates);
      for (const c of enrichedInsights) {
        if (c.id != null) {
          insightsMap[String(c.id)] = c;
          
          // Save back-filled insights to DB in background
          prisma.rpa_cv.update({
            where: { id: BigInt(c.id) },
            data: { ai_profile_insights: c }
          }).catch(err => {
            logger.error(`Failed to save back-filled AI insights for candidate ${c.id}: ${err.message}`);
          });
        }
      }
    } catch (err) {
      logger.error('Failed to run batch Gemini insights:', { error: err.message });
      throw err;
    }
  }

  // 5) Calculate Final Scored Profiles (merging insights)
  const scoredCandidates = preScored.map((item) => {
    const c = item.c;
    const candidateIdStr = c.id.toString();
    const insights = insightsMap[candidateIdStr] || {};
    const rawSkillScore = insights.skillMatchScore != null ? Number(insights.skillMatchScore) : item.p6;
    const skillMatchReason = insights.skillMatchReason || 'Deterministic evaluation conducted';

    // Ground skill match score against candidate resume_technical_terms
    let p6 = rawSkillScore;
    const technicalTerms = (() => {
      try {
        const raw = c.resume_technical_terms;
        return Array.isArray(raw) ? raw : (typeof raw === 'string' ? JSON.parse(raw) : []);
      } catch {
        return [];
      }
    })();

    if (technicalTerms.length > 0 && mandatorySkills) {
      const mandatoryKeywords = mandatorySkills
        .toLowerCase()
        .split(/[\s,;]+/)
        .filter((w) => w.length > 2);

      const matchedTerm =
        mandatoryKeywords.length > 0
          ? technicalTerms.find((t) =>
              mandatoryKeywords.some(
                (kw) =>
                  (t.term || '').toLowerCase().includes(kw) ||
                  kw.includes((t.term || '').toLowerCase())
              )
            )
          : null;

      if (matchedTerm) {
        p6 = Math.max(rawSkillScore, 5);
        if ((matchedTerm.count || 1) >= 3) p6 = Math.max(p6, 7);
      } else {
        p6 = Math.min(rawSkillScore, 4);
      }
    }

    const finalScore = parseFloat(((item.p1 + item.p2 + item.p3 + item.p4 + item.p5 + p6 + item.p7 + item.p8) / 8).toFixed(2));
    const { stars, label } = mapStars(finalScore);

    const educationContext = {
      candidate_graduation_degree: c.graduationdegree || null,
      candidate_graduation_specialization: c.graduationspecialization || null,
      candidate_pg_degree: c.postgraduationdegree || null,
      candidate_pg_specialization: c.postgraduationspecialization || null,
    };

    return {
      ...c,
      id: Number(c.id),
      educationContext,
      maxTenureYears: parseFloat(item.maxTenureYears.toFixed(2)),
      shortlisted_status: c.FinalStatus === 'Stage 0 - Resume Shortlisted' ? c.FinalStatus : null,
      jdSkillSignals: buildJdSkillSignals(c, mandatorySkills, goodToHaveSkills),
      profile: resolveProfile(insights, c),
      starRating: {
        finalScore,
        stars,
        label,
        mode: 'JD Mode',
        breakdown: {
          totalExperience: { score: item.p1, label: 'Total Experience' },
          relevantExperience: { score: item.p2, label: 'Relevant Experience' },
          jobStability: { score: item.p3, label: 'Job Stability (Max Tenure)' },
          education: { score: item.p4, label: 'Education Performance' },
          communication: { score: item.p5, label: 'Communication Skills' },
          jdMatching: { score: p6, label: 'JD Matching', reason: skillMatchReason },
          ctcAlignment: { score: item.p7, label: 'CTC Alignment' },
          availability: { score: item.p8, label: 'Availability' },
        },
      },
    };
  });

  // Sort by finalScore DESC. With "Active candidates first" (L01) the activity
  // status comes first, and among Active candidates with equal scores the
  // quicker responder. (This older search picks its AI top 10 before this
  // order, so insights may sit on cards further down; V2 does not.)
  const activity = await activityForSearch();
  for (const card of scoredCandidates) card.activity = activity.of(card);
  const sorted = scoredCandidates.sort((a, b) =>
    (ordered ? compareActivity(a.activity, b.activity) : 0)
    || b.starRating.finalScore - a.starRating.finalScore
    || (ordered ? compareResponseSpeed(a.activity, b.activity) : 0));

  // Filter: Hide candidates with score < 5 or jdMatching score < 3 (n8n parity)
  const filtered = sorted.filter(
    (c) => c.starRating.finalScore >= 5 && c.starRating.breakdown.jdMatching.score >= 3
  );

  // Compute stats
  const countByStars = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  for (const c of filtered) {
    countByStars[c.starRating.stars]++;
  }

  // Out of everyone, or out of the candidates tagged to this JD (N15).
  const totalCandidates = tagged
    ? await prisma.rpa_candidate_mrf_tags.count({ where: { mrf_id: BigInt(mrfId) } })
    : await prisma.rpa_cv.count();
  const hardFilteredOut = totalCandidates - hardFiltered.length;
  const filteredOutCount = sorted.length - filtered.length;

  const summary = {
    total: totalCandidates,
    hardFilteredOut,
    shown: filtered.length,
    filteredOut: filteredOutCount,
    fiveStar: countByStars[5],
    fourStar: countByStars[4],
    threeStar: countByStars[3],
    twoStar: countByStars[2],
    oneStar: countByStars[1],
    summaryText: `${filtered.length} matched (${tagged ? `of ${totalCandidates} tagged to this JD, ` : ''}${hardFilteredOut} removed by exp/CTC filter, ${filteredOutCount} hidden by low score or skill mismatch) · ★★★★★ ${countByStars[5]} · ★★★★ ${countByStars[4]} · ★★★ ${countByStars[3]}`,
    taggedOnly: tagged,
    activeFirst: ordered,
    activeWindowDays: activity.windowDays,
    activityCounts: countActivity(filtered),
    activityText: activitySummaryText(countActivity(filtered)),
    degraded,
    degradedReason,
  };

  const responsePayload = {
    role: roleContext,
    // Stage history and JD tags attached before caching, so a cache hit carries them too.
    candidates: await attachTagInfo(await attachStageHistory(filtered), mrfId),
    summary,
  };

  // Cache in Redis (only the offered "Added within" values — see screeningCacheKeys.js)
  try {
    if (cacheable) await redis.set(
      cacheKey,
      JSON.stringify(responsePayload, (k, v) => typeof v === 'bigint' ? Number(v) : v),
      'EX',
      3600
    );
  } catch (err) {
    logger.warn('Failed to write to Redis cache:', { error: err.message });
  }

  return responsePayload;
}

/**
 * Mark each candidate with their tag on this JD (N15): `jd_tag` is
 * { source, tagged_at, tagged_by } or null. Drives the card's "Tagged" chip.
 * Never throws: a failed lookup leaves every card untagged.
 * @param {Array<{ id: number|string }>} candidates
 * @param {number|string} mrfId
 */
export async function attachTagInfo(candidates, mrfId) {
  if (!Array.isArray(candidates) || candidates.length === 0) return candidates;
  try {
    const tags = await tagsForMrf(mrfId, candidates.map((c) => c.id));
    return candidates.map((c) => ({ ...c, jd_tag: tags.get(String(c.id)) || null }));
  } catch (err) {
    logger.warn(`JD tag lookup skipped for MRF ${mrfId}: ${err.message}`);
    return candidates.map((c) => ({ ...c, jd_tag: null }));
  }
}

/**
 * POST /api/screening/keyword-search
 */
/**
 * How many past stage events to attach per candidate. Enough to read the shape
 * of a journey ("cleared Tech 1, rejected at Tech 2") without turning a search
 * response into a full audit log — the drawer already shows the complete
 * timeline for anyone who opens the candidate.
 */
const STAGE_HISTORY_LIMIT = 5;

/**
 * Attaches pipeline stage + recent history to search results.
 *
 * WHY (M6, 2026-08-12): doc 02 §1.1 makes whole-database skill search with
 * stage history a non-negotiable requirement — "find me all Java resources, and
 * show me where each of them got to". The search half was already true: both
 * tabs query the entire rpa_cv table, uncapped, with no MRF tagging needed. The
 * history half was not. Results carried only the legacy
 * rpa_shortlisted_candidates shortlisted/rejected stamps, which say a decision
 * happened but not at which round, and predate the stage engine entirely.
 *
 * So a recruiter searching "Java" saw that someone had been rejected, with no
 * way to tell a resume-screening reject from a candidate who reached the CEO
 * round — a difference that decides whether it is worth approaching them again.
 *
 * Runs on the FILTERED result set, not the candidate pool: two queries for the
 * rows actually being returned, rather than for every candidate scored.
 *
 * @param {Array<object>} candidates - scored + filtered results
 * @returns {Promise<Array<object>>} the same array, each row gaining `pipelineHistory`
 */
export async function attachStageHistory(candidates) {
  if (!candidates || candidates.length === 0) return candidates || [];

  try {
    const cvIds = candidates.map((c) => BigInt(c.id));

    const journeys = await prisma.rpa_candidate_pipeline.findMany({
      where: { cv_id: { in: cvIds } },
      orderBy: { modified_at: 'desc' },
      include: {
        rpa_shortlisted_candidates: { include: { mrf: true } },
        rpa_pipeline_stage_events: {
          orderBy: { created_at: 'desc' },
          take: STAGE_HISTORY_LIMIT,
          select: { stage_key: true, event_type: true, outcome: true, status_label: true, created_at: true },
        },
      },
    });
    if (journeys.length === 0) return candidates;

    const stages = await prisma.rpa_pipeline_stages.findMany({ select: { stage_key: true, label: true } });
    const labelByKey = new Map(stages.map((s) => [s.stage_key, s.label]));

    // A candidate can hold several journeys (Q13/Q24 concurrent MRFs), and on a
    // whole-DB search that is exactly what a recruiter needs to see — "already
    // in play for two other roles" changes the decision. So all of them, most
    // recent first, not just the latest.
    const byCv = new Map();
    for (const j of journeys) {
      const key = String(j.cv_id);
      if (!byCv.has(key)) byCv.set(key, []);
      byCv.get(key).push({
        pipeline_id: Number(j.id),
        // For Change JD (G3): which shortlist row and JD this journey is.
        shortlist_id: j.shortlist_id ?? null,
        mrf_id: j.mrf_id != null ? Number(j.mrf_id) : null,
        position: j.rpa_shortlisted_candidates?.mrf?.position_hiring_for
          || j.rpa_shortlisted_candidates?.position_applied
          || null,
        current_stage_key: j.current_stage_key,
        current_stage_label: labelByKey.get(j.current_stage_key) || j.current_stage_key,
        current_stage_status: j.current_stage_status,
        final_outcome: j.final_outcome,
        is_closed: !!j.final_outcome,
        events: j.rpa_pipeline_stage_events.map((e) => ({
          stage_key: e.stage_key,
          stage_label: labelByKey.get(e.stage_key) || e.stage_key,
          event_type: e.event_type,
          outcome: e.outcome,
          status_label: e.status_label,
          at: e.created_at,
        })),
      });
    }

    return candidates.map((c) => ({ ...c, pipelineHistory: byCv.get(String(c.id)) || [] }));
  } catch (err) {
    // Additive context: a search must still return results if this fails.
    logger.warn(`Stage-history attach skipped: ${err.message}`);
    return candidates;
  }
}

/**
 * Keyword tab isn't scoped to one MRF, so a candidate rejected under ANY MRF
 * (JD-tab or Keyword-tab reject — Keyword-tab reject now also requires tagging
 * a role) should stay excluded from Keyword results too, within the same flat
 * cooldown window used by the JD tab.
 * @returns {Promise<Set<string>>} cv_id values (as strings) still cooling down.
 */
export async function getRejectionCooldownExcludedCvIds() {
  const rows = await prisma.rpa_shortlisted_candidates.findMany({
    where: { pipeline_status: 'rejected', cv_id: { not: null }, modified_at: { gt: getCooldownCutoff() } },
    select: { cv_id: true },
  });
  return new Set(rows.map((r) => r.cv_id.toString()));
}

export async function searchKeywordCandidates(filters) {
  const fKeyword = (filters.keyword || '').toLowerCase().trim();
  const fDesignation = (filters.designation || '').toLowerCase().trim();
  const fEducation = (filters.education || '').toLowerCase().trim();
  const fExpMin = filters.expMin != null && filters.expMin !== '' ? parseFloat(filters.expMin) : null;
  const fExpMax = filters.expMax != null && filters.expMax !== '' ? parseFloat(filters.expMax) : null;
  const fCtcMin = filters.ctcMin != null && filters.ctcMin !== '' ? parseFloat(filters.ctcMin) : null;
  const fCtcMax = filters.ctcMax != null && filters.ctcMax !== '' ? parseFloat(filters.ctcMax) : null;
  const fLocation = (filters.location || '').toLowerCase().trim();
  const fGender = (filters.gender || '').toLowerCase().trim();
  const fNoticePeriod =
    filters.noticePeriod != null && filters.noticePeriod !== '' ? parseFloat(filters.noticePeriod) : null;
  // "Added within" (7/15/30/90 days). The form offers it whether or not
  // SCREENING_V2 is on, and this search used to drop it silently, listing
  // candidates added months ago under "Last 30 days". Same validation and rule
  // as the strict search: whole days 1-3650, and a candidate with no
  // createdAt is excluded while the filter is set.
  const fAddedWithinDays = parseScreeningFilters({ addedWithinDays: filters.addedWithinDays }).addedWithinDays;

  let candidates = [];
  let keywordDegraded = false;
  let keywordDegradedReason = null;

  // Split the keyword box into individual terms so multiple skills are matched
  // per-term (not as one opaque string). Kept for both retrieval and scoring.
  const keywordTerms = splitSkillPhrases(fKeyword);

  // Rejection cooldown — same flat window as the JD tab, but not scoped to one
  // MRF (see getRejectionCooldownExcludedCvIds doc comment above).
  const excludedIds = await getRejectionCooldownExcludedCvIds();

  if (fKeyword) {
    const embedding = await generateEmbedding(fKeyword);
    const vectorStr = `[${embedding.join(',')}]`;

    // Per-term retrieval gate: a candidate is retrieved if the full-text index
    // matches OR ANY single term appears in skills / resume text / technical terms /
    // position / name / company. Params start at $7 (one %term% per term).
    const termParams = keywordTerms.map((t) => `%${t}%`);
    const termClause = keywordTerms
      .map((_, i) => {
        const p = 7 + i;
        return `(c."Top5KeySkills" ILIKE $${p} OR c.resume_full_text ILIKE $${p} OR (c.resume_technical_terms IS NOT NULL AND c.resume_technical_terms::text ILIKE $${p}) OR c."PositionApplied" ILIKE $${p} OR c."Name" ILIKE $${p} OR c."CurrentCompany" ILIKE $${p})`;
      })
      .join(' OR ');
    const textGate = `c.resume_tsvector IS NULL
               OR c.resume_tsvector @@ plainto_tsquery('english', $6)
               ${termClause ? `OR ${termClause}` : `OR c."Top5KeySkills" ILIKE CONCAT('%', $6, '%')`}`;

    // Every id here comes from our own BigInt cv_id column (never user input) —
    // safe to inline directly, same treatment as the dynamically-built termClause/textGate above.
    const excludedIdsClause = excludedIds.size > 0 ? `AND c.id NOT IN (${[...excludedIds].join(',')})` : '';
    // A validated integer (parseScreeningFilters), so safe to inline like the
    // clauses above. NULL createdAt fails the comparison and is excluded.
    const addedWithinClause = fAddedWithinDays != null
      ? `AND c."createdAt" >= now() - make_interval(days => ${fAddedWithinDays})`
      : '';

    // 1) Combined SQL Pre-filtered Vector Search (exp/CTC range + full-text + per-term match in DB to avoid candidate starvation)
    candidates = await prisma.$queryRawUnsafe(
      `SELECT
          c.id, c."Name", c."NoticePeriod", c."ContactNumber", c."EmailID", c."HighestQualification",
          c."TotalExperienceYears", c."LastCompanyExperienceYears", c."CurrentLocation", c."CTC_LPA",
          c."ExpectedCTC_LPA", c."JobSource", c."RecruiterInfoAAPNA", c."PositionApplied", c."Top5KeySkills",
          c."CurrentCompany", c."Gender", c."EnglishCommunicationRating", c."PreferredShift", c."ReasonForJobChange",
          c."WillingToTakeOnlineTest", c."HasLaptopForInitialDays", c."EducationalScoresPercentage",
          c."LinkedInProfile", c."MetaData", c."statusActive", c."missingData", c."cvMissingToken",
          c."cvMissingTokenStatus", c."createdAt", c."modifiedAt", c."vendorName", c."lockForNinetyDays", c.details_requested_at, c.details_completed_at,
          c."VendorEmail", c."a10th", c."a12th", c."graduation", c."postGraduation", c."Heat",
          c."HRQuickcomments", c."IQScore", c."TechScore", c."FinalStatus", c."TechRoundOne", c."TechRoundTwo",
          c."ManagerialOrCEOFeedback", c."HRInterview", c."ZekoInterviewScore", c."ZekoCodingScore",
          c."ZekoCommunicationScore", c."TechRoundThree", c.graduationdegree, c.graduationspecialization,
          c.postgraduationdegree, c.postgraduationspecialization, c.employment_history, c."cvVectorLock",
          c."cvFileUrl", c.ai_profile_insights, c.resume_technical_terms, c.resume_full_text, v.text, v.embedding <=> $1::vector as distance,
          sl.shortlisted_by, sl.shortlisted_at, rj.rejected_by, rj.rejected_at
       FROM public.rpa_cv_vectors v
       JOIN public.rpa_cv c ON c.id = v.candidate_id
       LEFT JOIN LATERAL (
           SELECT rsc.shortlisted_by, rsc.shortlisted_at
           FROM public.rpa_shortlisted_candidates rsc
           -- "Not rejected", not "= shortlisted" — see the note on the
           -- MRF-scoped copy of this LATERAL above.
           WHERE rsc.cv_id = c.id AND rsc.pipeline_status <> 'rejected'
           ORDER BY rsc.shortlisted_at DESC NULLS LAST, rsc.id DESC
           LIMIT 1
       ) sl ON true
       LEFT JOIN LATERAL (
           SELECT rsc.shortlisted_by AS rejected_by, rsc.shortlisted_at AS rejected_at
           FROM public.rpa_shortlisted_candidates rsc
           WHERE rsc.cv_id = c.id AND rsc.pipeline_status = 'rejected'
           ORDER BY rsc.shortlisted_at DESC NULLS LAST, rsc.id DESC
           LIMIT 1
       ) rj ON true
       WHERE
           (
               $2::numeric = 0
               OR c."TotalExperienceYearsNumeric" IS NULL
               OR c."TotalExperienceYearsNumeric" >= $2::numeric
           )
           AND (
               $3::numeric = 0
               OR c."TotalExperienceYearsNumeric" IS NULL
               OR c."TotalExperienceYearsNumeric" <= $3::numeric
           )
           AND (
               $4::numeric = 0
               OR c."ExpectedCTCNumeric" IS NULL
               OR c."ExpectedCTCNumeric" <= $4::numeric
           )
           AND (
               $5::numeric = 0
               OR c."ExpectedCTCNumeric" IS NULL
               OR c."ExpectedCTCNumeric" >= $5::numeric
           )
           AND (
               ${textGate}
           )
           ${excludedIdsClause}
           ${addedWithinClause}
       ORDER BY distance ASC`,
      vectorStr,
      fExpMin || 0,
      fExpMax || 0,
      fCtcMax || 0,
      fCtcMin || 0,
      fKeyword,
      ...termParams
    );

    // Rerank the full candidate pool using Cohere (batched under the hood if needed).
    // Gracefully degrades to a bounded, unranked list if the Rerank API fails.
    const rerankResult = await rerankCandidates(fKeyword, candidates);
    candidates = rerankResult.candidates;
    keywordDegraded = rerankResult.degraded;
    keywordDegradedReason = rerankResult.degradedReason;
  } else {
    // Standard database query filters (no keyword) - Optimized database-side filter to prevent Out-Of-Memory/slow queries with 60,000+ candidates
    const where = {};
    if (fLocation) {
      where.CurrentLocation = { contains: fLocation, mode: 'insensitive' };
    }
    if (fGender) {
      where.Gender = { equals: fGender, mode: 'insensitive' };
    }

    if (fExpMin !== null || fExpMax !== null) {
      where.TotalExperienceYearsNumeric = {};
      if (fExpMin !== null) where.TotalExperienceYearsNumeric.gte = fExpMin;
      if (fExpMax !== null) where.TotalExperienceYearsNumeric.lte = fExpMax;
    }

    if (fCtcMin !== null || fCtcMax !== null) {
      where.OR = [
        { ExpectedCTCNumeric: null },
        {
          ExpectedCTCNumeric: {
            gte: fCtcMin !== null ? fCtcMin : undefined,
            lte: fCtcMax !== null ? fCtcMax : undefined,
          }
        }
      ];
    }

    if (fNoticePeriod !== null) {
      if (where.OR) {
        where.AND = [
          { OR: where.OR },
          {
            OR: [
              { NoticePeriodDays: null },
              { NoticePeriodDays: { lte: fNoticePeriod } }
            ]
          }
        ];
        delete where.OR;
      } else {
        where.OR = [
          { NoticePeriodDays: null },
          { NoticePeriodDays: { lte: fNoticePeriod } }
        ];
      }
    }

    if (excludedIds.size > 0) {
      where.id = { notIn: [...excludedIds].map((id) => BigInt(id)) };
    }

    // "Added within" — see fAddedWithinDays above. `gte` never matches NULL.
    if (fAddedWithinDays != null) {
      where.createdAt = { gte: new Date(Date.now() - fAddedWithinDays * 24 * 60 * 60 * 1000) };
    }

    candidates = await prisma.rpa_cv.findMany({
      where,
      orderBy: { id: 'desc' },
      // No cap — every filter-matching candidate is returned. No Cohere/AI cost
      // on this path (no keyword = no reranking), so the only tradeoff is a
      // larger HTTP payload on a very broad/no-filter search.
    });

    // No correlated-join equivalent in Prisma's fluent API for this path — batch
    // lookup the most recent 'shortlisted' and 'rejected' row per candidate and attach both.
    if (candidates.length > 0) {
      // No status filter: every shortlist row is a candidate for provenance.
      // This used to select `in: ['shortlisted','rejected']` and bucket on
      // `=== 'shortlisted'`, so once closure began writing terminal values here
      // (2026-08-26) a hired candidate matched NEITHER arm and lost their
      // "Shortlisted by / on" attribution entirely — the recruiter's credit
      // disappeared at the moment their candidate was hired. The split below is
      // now "rejected vs everything else", which is what was always meant.
      const statusRows = await prisma.rpa_shortlisted_candidates.findMany({
        where: { cv_id: { in: candidates.map((c) => c.id) } },
        orderBy: { shortlisted_at: 'desc' },
        select: { cv_id: true, pipeline_status: true, shortlisted_by: true, shortlisted_at: true },
      });
      const latestShortlistByCv = new Map();
      const latestRejectByCv = new Map();
      for (const row of statusRows) {
        const key = row.cv_id.toString();
        const target = row.pipeline_status === 'rejected' ? latestRejectByCv : latestShortlistByCv;
        if (!target.has(key)) target.set(key, row); // orderBy desc → first hit is most recent
      }
      candidates = candidates.map((c) => {
        const key = c.id.toString();
        const shortlistHit = latestShortlistByCv.get(key);
        const rejectHit = latestRejectByCv.get(key);
        return {
          ...c,
          ...(shortlistHit ? { shortlisted_by: shortlistHit.shortlisted_by, shortlisted_at: shortlistHit.shortlisted_at } : {}),
          ...(rejectHit ? { rejected_by: rejectHit.shortlisted_by, rejected_at: rejectHit.shortlisted_at } : {}),
        };
      });
    }
  }

  if (candidates.length === 0) {
    return { candidates: [], summary: { total: 0, shown: 0, summaryText: '0 matched', degraded: keywordDegraded, degradedReason: keywordDegradedReason } };
  }

  // 3) Pre-Score Candidates against Advanced Filters
  const preScored = candidates.map((c) => {
    const eduScores = parseEduScores(c);
    const maxTenure = parseMaxTenureYears(c.employment_history);

    const exp = parseFloat(c.TotalExperienceYears) || 0;
    const ctc = parseFloat(c.ExpectedCTC_LPA) || parseFloat(c.CTC_LPA) || 0;
    const notice = parseFloat(c.NoticePeriod) || 0;

    const scores = [];
    const breakdown = {};

    // A. Skill Match - coverage across searched terms, checking the candidate's
    // declared skills, resume technical terms, AND resume full text.
    let baselineSkillScore = 4;
    let keywordMatch = null;
    if (fKeyword) {
      keywordMatch = matchKeywordTerms(keywordTerms, c);
      baselineSkillScore = coverageSkillScore(keywordMatch);
      scores.push(baselineSkillScore);
      breakdown.skillMatch = { pts: baselineSkillScore, max: 10, label: 'Skill Match' };
    }

    // B. Designation Match
    if (fDesignation) {
      const haystack = [String(c.Top5KeySkills || ''), String(c.MetaData || ''), String(c.CurrentCompany || '')]
        .join(' ')
        .toLowerCase();
      const words = fDesignation.split(/[\s,]+/).filter((w) => w.length > 2);
      const hits = words.filter((w) => haystack.includes(w)).length;
      const pct = words.length > 0 ? hits / words.length : 0;
      const pts = pct >= 0.7 ? 10 : pct >= 0.4 ? 5 : 0;
      scores.push(pts);
      breakdown.designationMatch = { pts, max: 10, label: 'Designation Match' };
    }

    // C. Education Match
    if (fEducation) {
      const requiredCategories = fEducation
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean);
      const candidateCategories = getCandidateEducationCategories(c);

      let pts = 2;
      const matches = requiredCategories.some((cat) => candidateCategories.includes(cat));
      if (matches) {
        pts = 10;
      }
      scores.push(pts);
      breakdown.educationMatch = { pts, max: 10, label: 'Education Match' };
    }

    // D. Experience Fit
    if (fExpMin !== null || fExpMax !== null) {
      const pts = (fExpMin === null || exp >= fExpMin) && (fExpMax === null || exp <= fExpMax) ? 10 : 0;
      scores.push(pts);
      breakdown.experienceFit = { pts, max: 10, label: 'Experience Fit' };
    }

    // E. CTC Fit
    if (fCtcMin !== null || fCtcMax !== null) {
      const pts = (fCtcMin === null || ctc >= fCtcMin) && (fCtcMax === null || ctc <= fCtcMax) ? 10 : 0;
      scores.push(pts);
      breakdown.ctcFit = { pts, max: 10, label: 'CTC Fit' };
    }

    // F. Job Stability
    if (maxTenure > 0) {
      const goodThreshold = Math.max(exp - 2, 0);
      let pts = 4;
      if (goodThreshold > 0) {
        if (maxTenure >= goodThreshold) pts = 10;
        else if (maxTenure >= goodThreshold * 0.6) pts = 8;
        else if (maxTenure >= goodThreshold * 0.3) pts = 6;
        else if (maxTenure >= 0.67) pts = 4;
        else pts = 2;
      }
      scores.push(pts);
      breakdown.jobStability = { pts, max: 10, label: 'Job Stability' };
    }

    // G. Notice Period
    if (fNoticePeriod !== null) {
      const noticeVal = parseFloat(c.NoticePeriod);
      const pts = isNaN(noticeVal) || noticeVal <= fNoticePeriod ? 10 : 0;
      scores.push(pts);
      breakdown.noticePeriodFit = { pts, max: 10, label: 'Notice Period Fit' };
    }

    const avgScore = scores.length > 0 ? parseFloat((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1)) : 6.0;
    const scorePct = Math.round(avgScore * 10);

    return {
      c,
      eduScores,
      maxTenure,
      avgScore,
      scorePct,
      scores,
      breakdown,
      baselineSkillScore,
      keywordMatch
    };
  });

  // Filter and sort top 10 for Gemini processing
  const top10 = preScored
    .filter((item) => {
      if (item.avgScore < 5) return false;
      if (fKeyword) {
        return item.baselineSkillScore >= 3;
      }
      return true;
    })
    .sort((a, b) => b.scorePct - a.scorePct)
    .slice(0, 10);

  const candidatesToAnalyze = top10.length > 0
    ? top10.map(item => item.c)
    : preScored.sort((a, b) => b.scorePct - a.scorePct).slice(0, 5).map(item => item.c);

  const searchContext = {
    keyword: fKeyword,
    designation: fDesignation,
    education: fEducation,
    expMin: fExpMin,
    expMax: fExpMax,
    ctcMin: fCtcMin,
    ctcMax: fCtcMax,
    noticePeriod: fNoticePeriod,
    location: fLocation,
  };

  // 4) Build insightsMap from database cached insights first, backfill missing ones
  const insightsMap = {};
  const missingInsightsCandidates = [];

  for (const c of candidatesToAnalyze) {
    if (c.ai_profile_insights) {
      let insightsObj = c.ai_profile_insights;
      if (typeof insightsObj === 'string') {
        try {
          insightsObj = JSON.parse(insightsObj);
        } catch (e) {
          logger.warn('Failed to parse cached ai_profile_insights string', { error: e.message });
        }
      }
      if (insightsObj && (insightsObj.profile || insightsObj.summary)) {
        insightsMap[String(c.id)] = {
          skillMatchScore: insightsObj.skillMatchScore ?? 5,
          skillMatchReason: insightsObj.skillMatchReason ?? 'Cached insights loaded',
          profile: insightsObj.profile ?? insightsObj
        };
        continue;
      }
    }
    missingInsightsCandidates.push(c);
  }

  if (missingInsightsCandidates.length > 0) {
    logger.info(`Requesting batch Gemini insights for ${missingInsightsCandidates.length} keyword candidates missing cached insights...`);
    try {
      const enrichedInsights = await generateProfileInsights(searchContext, missingInsightsCandidates);
      for (const c of enrichedInsights) {
        if (c.id != null) {
          insightsMap[String(c.id)] = c;
          
          // Save back-filled insights to DB in background
          prisma.rpa_cv.update({
            where: { id: BigInt(c.id) },
            data: { ai_profile_insights: c }
          }).catch(err => {
            logger.error(`Failed to save back-filled AI insights for candidate ${c.id}: ${err.message}`);
          });
        }
      }
    } catch (err) {
      logger.error('Failed to run batch Gemini insights:', { error: err.message });
      throw err;
    }
  }

  // 5) Calculate Final Scored Profiles (merging insights)
  const scoredCandidates = preScored.map((item) => {
    const c = item.c;
    const candidateIdStr = c.id.toString();
    const insights = insightsMap[candidateIdStr] || {};
    const skillMatchReason = insights.skillMatchReason || 'Grounded keyword evaluation';

    // Recalculate skill match score with keywords matching
    const scores = [...item.scores];
    const breakdown = { ...item.breakdown };

    if (fKeyword) {
      // Literal term coverage (skills + resume technical terms + resume text) is
      // authoritative for the keyword tab, so ranking/filtering reflect what the
      // recruiter actually typed rather than semantic similarity.
      const coverageScore = item.baselineSkillScore;
      const match = item.keywordMatch;
      const reason = match && match.total > 0
        ? `Matched ${match.matchedCount}/${match.total} searched skill(s)${insights.skillMatchReason ? ` · ${insights.skillMatchReason}` : ''}`
        : skillMatchReason;

      scores[0] = coverageScore;
      breakdown.skillMatch = {
        pts: coverageScore,
        max: 10,
        label: 'Skill Match',
        reason,
        matched: match ? match.matchedCount : 0,
        totalTerms: match ? match.total : 0,
      };
    }

    const avgScore = scores.length > 0 ? parseFloat((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1)) : 6.0;
    const scorePct = Math.round(avgScore * 10);

    const { stars, label: starLabel } = mapStars(avgScore);

    const educationContext = {
      candidate_graduation_degree: c.graduationdegree || null,
      candidate_graduation_specialization: c.graduationspecialization || null,
      candidate_pg_degree: c.postgraduationdegree || null,
      candidate_pg_specialization: c.postgraduationspecialization || null,
    };

    // Display-only: cross-reference the searched skill(s) against the candidate's
    // declared skills + resume signals (same treatment as the JD tab). Only when a
    // searched term is present; pure filter-only searches keep the generic signals strip.
    const searchedSkillsStr = [fKeyword, fDesignation].filter(Boolean).join(', ');
    const jdSkillSignals = searchedSkillsStr
      ? buildJdSkillSignals(c, searchedSkillsStr, '')
      : undefined;

    // Never ship the (potentially large) resume body to the client — it is used
    // only for server-side matching.
    const { resume_full_text: _omitResumeText, ...cPublic } = c;
    return {
      ...cPublic,
      id: Number(c.id),
      educationContext,
      shortlisted_status: c.FinalStatus === 'Stage 0 - Resume Shortlisted' ? c.FinalStatus : null,
      ...(jdSkillSignals ? { jdSkillSignals } : {}),
      profile: resolveProfile(insights, c),
      relevanceScore: {
        scorePct,
        stars,
        label: starLabel,
        avgScore,
        filtersApplied: scores.length,
        breakdown,
        mode: 'keyword',
        evidence: item.keywordMatch ? item.keywordMatch.evidenceScore : 0,
      },
    };
  });

  // L01: every card carries its activity status ("Active", "Pending response" …).
  const activeFirst = parseActiveFirst(filters.activeFirst);
  const activity = await activityForSearch();
  for (const card of scoredCandidates) card.activity = activity.of(card);

  // Filter out avgScore < 5. When a keyword is present, require at least one typed
  // term to literally match (skill coverage score >= 5), so candidates who don't
  // contain the searched skill(s) are dropped rather than passing through.
  const filtered = scoredCandidates
    .filter((c) => {
      if (c.relevanceScore.avgScore < 5) return false;
      if (fKeyword) {
        const skillPts = c.relevanceScore.breakdown.skillMatch?.pts ?? 0;
        return skillPts >= 5;
      }
      return true;
    })
    // Rank by overall score, then break ties by evidence strength (declared
    // key-skills first, then resume term frequency) so a stronger-evidenced
    // candidate never sits below an equal-coverage but weaker one. With
    // "Active candidates first" (L01) the activity status comes first, and
    // among Active candidates with equal scores the quicker responder.
    .sort((a, b) => {
      const byActivity = activeFirst ? compareActivity(a.activity, b.activity) : 0;
      if (byActivity !== 0) return byActivity;
      const byScore = b.relevanceScore.scorePct - a.relevanceScore.scorePct;
      if (byScore !== 0) return byScore;
      const bySpeed = activeFirst ? compareResponseSpeed(a.activity, b.activity) : 0;
      if (bySpeed !== 0) return bySpeed;
      return (b.relevanceScore.evidence || 0) - (a.relevanceScore.evidence || 0);
    });

  // Chip buckets follow the star thresholds, as in screeningV2 (N35): a
  // 4-star card used to count as "Moderate" here (avg 7.0-7.4).
  const high = filtered.filter((c) => c.relevanceScore.stars >= 4).length;
  const medium = filtered.filter((c) => c.relevanceScore.stars === 3).length;
  const low = filtered.length - high - medium;

  const scoreFilteredOut = scoredCandidates.length - filtered.length;

  const summary = {
    total: candidates.length,
    shown: filtered.length,
    scoreFilteredOut,
    high,
    medium,
    low,
    summaryText: `${filtered.length} matched (${scoreFilteredOut} hidden by low score) · ★★★★ ${high} strong · ★★★ ${medium} moderate · ★ ${low} weak`,
    activeFirst,
    activeWindowDays: activity.windowDays,
    activityCounts: countActivity(filtered),
    activityText: activitySummaryText(countActivity(filtered)),
    degraded: keywordDegraded,
    degradedReason: keywordDegradedReason,
  };

  return {
    // The keyword tab is the whole-DB skill search doc 02 §1.1 calls
    // non-negotiable, so stage history matters most here: results are not
    // scoped to an MRF, and "where did this person get to last time?" is the
    // question a recruiter is actually asking.
    candidates: await attachStageHistory(filtered),
    summary,
  };
}

/**
 * Helper: Re-sync vector embeddings after status changes, and after a
 * candidate edit that changes a searchable field (N29, candidate.service.js).
 * Never throws.
 */
export async function refreshCandidateVector(candidateId) {
  try {
    const candidate = await prisma.rpa_cv.findUnique({
      where: { id: BigInt(candidateId) },
    });
    if (!candidate) return;

    const parsedData = {
      Name: candidate.Name,
      EmailID: candidate.EmailID,
      ContactNumber: candidate.ContactNumber,
      Gender: candidate.Gender,
      TotalExperienceYears: candidate.TotalExperienceYears,
      LastCompanyExperienceYears: candidate.LastCompanyExperienceYears,
      CurrentLocation: candidate.CurrentLocation,
      CTC_LPA: candidate.CTC_LPA,
      ExpectedCTC_LPA: candidate.ExpectedCTC_LPA,
      NoticePeriod: candidate.NoticePeriod,
      Top5KeySkills: candidate.Top5KeySkills ? candidate.Top5KeySkills.split(',').map((s) => s.trim()) : [],
      CurrentCompany: candidate.CurrentCompany,
      EnglishCommunicationRating: candidate.EnglishCommunicationRating,
      HighestQualification: candidate.HighestQualification,
      JobSource: candidate.JobSource,
      LinkedInProfile: candidate.LinkedInProfile,
      PreferredShift: candidate.PreferredShift,
      ReasonForJobChange: candidate.ReasonForJobChange,
      WillingToTakeOnlineTest: candidate.WillingToTakeOnlineTest,
      HasLaptopForInitialDays: candidate.HasLaptopForInitialDays,
      vendorName: candidate.vendorName,
      VendorEmail: candidate.VendorEmail,
      a10th: candidate.a10th,
      a12th: candidate.a12th,
      graduation: candidate.graduation,
      postGraduation: candidate.postGraduation,
      graduationdegree: candidate.graduationdegree,
      graduationspecialization: candidate.graduationspecialization,
      postgraduationdegree: candidate.postgraduationdegree,
      postgraduationspecialization: candidate.postgraduationspecialization,
      MetaData: candidate.MetaData,
      EmploymentHistory: candidate.employment_history,
      FinalStatus: candidate.FinalStatus,
    };

    await saveCandidateVector(candidate.id, parsedData);
    logger.info(`Vector embeddings updated successfully for candidate ID ${candidateId}`);
  } catch (err) {
    logger.error(`Failed to refresh vector embeddings for candidate ID ${candidateId}:`, {
      error: err.message,
    });
  }
}

/** Most candidates Search Candidate's "Add to JD" takes per request (N21, R8). */
export const MAX_ADD_TO_JD_BATCH = 50;

/**
 * Shortlist (and pipeline-enter) candidates for one MRF, or for no MRF from a
 * keyword search. Used by both Screening tabs and Search Candidate's "Add to
 * JD" (N21).
 *
 * Per candidate, in this order (N21 hardening): the shortlist row is written
 * under a per-(candidate, MRF) lock, then the pipeline journey is created, then
 * the candidate is tagged to the JD, and only then is the email sent. If the
 * journey cannot be created the shortlist row is put back and nothing is sent,
 * so nobody is emailed without appearing on the pipeline. One candidate's
 * failure is reported in failed_candidates and never stops the rest.
 *
 * Name and email always come from the candidate record, not the request, and
 * the role name from the MRF, so a stale screen cannot email an old address.
 *
 * POST /api/screening/shortlist
 */
export async function shortlistCandidates(candidates, mrfId, roleName, user, options = {}) {
  // source: where the shortlist came from — 'jd' / 'keyword' (Screening tabs)
  // or 'search_candidate' (Search Candidate → Add to JD, N21). It sets the
  // candidate's tag source and the Add to JD batch limit.
  const { sendEmail = true, emailOverride = null, source = null } = options;
  let emailsSent = 0;
  let shortlistedCount = 0;
  let skippedCount = 0;
  // Who was not shortlisted and why, by name (N21). Skipped candidates get no
  // shortlist row and no email.
  const skippedCandidates = [];
  // Who could not be added because something went wrong (N21, R1/R2).
  const failedCandidates = [];
  const emailFailures = [];
  const pipelineEntries = [];

  // Ticks on Search Candidate survive paging, so a selection can grow out of
  // sight; one request is processed serially within the client's timeout (R8).
  if (source === 'search_candidate' && candidates.length > MAX_ADD_TO_JD_BATCH) {
    throw new AppError(`Add up to ${MAX_ADD_TO_JD_BATCH} candidates at a time (${candidates.length} selected).`, 400);
  }

  // A keyword search is not tied to an MRF role. mrf_id is a nullable FK to
  // rpa_mrf, so for keyword (mrfId <= 0) we must store NULL — inserting 0 (no
  // such MRF) violates the rpa_shortlisted_candidates_mrf_id_fkey constraint.
  const mrfRef = mrfId > 0 ? BigInt(mrfId) : null;
  const searchType = mrfId > 0 ? 'jd' : 'keyword';

  // Only an approved, open MRF takes new candidates (N20, N21 R6): the same
  // test as the JD picker list, enforced here because the API must not rely
  // on the screen hiding the others.
  if (mrfRef) {
    const mrf = await prisma.rpa_mrf.findUnique({ where: { id: mrfRef }, select: MRF_OPEN_SELECT });
    const block = mrfCandidateBlock(mrf, mrfId);
    if (block) throw new AppError(block.message, block.status);
    // The MRF's own title, not the one the browser sent (R5).
    roleName = mrf.position_hiring_for || roleName;
  }

  // Every shortlist email carries the MRF's JD (U02: JD tab, keyword tab and
  // Search "Add to JD"). U02c: the About AAPNA text is part of the Shortlist
  // template itself, edited in Email Management, so nothing is added here.
  const stageLabels = await stageLabelMap();
  const tagSource = tagSourceForShortlist(source);

  // 1) Fetch template — skipped when the recruiter's edited draft (emailOverride)
  // fully replaces it, or when the email is being skipped entirely.
  let template = null;
  if (sendEmail && !emailOverride) {
    template = await prisma.rpa_email_templates.findFirst({
      where: {
        category: 'shortlist',
        is_active: true,
      },
    });
    if (!template) {
      throw new AppError('Shortlist email template not found.', 500);
    }
  }
  // U02b: the template's "Attach the JD" switch holds for an edited draft too,
  // so the row is read for the flag alone when its text was replaced.
  const jdTemplate = template || (sendEmail && mrfRef
    ? await prisma.rpa_email_templates.findFirst({ where: { category: 'shortlist', is_active: true }, select: { id: true } })
    : null);
  const jd = sendEmail && mrfRef && (await jdWantedForTemplate(jdTemplate, STAGE_KEYS.SHORTLIST))
    ? await getMrfJdAttachment(mrfRef)
    : null;

  // Name and email from the candidate record (R4): the request only names who.
  const requestedIds = candidates.map((c) => parseCandidateId(c?.id)).filter(Boolean);
  const records = requestedIds.length
    ? await prisma.rpa_cv.findMany({ where: { id: { in: requestedIds } }, select: { id: true, Name: true, EmailID: true } })
    : [];
  const recordById = new Map(records.map((r) => [String(r.id), r]));

  // 2) Loop over candidates
  try {
  for (const input of candidates) {
    const candidateId = parseCandidateId(input?.id);
    const record = candidateId ? recordById.get(String(candidateId)) : null;
    if (!record) {
      failedCandidates.push({
        cv_id: candidateId ? Number(candidateId) : null,
        name: input?.Name || 'Candidate',
        reason: 'not_found',
        message: 'Candidate record not found (it may have been deleted or merged).',
      });
      continue;
    }
    const c = { id: candidateId, Name: record.Name || 'Candidate', EmailID: record.EmailID || '' };

    try {
    // Re-application cool-off (N21). createPipelineJourney refuses a new
    // journey within the window, but that refusal came AFTER the shortlist row
    // and the email, so a cooled-off candidate was emailed with no journey to
    // show for it. Checked first now: no row, no email, and the reason is named.
    const priorRejection = await findRecentRejection(candidateId);

    // Check-then-write under a per-(candidate, MRF) transaction lock, so two
    // recruiters adding the same person at once write one row (R3).
    const claim = await prisma.$transaction(async (tx) => {
      const lockKey = `shortlist:${candidateId}:${mrfRef ?? 'none'}`;
      await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext(${lockKey}))) l`;
      const exists = await tx.rpa_shortlisted_candidates.findFirst({
        where: {
          cv_id: candidateId,
          mrf_id: mrfRef,
        },
        orderBy: { id: 'asc' },
      });

      if (exists?.pipeline_status === 'shortlisted') {
        return { skip: { reason: 'already_shortlisted', message: mrfRef ? 'Already shortlisted for this MRF.' : 'Already shortlisted.' }, tag: true };
      }
      if (exists?.pipeline_status === SHORTLIST_STATUSES.MOVED) {
        // L02: the candidate was moved from this JD to another. Its record is
        // closed but kept; a new shortlist would reuse that closed journey.
        return {
          skip: { reason: 'moved_away', message: 'Moved from this JD to another one. Reopen the old record on the Pipeline board instead.' },
          tag: true,
        };
      }
      if (exists && exists.pipeline_status !== 'rejected') {
        // Candidate has progressed beyond shortlisting (on_hold, hired, joined,
        // selected, etc. — set from the separate Candidate Pipeline page).
        // Re-shortlisting from a Screening search must never regress that stage.
        return { skip: { reason: 'in_pipeline', message: `Already in the pipeline for this MRF (${String(exists.pipeline_status).replace(/_/g, ' ')}).` }, tag: true };
      }
      if (priorRejection) {
        return { skip: { reason: 'cool_off', message: coolOffMessage(priorRejection, stageLabels) }, tag: false };
      }

      if (exists) {
        // exists.pipeline_status === 'rejected' — undo the reject. Reset fields
        // mirror what a fresh create() would implicitly get from schema defaults,
        // so a stale prior rejection/email doesn't misrepresent this new shortlist.
        const shortlist = await tx.rpa_shortlisted_candidates.update({
          where: { id: exists.id },
          data: {
            candidate_name: c.Name,
            candidate_email: c.EmailID,
            position_applied: roleName,
            shortlisted_by: user.username || 'recruiter',
            shortlisted_at: new Date(),
            pipeline_status: 'shortlisted',
            recruiter_notes: null,
            email_sent: false,
            email_sent_at: null,
            email_subject: null,
            email_body_snapshot: null,
            modified_at: new Date(),
          },
        });
        return { shortlist, previous: exists };
      }
      const shortlist = await tx.rpa_shortlisted_candidates.create({
        data: {
          cv_id: candidateId,
          mrf_id: mrfRef,
          candidate_name: c.Name,
          candidate_email: c.EmailID,
          position_applied: roleName,
          shortlisted_by: user.username || 'recruiter',
          shortlisted_at: new Date(),
          pipeline_status: 'shortlisted',
        },
      });
      return { shortlist, previous: null };
    });

    if (claim.skip) {
      logger.info(`Candidate ${c.Name} not shortlisted for MRF ${mrfId}: ${claim.skip.reason}.`);
      skippedCount++;
      skippedCandidates.push({ cv_id: Number(candidateId), name: c.Name, ...claim.skip });
      // Already linked to this JD, so it is tagged too (idempotent; R9).
      if (claim.tag && mrfRef) {
        await tagCandidatesSafe({ cvIds: [candidateId], mrfId: mrfRef, source: tagSource, actor: user }, { clearCache: false });
      }
      continue;
    }
    const { shortlist } = claim;

    // Phase 3 Module 1: shortlisting IS Stage 0 approval — create (or reuse)
    // the candidate-per-MRF pipeline journey so it appears on the Tracker.
    // It must exist before anything is sent (R2): when it cannot be created
    // the shortlist row is put back and the candidate is reported as failed.
    let journey;
    try {
      // Vendor attribution is deliberately not passed: createPipelineJourney
      // resolves it from the candidate's live 90-day lock, so a candidate whose
      // vendor lock lapsed years ago is not re-attributed here (M6).
      journey = await createPipelineJourney({
        cvId: candidateId,
        mrfId: mrfRef,
        shortlistId: shortlist.id,
        source: 'screening_shortlist',
        // Who shortlisted: stamped on the journey's first event and stage row.
        actedBy: user?.id || null,
      });
    } catch (err) {
      logger.error(`Pipeline journey creation failed for shortlist ${shortlist.id}: ${err.message}`);
      await revertShortlistClaim(claim);
      failedCandidates.push({
        cv_id: Number(candidateId),
        name: c.Name,
        reason: 'pipeline_failed',
        message: `Could not be added to the pipeline, so no email was sent: ${err.message}`,
      });
      continue;
    }
    shortlistedCount++;
    pipelineEntries.push({ cv_id: Number(candidateId), pipeline_id: journey.id });

    if (mrfRef) {
      await tagCandidatesSafe({ cvIds: [candidateId], mrfId: mrfRef, source: tagSource, actor: user }, { clearCache: false });
    }

    // "Stage 0 - Resume Shortlisted" is the candidate-wide status; it must not
    // overwrite a later stage reached on another JD (R7).
    if (!(await hasOpenJourneyPastStageZero(candidateId, journey.id))) {
      await prisma.rpa_cv.update({
        where: { id: candidateId },
        data: {
          FinalStatus: 'Stage 0 - Resume Shortlisted',
          modifiedAt: new Date(),
        },
      });
    }

    // The email goes only after the journey exists (R2). The recruiter can
    // opt out for the whole batch.
    if (sendEmail) {
      const outcome = await sendShortlistEmail({
        c, candidateId, shortlist, mrfRef, searchType, roleName, template, emailOverride, jd,
      });
      if (outcome.sent) emailsSent++;
      else emailFailures.push(outcome.failure);
    }

    // Refresh embeddings asynchronously
    refreshCandidateVector(c.id);
    } catch (err) {
      // One candidate's failure never stops the rest of the batch (R1).
      logger.error(`Shortlist failed for candidate ${candidateId} (MRF ${mrfId}): ${err.message}`, { stack: err.stack });
      failedCandidates.push({
        cv_id: Number(candidateId),
        name: c.Name,
        reason: 'error',
        message: 'Something went wrong while adding this candidate. Please try again.',
      });
    }
  }
  } finally {
    // Invalidate Redis caches for MRF roles, whatever happened above.
    await clearScreeningRoleCache();
  }

  return {
    success: true,
    shortlisted: shortlistedCount,
    skipped: skippedCount,
    skipped_candidates: skippedCandidates,
    failed: failedCandidates.length,
    failed_candidates: failedCandidates,
    emails_sent: emailsSent,
    email_failures: emailFailures,
    pipeline_entries: pipelineEntries,
  };
}

/** A positive candidate id as BigInt, or null for anything else. */
function parseCandidateId(value) {
  if (value === null || value === undefined) return null;
  const str = String(value).trim();
  return /^\d+$/.test(str) && /[1-9]/.test(str) ? BigInt(str) : null;
}

/**
 * Undo a shortlist claim whose pipeline journey could not be created (R2):
 * a new row is deleted, a re-shortlisted rejected row gets its old values
 * back. Never throws; a failure is logged.
 */
async function revertShortlistClaim({ shortlist, previous }) {
  try {
    if (!previous) {
      await prisma.rpa_shortlisted_candidates.delete({ where: { id: shortlist.id } });
      return;
    }
    // eslint-disable-next-line no-unused-vars
    const { id, cv_id, mrf_id, created_at, ...restore } = previous;
    await prisma.rpa_shortlisted_candidates.update({ where: { id }, data: restore });
  } catch (err) {
    logger.error(`Could not put back shortlist ${shortlist.id} after a failed journey: ${err.message}`);
  }
}

/**
 * Whether the candidate has another open journey already past the first stage,
 * in which case the candidate-wide FinalStatus says more than "Stage 0" (R7).
 */
async function hasOpenJourneyPastStageZero(cvId, exceptPipelineId) {
  const other = await prisma.rpa_candidate_pipeline.findFirst({
    where: {
      cv_id: BigInt(cvId),
      id: { not: BigInt(exceptPipelineId) },
      final_outcome: null,
      current_stage_key: { not: STAGE_KEYS.ZEKO_HR },
    },
    select: { id: true },
  });
  return Boolean(other);
}

/**
 * Send one candidate's shortlist email, log it (rpa_email_messages + open
 * tracking) and stamp the shortlist row. Used by shortlistCandidates and by
 * Change JD's optional corrected email (G3). Never throws.
 *
 * @param {object} p
 * @param {{ Name: string, EmailID: string }} p.c                  the candidate, from the record
 * @param {bigint} p.candidateId
 * @param {{ id: number }} p.shortlist                               the row the email belongs to
 * @param {bigint|null} p.mrfRef                                     the JD, or null for a keyword shortlist
 * @param {'jd'|'keyword'} p.searchType                              picks the intro paragraph
 * @param {string} p.roleName
 * @param {object|null} p.template                                   the active 'shortlist' template (unless emailOverride)
 * @param {{ subject?: string, body?: string }|null} [p.emailOverride]
 * @param {object|null} [p.jd]                                       getMrfJdAttachment result: attached, or linked
 * @param {string} [p.leadHtml]                                      a paragraph before the intro (Change JD's correction note)
 * @returns {Promise<{ sent: true } | { sent: false, failure: { name: string, email: string, reason: string } }>}
 */
export async function sendShortlistEmail({
  c, candidateId, shortlist, mrfRef, searchType, roleName, template, emailOverride = null,
  jd = null, leadHtml = '',
}) {
  // Resolve recipients (prod -> candidate, cc internal; non-prod -> internal test inbox)
  const { to: toEmail, cc: ccEmail } = resolveRecipients('shortlistCc', c.EmailID);
  if (!toEmail) {
    return {
      sent: false,
      failure: { name: c.Name || 'Candidate', email: c.EmailID || '', reason: describeEmailError('No valid recipients') },
    };
  }

  // Build the search-type-specific intro paragraph (JD vs keyword), injected
  // into the branded template via the {role_paragraph} placeholder since
  // compileTemplate cannot branch on its own. INTRO_SLOT_ATTR marks it so the
  // JD card goes right under it (mirrored in DecisionEmailModal.jsx).
  const roleParagraph = leadHtml + (
    searchType === 'jd'
      ? `<p ${INTRO_SLOT_ATTR}="1">Thank you for your interest in opportunities with AAPNA Infotech. After reviewing your profile, we are pleased to inform you that you have been shortlisted for the position of <strong>${roleName}</strong> at AAPNA Infotech. Please note that this role is a <strong>Work from Home (WFH)</strong> opportunity.</p>`
      : `<p ${INTRO_SLOT_ATTR}="1">Thank you for your interest in opportunities with AAPNA Infotech. After reviewing your profile in our talent database, we are pleased to inform you that your profile has been shortlisted for a suitable position at AAPNA Infotech. Please note that this opportunity is a <strong>Work from Home (WFH)</strong> role.</p>`);

  // Replace placeholders. When the recruiter edited the draft (emailOverride),
  // it takes the place of the DB template as the compile base — placeholder
  // tokens left in the edited text (e.g. {{candidate_name}}) still resolve
  // per-candidate below, so one edited draft works correctly across a batch.
  const baseSubject = emailOverride?.subject ?? template.subject;
  const baseBody = emailOverride?.body ?? template.body_html;
  const { subject, html: compiledHtml } = compileTemplate(baseSubject, baseBody, {
    candidate_name: c.Name || 'Candidate',
    position: roleName,
    role_paragraph: roleParagraph,
  });
  // U02: the JD card when the JD cannot be attached, with a link anyone can
  // open, and N22: a candidate with no valid phone is asked to confirm it.
  // Both go right under the intro; U02b: the JD card goes at the template's
  // {{jd_link}} instead when it has one (removed when no card goes). All of it
  // stays inside the card. U02c: About AAPNA is in the template's own text.
  const phoneLink = await requestPhoneIfMissing(candidateId);
  const jdLink = jd && !jd.attachment ? await getMrfJdCandidateLink(mrfRef, jd) : null;
  const jdCard = jdLink ? jdLinkHtml(jdLink.href) : '';
  const phoneHtml = phoneLink ? phoneConfirmHtml(phoneLink) : '';
  const bodyHtml = hasJdLinkSlot(compiledHtml)
    ? insertAfterIntro(placeJdLink(compiledHtml, jdCard), phoneHtml)
    : insertAfterIntro(compiledHtml, jdCard, phoneHtml);

  try {
    // Send from the authorized shared mailbox (MS_DEFAULT_SENDER_EMAIL).
    // Sending as the recruiter's personal mailbox is rejected by the tenant
    // AppOnly Application Access Policy with ErrorAccessDenied. sendGraphEmail
    // throws (with the Graph error body) on any non-ok response, so failures
    // surface in the logs below instead of being silently dropped.
    // Open-tracking token: pixel goes into the SENT html only — the stored
    // body_html stays clean so viewing the conversation modal can't count
    // as an "open".
    const trackingToken = uuidv4();

    const sendResult = await sendGraphEmail({
      sender: config.microsoft.defaultSender,
      to: toEmail,
      cc: ccEmail,
      subject,
      html: injectTrackingPixel(bodyHtml, trackingToken),
      attachments: jd?.attachment ? [jd.attachment] : [],
    });

    // Log mail message to db. Real Graph ids let inboundEmailSync correlate
    // candidate replies/bounces; the synthetic id is only a fallback when
    // the tenant blocks id capture (legacy sendMail path).
    const emailMsg = await prisma.rpa_email_messages.create({
      data: {
        graph_message_id: sendResult?.graphMessageId || null,
        conversation_id: sendResult?.conversationId || `shortlist-conv-${shortlist.id}`,
        internet_msg_id: sendResult?.internetMessageId || null,
        from_email: config.microsoft.defaultSender,
        to_emails: toEmail.split(','),
        subject,
        body_html: bodyHtml,
        direction: 'outbound',
        candidate_id: candidateId,
        mrf_id: mrfRef,
        shortlist_id: shortlist.id,
        has_attachments: Boolean(jd?.attachment),
        attachments_json: jd?.attachment ? [{ name: jd.attachment.name, size: jd.sizeBytes, kind: 'jd' }] : undefined,
        sent_at: new Date(),
      },
    });

    // Create tracking record
    await prisma.rpa_email_tracking.create({
      data: {
        message_id: emailMsg.id,
        tracking_token: trackingToken,
        delivered: true,
        delivered_at: new Date(),
      },
    });

    // Update shortlist flag
    await prisma.rpa_shortlisted_candidates.update({
      where: { id: shortlist.id },
      data: {
        email_sent: true,
        email_sent_at: new Date(),
        email_subject: subject,
        email_body_snapshot: bodyHtml,
      },
    });
    return { sent: true };
  } catch (err) {
    logger.error(`Failed to send shortlist email to ${toEmail}:`, { error: err.message });
    // Persist the failure so it is queryable after the HTTP response is gone.
    await logFailedEmail({
      emailType: 'shortlist',
      recipientEmail: c.EmailID,
      recipientName: c.Name,
      subject,
      referenceId: shortlist.id,
      err,
    });
    return {
      sent: false,
      failure: { name: c.Name || 'Candidate', email: c.EmailID || '', reason: describeEmailError(err) },
    };
  }
}

/** stage_key -> label, for messages. */
async function stageLabelMap() {
  const rows = await prisma.rpa_pipeline_stages.findMany({ select: { stage_key: true, label: true } });
  return new Map(rows.map((r) => [r.stage_key, r.label]));
}

/**
 * "Rejected on 02 Jul 2026 (Tech 1). Can be added again after 02 Jan 2027." (N21)
 * @param {{current_stage_key: string, modified_at: Date}} rejection
 * @param {Map<string,string>} labels
 */
function coolOffMessage(rejection, labels) {
  const rejectedOn = new Date(rejection.modified_at);
  const again = new Date(rejectedOn);
  again.setMonth(again.getMonth() + REAPPLICATION_COOLING_OFF_MONTHS);
  const stage = labels.get(rejection.current_stage_key) || rejection.current_stage_key;
  return `Rejected on ${fmtIstDate(rejectedOn)} (${stage}). Can be added again after ${fmtIstDate(again)}.`;
}

/**
 * N22: when the candidate has no valid mobile number, puts ContactNumber on
 * their missing-details list (so the public form asks for it) and returns the
 * form link for the shortlist email. Returns null when a valid number exists.
 * Never throws: a failure here must not stop the shortlist email.
 * @param {bigint} cvId
 * @returns {Promise<string|null>}
 */
async function requestPhoneIfMissing(cvId) {
  try {
    const cv = await prisma.rpa_cv.findUnique({
      where: { id: cvId },
      select: { ContactNumber: true, EmailID: true, missingData: true, cvMissingToken: true },
    });
    if (!cv || firstValidPhone(cv.ContactNumber) || !cv.EmailID) return null;
    let missing = {};
    try {
      missing = cv.missingData ? (typeof cv.missingData === 'string' ? JSON.parse(cv.missingData) : cv.missingData) : {};
    } catch {
      missing = {};
    }
    missing.ContactNumber = missing.ContactNumber || 'Null';
    const token = cv.cvMissingToken || Buffer.from(cv.EmailID).toString('base64');
    await prisma.rpa_cv.update({
      where: { id: cvId },
      data: { missingData: JSON.stringify(missing), cvMissingToken: token },
    });
    return `${config.cors.frontendUrl}/missing-jd-upload?token=${token}`;
  } catch (err) {
    logger.warn(`Could not add the phone request for candidate ${cvId}: ${err.message}`);
    return null;
  }
}

/**
 * POST /api/screening/reject
 *
 * Records a Reject decision straight from the Screening result list (candidates
 * here have not necessarily been shortlisted yet — they're raw search results).
 * Mirrors shortlistCandidates() structurally: same dedup-by-(cv_id, mrf_id) record
 * in rpa_shortlisted_candidates, same optional editable-email pattern, but with
 * pipeline_status 'rejected' and a mandatory reason stored in recruiter_notes.
 * If the candidate already has a record for this role (e.g. previously
 * shortlisted), that record is updated to 'rejected' rather than skipped.
 */
export async function rejectCandidates(candidates, mrfId, roleName, user, options = {}) {
  const { reason, sendEmail = true, emailOverride = null } = options;
  if (!reason) {
    throw new AppError('A rejection reason is required.', 400);
  }

  let emailsSent = 0;
  let rejectedCount = 0;
  const emailFailures = [];

  const mrfRef = mrfId > 0 ? BigInt(mrfId) : null;

  let template = null;
  if (sendEmail && !emailOverride) {
    template = await prisma.rpa_email_templates.findFirst({
      where: { category: 'rejection', is_active: true },
    });
    if (!template) {
      throw new AppError('Rejection email template not found.', 500);
    }
  }

  for (const c of candidates) {
    const candidateId = BigInt(c.id);

    const existing = await prisma.rpa_shortlisted_candidates.findFirst({
      where: { cv_id: candidateId, mrf_id: mrfRef },
    });

    let rejection;
    if (existing) {
      rejection = await prisma.rpa_shortlisted_candidates.update({
        where: { id: existing.id },
        data: {
          pipeline_status: 'rejected',
          recruiter_notes: reason,
          modified_at: new Date(),
          // Refresh who/when for THIS action — without this, a candidate who
          // was shortlisted then later rejected would keep showing the
          // original shortlister's name/date under "rejected by", since these
          // columns double as the generic "who/when the last decision was made"
          // fields for both shortlist and reject.
          shortlisted_by: user.username || 'recruiter',
          shortlisted_at: new Date(),
        },
      });
    } else {
      rejection = await prisma.rpa_shortlisted_candidates.create({
        data: {
          cv_id: candidateId,
          mrf_id: mrfRef,
          candidate_name: c.Name || 'Candidate',
          candidate_email: c.EmailID || '',
          position_applied: roleName,
          shortlisted_by: user.username || 'recruiter',
          shortlisted_at: new Date(),
          pipeline_status: 'rejected',
          recruiter_notes: reason,
        },
      });
    }
    rejectedCount++;

    await prisma.rpa_cv.update({
      where: { id: candidateId },
      data: {
        FinalStatus: 'Rejected',
        modifiedAt: new Date(),
      },
    });

    const { to: toEmail, cc: ccEmail } = resolveRecipients('rejection', c.EmailID);

    if (!sendEmail) {
      // Recruiter opted out — status/reason above are still recorded.
    } else if (!toEmail) {
      emailFailures.push({
        name: c.Name || 'Candidate',
        email: c.EmailID || '',
        reason: describeEmailError('No valid recipients'),
      });
    } else {
      const baseSubject = emailOverride?.subject ?? template.subject;
      const baseBody = emailOverride?.body ?? template.body_html;
      const { subject, html: bodyHtml } = compileTemplate(baseSubject, baseBody, {
        candidate_name: c.Name || 'Candidate',
        position: roleName || 'the role',
        job_title: roleName || 'the role',
      });

      try {
        const trackingToken = uuidv4();

        const sendResult = await sendGraphEmail({
          sender: config.microsoft.defaultSender,
          to: toEmail,
          cc: ccEmail,
          subject,
          html: injectTrackingPixel(bodyHtml, trackingToken),
        });

        emailsSent++;

        const emailMsg = await prisma.rpa_email_messages.create({
          data: {
            graph_message_id: sendResult?.graphMessageId || null,
            conversation_id: sendResult?.conversationId || `reject-conv-${rejection.id}`,
            internet_msg_id: sendResult?.internetMessageId || null,
            from_email: config.microsoft.defaultSender,
            to_emails: toEmail.split(','),
            subject,
            body_html: bodyHtml,
            direction: 'outbound',
            candidate_id: candidateId,
            mrf_id: mrfRef,
            shortlist_id: rejection.id,
            sent_at: new Date(),
          },
        });

        await prisma.rpa_email_tracking.create({
          data: {
            message_id: emailMsg.id,
            tracking_token: trackingToken,
            delivered: true,
            delivered_at: new Date(),
          },
        });

        await prisma.rpa_shortlisted_candidates.update({
          where: { id: rejection.id },
          data: {
            email_sent: true,
            email_sent_at: new Date(),
            email_subject: subject,
            email_body_snapshot: bodyHtml,
          },
        });
      } catch (err) {
        logger.error(`Failed to send rejection email to ${toEmail}:`, { error: err.message });
        emailFailures.push({
          name: c.Name || 'Candidate',
          email: c.EmailID || '',
          reason: describeEmailError(err),
        });
        await logFailedEmail({
          emailType: 'rejection',
          recipientEmail: c.EmailID,
          recipientName: c.Name,
          subject,
          referenceId: rejection.id,
          err,
        });
      }
    }

    refreshCandidateVector(c.id);
  }

  await clearScreeningRoleCache();

  return {
    success: true,
    rejected: rejectedCount,
    emails_sent: emailsSent,
    email_failures: emailFailures,
  };
}

/**
 * GET /api/screening/analytics/jobs
 *
 * Published jobs only — this list is what the "Schedule Zeko Interview" pickers
 * offer, and booking a candidate onto an unpublished Zeko job hands them a dead
 * link ("Unpublished Interview – Testing Mode"). It used to exclude only
 * archived jobs, so all 25 draft jobs were offered alongside the 30 published
 * ones (RT, 2026-08-25).
 *
 * Filtered on `status`, deliberately NOT on is_published: a job can be live via
 * either isPublished or isWorkflowPublished, and only `status` is derived from
 * both AND kept current by every sync — is_workflow_pub is set on create and
 * never updated, so 8 genuinely published jobs currently carry a stale `false`
 * there. `status = 'published'` already implies not-archived: syncZekoJobs()
 * derives it as a chain where archived wins over published.
 */
export async function getZekoJobs() {
  const jobs = await prisma.rpa_zeko_jobs.findMany({
    where: { status: 'published' },
    orderBy: { title: 'asc' },
  });
  return jobs;
}

/**
 * GET /api/screening/analytics/pipeline
 */
export async function getZekoPipeline({ range = null } = {}) {
  // L06: with a date range (Analytics), the Zeko tiles count invitations sent
  // in it (scores received in it, for "Zeko Score Received") and the shortlist
  // tiles count decisions made in it (shortlisted_at, which a rejection also
  // stamps). No range = All time; Candidate Screening never sends one.
  const [rangeFrom, rangeTo] = range ? [range.from, range.to] : [new Date('1970-01-01T00:00:00Z'), new Date('2999-01-01T00:00:00Z')];
  // Load pipeline candidates combined with shortlist name
  const rows = await prisma.$queryRaw`
    SELECT 
      p.id, p.candidate_id, p.zeko_job_id, p.pipeline_id, p.stage, p.status, 
      p.link_sent_at, p.completed_at, p.created_at, p.interview_start_at, 
      p.interview_end_at, p.cancelled_at, p.cancel_reason, p.candidate_email, 
      sc.candidate_name, j.title AS job_title 
    FROM rpa_zeko_candidate_pipeline p 
    JOIN rpa_shortlisted_candidates sc ON sc.id = p.candidate_id 
    JOIN rpa_zeko_jobs j ON j.zeko_id = p.zeko_job_id
    ORDER BY p.created_at DESC;
  `;

  // Compute stage counts (tiles)
  //
  // ⚠ THE STATUS VOCABULARY THIS APP ACTUALLY WRITES IS FOUR VALUES:
  //   'pending'   — assignCandidateToZekoJob() (:2452, :2470) and the schema default
  //   'sent'      — scheduleInterview() (:2633)
  //   'completed' — zeko.service.js:917, when a score syncs back
  //   'cancelled' — cancelInterview() (:2778)
  //
  // 'passed', 'failed' and 'in_progress' are NEVER WRITTEN by any code path.
  // There is no pass/fail threshold anywhere in the system — Zeko returns a
  // score, and the ATS records it without judging it. The `zeko_passed` tile was
  // therefore structurally 0 forever, and shipped that way while reading like a
  // real answer. The headline tile now shows zeko_completed under the honest
  // name "Zeko Score Received". The three unreachable aliases are kept only so
  // any future writer of those values is counted rather than silently dropped —
  // do not build a tile on one without first checking a writer exists.
  //
  // COUNT(DISTINCT candidate_id), not COUNT(*): this table is unique on
  // (candidate_id, zeko_job_id, stage), so a candidate who sits both the HR and
  // the functional round has TWO rows. Counting rows put these tiles in a
  // different unit ("invitations") from the four candidate-counting tiles beside
  // them in the same strip, which made the ratio between them meaningless.
  const stats = await prisma.$queryRaw`
    SELECT
      COUNT(DISTINCT candidate_id) FILTER (WHERE status IN ('sent','in_progress','completed','passed','failed') AND COALESCE(link_sent_at, created_at) >= ${rangeFrom} AND COALESCE(link_sent_at, created_at) < ${rangeTo}) AS zeko_sent,
      COUNT(DISTINCT candidate_id) FILTER (WHERE status IN ('in_progress')) AS zeko_in_progress,
      COUNT(DISTINCT candidate_id) FILTER (WHERE status IN ('completed','passed','failed') AND COALESCE(completed_at, created_at) >= ${rangeFrom} AND COALESCE(completed_at, created_at) < ${rangeTo}) AS zeko_completed,
      COUNT(DISTINCT candidate_id) FILTER (WHERE status IN ('passed')) AS zeko_passed,
      COUNT(DISTINCT candidate_id) FILTER (WHERE status IN ('failed')) AS zeko_failed,
      COUNT(DISTINCT candidate_id) FILTER (WHERE status IN ('cancelled')) AS zeko_cancelled
    FROM rpa_zeko_candidate_pipeline;
  `;

  const tileCounts = stats[0] || {
    zeko_sent: 0,
    zeko_in_progress: 0,
    zeko_completed: 0,
    zeko_passed: 0,
    zeko_failed: 0,
    zeko_cancelled: 0,
  };

  // Fetch all shortlisted candidates to display in the All Candidates tab and role stats in the Analytics tab
  const candidates = await prisma.rpa_shortlisted_candidates.findMany({
    where: range ? { shortlisted_at: { gte: range.from, lt: range.to } } : undefined,
    include: {
      mrf: true,
      rpa_zeko_candidate_pipeline: true,
      cv: true
    },
    orderBy: {
      shortlisted_at: 'desc'
    }
  });

  // Safe serialization for BigInt and decimal fields
  const serializedRows = rows.map((r) => ({
    ...r,
    id: Number(r.id),
    candidate_id: Number(r.candidate_id),
  }));

  const serializedCandidates = candidates.map((c) => ({
    ...c,
    id: Number(c.id),
    cv_id: c.cv_id ? Number(c.cv_id) : null,
    mrf_id: c.mrf_id ? Number(c.mrf_id) : null,
    mrf: c.mrf ? {
      ...c.mrf,
      id: Number(c.mrf.id)
    } : null,
    cv: c.cv ? {
      ...c.cv,
      id: Number(c.cv.id)
    } : null,
    // Add zeko status/stage fields for easy column rendering in frontend
    zeko_stage: c.rpa_zeko_candidate_pipeline[0]?.stage || '-',
    zeko_status: c.rpa_zeko_candidate_pipeline[0]?.status || '-',
  }));

  // Compute candidate status counts (shortlisted, rejected, on_hold,
  // future_prospect, closed, total)
  //
  // These columns MUST sum to `total`. Every value shortlistStatusFor() can
  // write needs a bucket, and a value without one lands in `total` and in NONE
  // of the others — the strip silently stops adding up, with no error and no
  // clue which column is short. That has happened twice: once with
  // future_prospect, and again on 2026-08-26 when setFinalOutcome began writing
  // the seven closure statuses into this column (audit §2.4 / §6a).
  //
  // So this is now a CLASSIFIER with a final else, not a set of independent
  // filters: the sum holds by construction, and a ninth status invented next
  // year lands in `closed` rather than vanishing. The five terminal closure
  // values deliberately roll into one column — the strip reports screening
  // progress, and nine columns would not help it do that. The distinct values
  // survive in the column itself for anything that needs them.
  //
  // Keep in lockstep with SHORTLIST_STATUSES (config/pipelineStages.js), the
  // roleStats memo in frontend/src/pages/Analytics.jsx, and groupByRole() in
  // backend/src/exports/screening.export.js.
  const candidateCounts = {
    shortlisted: 0, rejected: 0, on_hold: 0, future_prospect: 0, closed: 0,
    total: candidates.length,
  };
  for (const c of candidates) {
    const status = (c.pipeline_status || 'shortlisted').toLowerCase();
    if (status === 'shortlisted') candidateCounts.shortlisted += 1;
    else if (status === 'rejected') candidateCounts.rejected += 1;
    else if (status === 'on_hold' || status === 'on hold') candidateCounts.on_hold += 1;
    else if (status === 'future_prospect') candidateCounts.future_prospect += 1;
    else candidateCounts.closed += 1;
  }

  return {
    pipeline: serializedRows,
    candidates: serializedCandidates,
    tiles: {
      zeko_sent: Number(tileCounts.zeko_sent || 0),
      zeko_in_progress: Number(tileCounts.zeko_in_progress || 0),
      zeko_completed: Number(tileCounts.zeko_completed || 0),
      zeko_passed: Number(tileCounts.zeko_passed || 0),
      zeko_failed: Number(tileCounts.zeko_failed || 0),
      zeko_cancelled: Number(tileCounts.zeko_cancelled || 0),
      shortlisted: candidateCounts.shortlisted,
      rejected: candidateCounts.rejected,
      on_hold: candidateCounts.on_hold,
      future_prospect: candidateCounts.future_prospect,
      total: candidateCounts.total,
    },
    range: rangeForResponse(range),
  };
}

/**
 * POST /api/screening/analytics/assign
 *
 * `stage` distinguishes the HR screening round from the later functional
 * screening round. Both reuse the SAME Zeko job catalog — functional screening
 * is simply a second interview against the same job — which is why the table's
 * unique key is (candidate_id, zeko_job_id, stage): one row per round.
 * Defaults to 'hr' so existing Candidate Screening callers are unaffected.
 */
export async function assignCandidateToZekoJob(candidateId, zekoJobId, stage = ZEKO_ROUND_STAGES.HR) {
  const roundStage = normalizeZekoRoundStage(stage);

  const shortlist = await prisma.rpa_shortlisted_candidates.findUnique({
    where: { id: candidateId },
  });
  if (!shortlist) {
    throw new AppError('Shortlisted candidate not found.', 404);
  }

  // L02-C (decision 22 Oct 2026): a re-done Zeko round uses a DIFFERENT Zeko
  // job. Re-using the earlier attempt's job would overwrite its row (the
  // unique key is shortlist + job + round) and Zeko may refuse a second invite
  // for the same address on the same job.
  const journey = await prisma.rpa_candidate_pipeline.findFirst({
    where: { shortlist_id: candidateId, final_outcome: null },
    orderBy: { id: 'desc' },
    select: { id: true },
  });
  const boardKey = roundStage === ZEKO_ROUND_STAGES.FUNCTIONAL ? STAGE_KEYS.ZEKO_FUNCTIONAL : STAGE_KEYS.ZEKO_HR;
  const redoSince = journey ? await stageVisitStart(journey.id, boardKey) : null;
  if (redoSince) {
    const earlier = await prisma.rpa_zeko_candidate_pipeline.findUnique({
      where: { candidate_id_zeko_job_id_stage: { candidate_id: candidateId, zeko_job_id: String(zekoJobId), stage: roundStage } },
      select: { created_at: true, status: true },
    });
    if (earlier && earlier.status !== 'cancelled' && new Date(earlier.created_at) < redoSince) {
      throw new AppError('This round is being re-done: pick a different Zeko job from the one used last time.', 409);
    }
  }

  // Compound unique key check
  const pipelineRow = await prisma.rpa_zeko_candidate_pipeline.upsert({
    where: {
      candidate_id_zeko_job_id_stage: {
        candidate_id: candidateId,
        zeko_job_id: String(zekoJobId),
        stage: roundStage,
      },
    },
    update: {
      status: 'pending',
      candidate_email: shortlist.candidate_email,
    },
    create: {
      candidate_id: candidateId,
      zeko_job_id: String(zekoJobId),
      // Placeholder only. The real value is Zeko's INTERVIEW id, which is not
      // known until scheduleInterview() resolves the job's primary_interview_id
      // and overwrites this. Nothing may call the results/cancel endpoints with
      // this seeded value — those key on the interview id and 404 on a job id.
      pipeline_id: String(zekoJobId),
      stage: roundStage,
      status: 'pending',
      candidate_email: shortlist.candidate_email,
      created_at: new Date(),
    },
  });

  return {
    id: Number(pipelineRow.id),
    candidate_id: Number(pipelineRow.candidate_id),
    zeko_job_id: pipelineRow.zeko_job_id,
    stage: pipelineRow.stage,
    status: pipelineRow.status,
    pipeline_id: pipelineRow.pipeline_id,
  };
}

/**
 * POST /api/screening/analytics/schedule
 *
 * `stage` selects which Zeko round's row to schedule (see
 * assignCandidateToZekoJob). Defaults to 'hr' for existing callers.
 */
export async function scheduleInterview(shortlistId, zekoJobId, startTime, endTime, user, stage = ZEKO_ROUND_STAGES.HR) {
  const roundStage = normalizeZekoRoundStage(stage);

  // 1) Resolve Zeko Client ID — prefer the rpa_settings row, fall back to the
  //    environment value (ZEKO_CLIENT_ID) so scheduling works before the table is seeded.
  //    The bearer token is minted for this same client (see withZekoToken below).
  const zekoClientId = await resolveZekoClientId();
  if (!zekoClientId) {
    throw new AppError('ZEKO_CLIENT_ID not found in settings or environment.', 500);
  }

  // 2) Zeko bearer token: obtained with the API call in step 4 (withZekoToken).

  // 3) Get candidate details
  const shortlist = await prisma.rpa_shortlisted_candidates.findUnique({
    where: { id: shortlistId },
  });
  if (!shortlist) {
    throw new AppError('Shortlist Candidate details not found.', 404);
  }

  // Get Job details
  const job = await prisma.rpa_zeko_jobs.findFirst({
    where: { zeko_id: String(zekoJobId) },
  });
  if (!job) {
    throw new AppError('Zeko Job details not found.', 404);
  }
  // getZekoJobs() no longer offers unpublished jobs, but that is a UI-level
  // guard only: a stale browser tab, a cached job list or a direct API call can
  // still name one. Zeko accepts the booking and then serves the candidate
  // "Unpublished Interview – Testing Mode" instead of an interview, so the
  // failure is silent on our side and visible only to the candidate. Refused
  // here with something the recruiter can act on. Checked against `status` for
  // the same reason getZekoJobs() filters on it.
  if (job.status !== 'published') {
    throw new AppError(
      `"${job.hiring_name || job.title}" is not published on Zeko (currently ${job.status || 'unknown'}) — publish it on Zeko before scheduling this interview.`,
      400
    );
  }

  const interviewId = job.primary_interview_id;
  if (!interviewId) {
    throw new AppError('Primary interview ID missing for this Zeko Job.', 500);
  }

  // Round start time to next 30-min boundary for Zeko compatibility
  const MS30 = 30 * 60 * 1000;
  const rawStart = new Date(startTime);
  const rawEnd = new Date(endTime);
  const durationMs = rawEnd - rawStart;
  const rem = rawStart.getTime() % MS30;
  const roundedStart = rem === 0 ? rawStart : new Date(rawStart.getTime() + (MS30 - rem));
  const roundedEnd = new Date(roundedStart.getTime() + durationMs);

  const startIso = roundedStart.toISOString();
  const endIso = roundedEnd.toISOString();

  // 4) Call Zeko Schedule API.
  //
  // NON-PROD SAFETY: Zeko emails its own interview invitation to whatever
  // address we put here — that send is theirs, not ours, so neither
  // resolveRecipients() nor the sendGraphEmail guard can catch it. Outside
  // production the candidate address is substituted with the internal test
  // inbox, so no real candidate is ever invited from local or staging.
  // Zeko API v2: the job and interview go in the body, not the path.
  const zekoUrl = `${config.zeko.scheduleApiBase}/interview/schedule`;
  const zekoCandidateEmail = nonProdSafeCandidateEmail(shortlist.candidate_email, 'zeko:schedule');
  // Phone (N22): Zeko's own SMS reminders need it — this used to be sent blank.
  // First valid number on the CV, as +91XXXXXXXXXX. Same non-prod rule as the
  // email above: Zeko texts this number itself, so outside production only the
  // configured test number (ZEKO_TEST_PHONE) or nothing is sent.
  const cvForPhone = shortlist.cv_id
    ? await prisma.rpa_cv.findUnique({ where: { id: shortlist.cv_id }, select: { ContactNumber: true } })
    : null;
  const candidatePhone = toIndianE164(cvForPhone?.ContactNumber);
  const zekoPhone = config.email.redirectInNonProd ? toIndianE164(config.zeko.testPhone) : candidatePhone;
  logger.info(`Zeko API: phone for shortlist ${shortlistId}: ${candidatePhone ? maskPhone(candidatePhone) : '(none on file)'}${config.email.redirectInNonProd ? ` -> non-prod ${zekoPhone ? maskPhone(zekoPhone) : '(none sent)'}` : ''}`);
  // v2 body. interviewId is sent explicitly (not `stage`; v2 refuses both) so
  // the booking lands on the same interview v1 used: the job's primary one.
  const zekoPayload = {
    jobId: String(zekoJobId),
    interviewId: String(interviewId),
    candidates: [
      {
        name: shortlist.candidate_name,
        email: zekoCandidateEmail,
        // v2: phone is optional; omit it rather than send an empty value.
        ...(zekoPhone ? { phone: zekoPhone } : {}),
        // v2 types resumeLink as a nullable URI, so '' would fail validation.
        resumeLink: null,
        metaData: {
          Id: shortlistId,
          name: job.title || '',
          clientId: zekoClientId,
        },
      },
    ],
    startTime: startIso,
    endTime: endIso,
    timezone: config.zeko.timezone,
  };

  logger.info(`Zeko API: Scheduling interview at Zeko for candidate ${shortlist.candidate_name}`);

  // withZekoToken mints a bearer token when the stored one is missing or about
  // to expire, so this no longer depends on the n8n "API Key Auth" workflow.
  let zekoRes;
  try {
    zekoRes = await withZekoToken((token) => tracedFetch('zeko', zekoUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(zekoPayload),
    }), 'Zeko schedule');
  } catch (err) {
    // No token at all: already a recruiter-facing 503.
    if (err instanceof AppError) throw err;
    logger.error(`Zeko Schedule API network error: ${err.message}`, { cause: err.cause?.code });
    throw new AppError(
      'Could not reach the Zeko interview platform (connection timed out). Please check the connection and try again, or schedule from the Zeko Interview Schedule tab.',
      502
    );
  }

  if (!zekoRes.ok) {
    const errorBody = await zekoRes.json().catch(() => ({}));
    logger.error('Zeko Schedule API failed:', { status: zekoRes.status, body: errorBody });
    // v2 409: the job is unpublished or closed at Zeko (our synced status can lag).
    if (zekoRes.status === 409) {
      throw new AppError(
        `Zeko refused the booking: ${errorBody?.message || 'the job is not published or is closed on Zeko'}. Check the job on Zeko and try again.`,
        400
      );
    }
    throw new AppError('Unable to schedule with the interview platform right now. Please try again later.', 502);
  }

  // v2 answers 200 even when a candidate could not be booked: it lists them in
  // data.failed. We send one candidate, so a failed entry means no booking.
  const zekoBody = await zekoRes.json().catch(() => ({}));
  const zekoFailed = (zekoBody?.data?.failed || []).find(
    (f) => String(f?.email || '').trim().toLowerCase() === String(zekoCandidateEmail || '').trim().toLowerCase()
  );
  if (zekoFailed) {
    logger.error('Zeko Schedule API did not book the candidate:', { shortlistId, reason: zekoFailed.reason });
    throw new AppError(`Zeko could not schedule this candidate: ${zekoFailed.reason || 'no reason given'}.`, 502);
  }

  // Update pipeline status. Scoped to this round's row: a candidate can hold
  // both an 'hr' and a 'functional' row against the same job, and scheduling
  // one round must not overwrite the other's window.
  //
  // pipeline_id is also corrected here. assignCandidateToZekoJob() seeds it to
  // the JOB id as a placeholder, but Zeko's results/cancel endpoints key on the
  // INTERVIEW id — GET /interview/<job id>/results answers 404 "Interview not
  // found", which silently stalled every scheduled candidate at "Awaiting
  // Results". Now that we know the interview id, store it.
  const pipeline = await prisma.rpa_zeko_candidate_pipeline.updateMany({
    where: {
      candidate_id: shortlistId,
      zeko_job_id: String(zekoJobId),
      stage: roundStage,
    },
    data: {
      pipeline_id: String(interviewId),
      interview_start_at: roundedStart,
      interview_end_at: roundedEnd,
      status: 'sent',
      link_sent_at: new Date(),
      // U08: a new window is owed its own expiry reminder.
      reminded_at: null,
    },
  });
  // U08: the per-booking token behind our tracked link /api/z/<token>.
  const bookedRow = await prisma.rpa_zeko_candidate_pipeline.findFirst({
    where: { candidate_id: shortlistId, zeko_job_id: String(zekoJobId), stage: roundStage },
    select: { link_token: true },
  });

  // 5) Load & Compile Zeko Interview Scheduled template from database
  const template = await prisma.rpa_email_templates.findFirst({
    where: { name: 'Zeko Interview Scheduled Invitation', is_active: true }
  });
  if (!template) {
    throw new AppError('Zeko Interview Scheduled Invitation template not found in database.', 500);
  }

  // U08: our tracked link when the backend has a public address (it sends a
  // candidate with no phone on file to the optional phone page first);
  // otherwise the job's Zeko page, as before.
  const interviewLink = zekoCandidateLink({
    token: bookedRow?.link_token,
    slug: job.slug,
    publicBaseUrl: config.publicBaseUrl,
    interviewLinkBase: config.zeko.interviewLinkBase,
  });
  const startStr = fmtDateTimeIst(roundedStart);
  const endStr = fmtDateTimeIst(roundedEnd);

  const { subject, html: emailHtml } = compileTemplate(template.subject, template.body_html, {
    candidate_name: shortlist.candidate_name,
    job_title: job.title || 'Position',
    interview_start: startStr,
    interview_end: endStr,
    interview_link: interviewLink
  });

  // Resolve recipients (prod -> candidate; non-prod -> internal test inbox)
  const { to: toEmail } = resolveRecipients('interviewScheduled', shortlist.candidate_email);

  if (toEmail) {
    try {
      // U02: the JD goes with the invite — attached, or as a link when it is
      // too large or unreadable. Never blocks the send. U02b: unless the
      // template's "Attach the JD" switch is off.
      const zekoStageKey = roundStage === ZEKO_ROUND_STAGES.FUNCTIONAL ? STAGE_KEYS.ZEKO_FUNCTIONAL : STAGE_KEYS.ZEKO_HR;
      const jdMail = (await jdWantedForTemplate(template, zekoStageKey))
        ? await jdForCandidateEmail(shortlist.mrf_id)
        : NO_JD_FOR_EMAIL;
      // Send from the authorized shared mailbox (see shortlistCandidates).
      await sendGraphEmail({
        sender: config.microsoft.defaultSender,
        to: toEmail,
        subject,
        // Branded here rather than in the template, so this email carries the
        // same AAPNA shell as every other send path. Idempotent for bodies that
        // are already full documents.
        html: wrapBrandedEmail(jdMail.appendLink(emailHtml), { title: subject }),
        attachments: jdMail.attachments,
      });
      logger.info(`Zeko invite sent: shortlist ${shortlistId} ${roundStage}, JD ${jdMail.status}${jdMail.linkKind ? ` (${jdMail.linkKind})` : ''}.`);
    } catch (err) {
      logger.error('Failed to send interview scheduling email:', { error: err.message });
    }
  }

  return { success: true };
}

/**
 * POST /api/screening/analytics/cancel
 */
export async function cancelInterview(pipelineId, reason, user) {
  // 1) Zeko bearer token: obtained with the API call in step 3 (withZekoToken).

  // 2) Get pipeline details
  const pipeline = await prisma.rpa_zeko_candidate_pipeline.findUnique({
    where: { id: pipelineId },
  });
  if (!pipeline) {
    throw new AppError('Zeko Pipeline record not found.', 404);
  }

  const shortlist = await prisma.rpa_shortlisted_candidates.findUnique({
    where: { id: pipeline.candidate_id },
  });
  const job = await prisma.rpa_zeko_jobs.findFirst({
    where: { zeko_id: pipeline.zeko_job_id },
  });

  const jobTitle = job ? job.title : 'Position';

  // 3) Call Zeko Cancel API.
  //
  // Must use the SAME substituted address the schedule call sent (see
  // scheduleInterview above) — cancelling by the real address in non-prod would
  // not match the booking Zeko actually holds, and would leave the test-inbox
  // booking live.
  //
  // Rows scheduled before the pipeline_id fix still hold the JOB id, which this
  // endpoint rejects the same way /results does. Fall back to the job's
  // primary_interview_id whenever the stored value is still the placeholder.
  const cancelInterviewId =
    pipeline.pipeline_id && pipeline.pipeline_id !== pipeline.zeko_job_id
      ? pipeline.pipeline_id
      : job?.primary_interview_id || pipeline.pipeline_id;
  // Zeko API v2: job and interview go in the body. A v2 404 ("No emails found
  // in the schedule") stays best-effort, like every other non-2xx below.
  const zekoUrl = `${config.zeko.scheduleApiBase}/interview/cancel-scheduled-candidates`;
  const zekoCandidateEmail = nonProdSafeCandidateEmail(pipeline.candidate_email, 'zeko:cancel');
  const zekoPayload = {
    jobId: String(pipeline.zeko_job_id),
    // Only a real interview id: the old placeholder (the job id) would be a v2
    // 400 "Invalid Interview ID". Without one, Zeko uses the job's first stage.
    ...(cancelInterviewId && cancelInterviewId !== pipeline.zeko_job_id
      ? { interviewId: String(cancelInterviewId) }
      : {}),
    candidateEmails: [zekoCandidateEmail],
  };

  logger.info(`Zeko API: Cancelling interview at Zeko for candidate ${zekoCandidateEmail}`);

  // A missing token throws (503) before anything is changed — the booking must
  // not be marked cancelled here while it is still live at Zeko.
  const zekoRes = await withZekoToken((token) => tracedFetch('zeko', zekoUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(zekoPayload),
  }), 'Zeko cancel');

  if (!zekoRes.ok) {
    const errorBody = await zekoRes.json().catch(() => ({}));
    logger.warn(`Zeko Cancel API returned warning status: ${zekoRes.statusText}. ${JSON.stringify(errorBody)}`);
    // Do not fail block to allow database state update & email notifications anyway (best-effort cancellation)
  }

  // Update pipeline status
  await prisma.rpa_zeko_candidate_pipeline.update({
    where: { id: pipelineId },
    data: {
      status: 'cancelled',
      cancelled_at: new Date(),
      cancel_reason: reason,
    },
  });

  // The candidate's pipeline history should show the cancel too (flexible
  // stages, C11): it is what unlocks a started Zeko stage. Best effort — the
  // cancel itself has already happened at Zeko and on the row above.
  try {
    const journey = await prisma.rpa_candidate_pipeline.findFirst({
      where: { shortlist_id: pipeline.candidate_id },
      orderBy: { modified_at: 'desc' },
      select: { id: true },
    });
    if (journey) {
      await prisma.rpa_pipeline_stage_events.create({
        data: {
          pipeline_id: journey.id,
          stage_key: normalizeZekoRoundStage(pipeline.stage) === ZEKO_ROUND_STAGES.FUNCTIONAL ? STAGE_KEYS.ZEKO_FUNCTIONAL : STAGE_KEYS.ZEKO_HR,
          event_type: 'note',
          notes: `Zeko interview cancelled. Reason: ${reason || 'Not specified'}`,
          acted_by: user?.id || null,
        },
      });
    }
  } catch (err) {
    logger.error(`Zeko cancel: stage event not written for Zeko row ${pipelineId}: ${err.message}`);
  }

  // 4) Load & Compile Zeko Interview Cancelled template from database
  const template = await prisma.rpa_email_templates.findFirst({
    where: { name: 'Zeko Interview Cancelled Alert', is_active: true }
  });
  if (!template) {
    throw new AppError('Zeko Interview Cancelled Alert template not found in database.', 500);
  }

  const { subject, html: emailHtml } = compileTemplate(template.subject, template.body_html, {
    candidate_name: shortlist ? shortlist.candidate_name : 'Candidate',
    job_title: jobTitle,
    interview_stage: pipeline.stage.toUpperCase(),
    cancel_reason: reason || 'Not specified'
  });

  // Resolve recipients (prod -> candidate; non-prod -> internal test inbox)
  const { to: toEmail } = resolveRecipients('interviewCancelled', pipeline.candidate_email);

  if (toEmail) {
    try {
      // Send from the authorized shared mailbox (see shortlistCandidates).
      await sendGraphEmail({
        sender: config.microsoft.defaultSender,
        to: toEmail,
        subject,
        html: wrapBrandedEmail(emailHtml, { title: subject }),
      });
    } catch (err) {
      logger.error('Failed to send interview cancellation email:', { error: err.message });
    }
  }

  return { success: true };
}

/**
 * Fetch Outlook conversations and group into threads (migrated from n8n).
 *
 * @param {string|string[]} email - One address, or several (a candidate can
 *   have more than one on file). Matched with emailMatchesSql() rather than a
 *   plain equality on both sides of the join: sc.candidate_email itself can
 *   hold more than one address in a single field, same as rpa_cv."EmailID"
 *   (see emailMatch.js) — a caller like the pipeline drawer, which knows all
 *   of a candidate's addresses, can pass every one of them at once instead of
 *   only ever finding threads filed under their primary address.
 */
export async function getOutlookConversations(email) {
  const messages = await prisma.$queryRaw`
    SELECT
      m.id,
      m.graph_message_id,
      m.conversation_id,
      m.from_email,
      m.from_name,
      m.to_emails,
      m.subject,
      m.body_preview,
      m.body_html,
      m.direction,
      m.candidate_id,
      m.mrf_id,
      m.shortlist_id,
      m.sent_at,
      m.created_at,
      t.delivered,
      t.opened,
      t.open_count,
      t.first_opened_at,
      COALESCE(sc.candidate_name, ob.ob_name) AS candidate_name,
      COALESCE(sc.candidate_email, ob.ob_email) AS candidate_email,
      COALESCE(sc.position_applied, ob.ob_position) AS position_applied
    FROM rpa_email_messages m
    LEFT JOIN rpa_email_tracking t ON t.message_id = m.id
    LEFT JOIN rpa_shortlisted_candidates sc ON sc.id = m.shortlist_id
    LEFT JOIN LATERAL (
      SELECT sc2.candidate_name AS ob_name, sc2.candidate_email AS ob_email, sc2.position_applied AS ob_position
      FROM rpa_email_messages m2
      LEFT JOIN rpa_shortlisted_candidates sc2 ON sc2.id = m2.shortlist_id
      WHERE m2.conversation_id = m.conversation_id
        AND m2.direction = 'outbound'
        AND sc2.candidate_email IS NOT NULL
      ORDER BY m2.created_at ASC
      LIMIT 1
    ) ob ON true
    WHERE m.graph_message_id IS NOT NULL AND m.graph_message_id != 'undefined'
      AND m.conversation_id IS NOT NULL AND m.conversation_id != 'undefined'
      AND ${emailMatchesSql(Prisma.sql`COALESCE(sc.candidate_email, ob.ob_email)`, email)}
    ORDER BY COALESCE(m.sent_at, m.created_at) ASC
    LIMIT 500
  `;
  const threadMap = {};

  for (const msg of messages) {
    const ce = (msg.candidate_email || '').toLowerCase().trim();
    if (!ce) continue;
    const pos = (msg.position_applied || '').trim();
    const gk = ce + '|' + pos;

    if (!threadMap[gk]) {
      threadMap[gk] = {
        group_key: gk,
        candidate_name: msg.candidate_name || 'Candidate',
        candidate_email: ce,
        position: pos,
        last_activity: null,
        message_count: 0,
        messages: []
      };
    }

    const th = threadMap[gk];
    const ts = msg.sent_at || msg.created_at;
    const isOut = msg.direction === 'outbound';

    th.messages.push({
      id: msg.id ? msg.id.toString() : undefined,
      conversation_id: msg.conversation_id,
      direction: isOut ? 'outbound' : 'inbound',
      from_email: msg.from_email,
      from_name: msg.from_name,
      to_emails: msg.to_emails,
      subject: msg.subject,
      body_preview: msg.body_preview,
      body_html: msg.body_html,
      sent_at: ts,
      tracking: isOut ? {
        delivered: msg.delivered || false,
        opened: msg.opened || false,
        open_count: msg.open_count || 0,
        first_opened_at: msg.first_opened_at
      } : null
    });
    th.message_count++;
    if (!th.last_activity || new Date(ts) > new Date(th.last_activity)) {
      th.last_activity = ts;
    }
  }

  const threads = Object.values(threadMap)
    .map(t => {
      const convEarliest = {};
      for (const m of t.messages) {
        if (m.direction === 'outbound') {
          const mt = new Date(m.sent_at || 0).getTime();
          if (!convEarliest[m.conversation_id] || mt < convEarliest[m.conversation_id]) {
            convEarliest[m.conversation_id] = mt;
          }
        }
      }
      for (const m of t.messages) {
        if (!convEarliest[m.conversation_id]) {
          const mt = new Date(m.sent_at || 0).getTime();
          convEarliest[m.conversation_id] = mt;
        }
      }
      t.messages.sort((a, b) => {
        const ca = convEarliest[a.conversation_id] || 0;
        const cb = convEarliest[b.conversation_id] || 0;
        if (ca !== cb) return ca - cb;
        return new Date(a.sent_at) - new Date(b.sent_at);
      });
      return t;
    })
    .sort((a, b) => new Date(b.last_activity) - new Date(a.last_activity));

  return { success: true, threads };
}

/**
 * Update candidate pipeline status in rpa_shortlisted_candidates.
 */
/**
 * Maps a screening pipeline status to the email it should trigger.
 * Each entry resolves the right template (by category, or by name when the
 * category CHECK constraint has no dedicated value) and the recipient flow key.
 */
const STATUS_EMAIL_MAP = {
  rejected: { templateWhere: { category: 'rejection', is_active: true }, flowKey: 'rejection' },
  on_hold: { templateWhere: { name: 'Application On Hold', is_active: true }, flowKey: 'onHold' },
};

export async function updateCandidateStatus(candidateId, status, user) {
  const updated = await prisma.rpa_shortlisted_candidates.update({
    where: { id: candidateId },
    // modified_at isn't a Prisma @updatedAt field — it must be set explicitly
    // here, or a status flipped to 'rejected' via this path keeps whatever
    // stale timestamp the row already had (e.g. from its original shortlist),
    // which silently breaks the rejection-cooldown exclusion in the JD/Keyword
    // tab searches (they check modified_at, not pipeline_status, for recency).
    data: { pipeline_status: status, modified_at: new Date() }
  });

  // Notify the candidate when their status changes to a notifiable state
  // (Rejected / On Hold). Email failures must NOT roll back the status update;
  // the reason is captured and returned so the UI can show it to the user.
  let emailSent = false;
  let emailError = null;
  const mapping = STATUS_EMAIL_MAP[String(status).toLowerCase()];
  if (mapping) {
    try {
      const template = await prisma.rpa_email_templates.findFirst({ where: mapping.templateWhere });
      if (!template) {
        emailError = `No active email template configured for "${status}".`;
        logger.warn(`No active email template found for status "${status}"; skipping candidate notification.`);
      } else {
        const { to: toEmail, cc: ccEmail } = resolveRecipients(mapping.flowKey, updated.candidate_email);
        if (!toEmail) {
          emailError = describeEmailError('No valid recipients');
          logger.warn(`Skipping "${status}" email for shortlist ${candidateId}: no recipient address available.`);
        } else {
          const { subject, html: bodyHtml } = compileTemplate(template.subject, template.body_html, {
            candidate_name: updated.candidate_name || 'Candidate',
            position: updated.position_applied || 'the role',
            job_title: updated.position_applied || 'the role',
          });

          // Pixel only in the sent html; stored body_html stays clean (see shortlist).
          const trackingToken = uuidv4();

          const sendResult = await sendGraphEmail({
            sender: config.microsoft.defaultSender,
            to: toEmail,
            cc: ccEmail,
            subject,
            html: injectTrackingPixel(bodyHtml, trackingToken),
          });
          emailSent = true;

          // Record the outbound message for the conversation/audit view.
          // Real Graph ids enable reply/bounce correlation; synthetic fallback
          // only when id capture is unavailable.
          const statusMsg = await prisma.rpa_email_messages.create({
            data: {
              graph_message_id: sendResult?.graphMessageId || null,
              conversation_id: sendResult?.conversationId || `status-${status}-conv-${updated.id}`,
              internet_msg_id: sendResult?.internetMessageId || null,
              from_email: config.microsoft.defaultSender,
              to_emails: toEmail.split(','),
              subject,
              body_html: bodyHtml,
              direction: 'outbound',
              candidate_id: updated.cv_id ? BigInt(updated.cv_id) : null,
              mrf_id: updated.mrf_id ? BigInt(updated.mrf_id) : null,
              shortlist_id: updated.id,
              sent_at: new Date(),
            },
          });

          await prisma.rpa_email_tracking.create({
            data: {
              message_id: statusMsg.id,
              tracking_token: trackingToken,
              delivered: true,
              delivered_at: new Date(),
            },
          });
        }
      }
    } catch (err) {
      emailError = describeEmailError(err);
      logger.error(`Failed to send "${status}" status email for shortlist ${candidateId}:`, { error: err.message });
    }
  }

  return {
    ...updated,
    id: Number(updated.id),
    cv_id: updated.cv_id ? Number(updated.cv_id) : null,
    mrf_id: updated.mrf_id ? Number(updated.mrf_id) : null,
    email_sent: emailSent,
    email_error: emailError,
  };
}

/**
 * POST /api/screening/outlook/reply
 * Sends a threaded reply (Graph createReply) to a message shown in the
 * conversation view. The reply inherits the real conversationId, so it threads
 * correctly in the candidate's mail client AND in our conversation view.
 *
 * @param {number} messageId - rpa_email_messages row id being replied to
 * @param {string} bodyHtml - Reply body HTML written by the recruiter
 * @param {Object} user - Authenticated user (req.user)
 */
export async function replyToOutlookMessage(messageId, bodyHtml, user) {
  const original = await prisma.rpa_email_messages.findUnique({
    where: { id: messageId },
  });
  if (!original) {
    throw new AppError('Message not found.', 404);
  }
  if (!original.graph_message_id) {
    throw new AppError(
      'This message has no Outlook reference (sent before Graph id capture was enabled) and cannot be replied to from the ATS.',
      400
    );
  }

  // The counterpart we are answering: the sender for inbound mail, the original
  // recipient for outbound mail. resolveRecipients redirects to the test inbox
  // in non-prod so test replies never reach real candidates.
  const counterpart =
    original.direction === 'inbound'
      ? original.from_email
      : (original.to_emails && original.to_emails[0]) || '';
  const { to: toEmail } = resolveRecipients('manualReply', counterpart);
  if (!toEmail) {
    throw new AppError('No recipient address available for this reply.', 400);
  }

  // Pixel only in the sent html; stored body_html stays clean (see shortlist).
  const trackingToken = uuidv4();

  let replyResult;
  try {
    replyResult = await sendGraphReply({
      mailbox: config.microsoft.defaultSender,
      graphMessageId: original.graph_message_id,
      html: injectTrackingPixel(bodyHtml, trackingToken),
      toOverride: toEmail,
    });
  } catch (err) {
    logger.error(`Failed to send ATS reply for message ${messageId}: ${err.message}`);
    await logFailedEmail({
      emailType: 'manual_reply',
      recipientEmail: toEmail,
      subject: original.subject ? `RE: ${original.subject}` : null,
      referenceId: messageId,
      err,
    });
    throw new AppError(describeEmailError(err), 502);
  }

  const replyMsg = await prisma.rpa_email_messages.create({
    data: {
      graph_message_id: replyResult.graphMessageId,
      conversation_id: replyResult.conversationId || original.conversation_id,
      internet_msg_id: replyResult.internetMessageId,
      in_reply_to: original.internet_msg_id || null,
      from_email: config.microsoft.defaultSender,
      from_name: `${user?.first_name || ''} ${user?.last_name || ''}`.trim() || 'HR Team',
      to_emails: replyResult.toEmails.length > 0 ? replyResult.toEmails : toEmail.split(',').map((e) => e.trim()),
      subject: replyResult.subject || (original.subject ? `RE: ${original.subject}` : null),
      body_html: bodyHtml,
      body_preview: bodyHtml.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 255),
      direction: 'outbound',
      folder: 'sentitems',
      candidate_id: original.candidate_id,
      mrf_id: original.mrf_id,
      shortlist_id: original.shortlist_id,
      sent_by_user_id: user?.id ? Number(user.id) : null,
      sent_at: new Date(),
    },
  });

  await prisma.rpa_email_tracking.create({
    data: {
      message_id: replyMsg.id,
      tracking_token: trackingToken,
      delivered: true,
      delivered_at: new Date(),
    },
  });

  logger.info(`ATS reply sent for message ${messageId} (conversation ${replyMsg.conversation_id}).`);

  // Same shape as getOutlookConversations message objects so the UI can append it.
  return {
    id: replyMsg.id.toString(),
    conversation_id: replyMsg.conversation_id,
    direction: 'outbound',
    from_email: replyMsg.from_email,
    from_name: replyMsg.from_name,
    to_emails: replyMsg.to_emails,
    subject: replyMsg.subject,
    body_preview: replyMsg.body_preview,
    body_html: replyMsg.body_html,
    sent_at: replyMsg.sent_at,
    tracking: { delivered: true, opened: false, open_count: 0, first_opened_at: null },
  };
}

