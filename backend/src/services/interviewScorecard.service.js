/**
 * interviewScorecard.service.js — the interviewer scorecard for the human
 * interview rounds (Tech1..CEO), filled in via an emailed no-login link.
 *
 * Gate: a scorecard link is created + emailed ONLY once the interview is
 * confirmed to have happened (rpa_interview_schedule.occurrence_status='held').
 * markInterviewOccurrence() in interviewSchedule.service.js is what calls
 * dispatchScorecards() — never a raw end-time sweep. See
 * docs/phase3/INTERVIEWER-SCORECARD-PLAN.md.
 *
 * The token is a single-use DB row (rpa_interview_scorecard.token, uuid): it
 * opens the form once, expires after submit, and records who submitted + when.
 * Interviewers are free-text mailboxes, not ATS users, which is why the link
 * needs no login.
 */
import prisma from '../config/database.js';
import logger from '../config/logger.js';
import config from '../config/index.js';
import AppError from '../utils/AppError.js';
import { resolveRecipients } from '../config/emailRecipients.js';
import { sendGraphEmail, compileTemplate } from './emailNotification.service.js';
import { wrapBrandedEmail } from './emailLayout.service.js';
import { parseInterviewerEmails, stageSendsInvites } from './interviewSchedule.service.js';
import { interviewerGreeting } from '../utils/emailGreeting.js';
import { STAGE_KEYS } from '../config/pipelineStages.js';
import { notify, NOTIFICATION_TYPES } from './notification.service.js';
import { renderInterviewTemplate } from './interviewEmailRender.js';
import { INTERVIEW_EMAIL_TEMPLATE_NAMES } from './interviewEmailTemplates.js';
import { fmtDateTimeIst } from '../utils/dateFormat.js';
import { assertSkillsComplete } from '../utils/scorecardSkills.js';

/** Days a scorecard link stays valid after it is emailed. */
const TOKEN_TTL_DAYS = 7;

/**
 * rpa_interview_scorecard.status lifecycle.
 *
 * Note that PENDING → EXPIRED is applied LAZILY, in getScorecardByToken(), the
 * first time someone opens a stale link — there is no sweep job. So a card that
 * is never opened keeps status='pending' indefinitely, past token_expires_at.
 * Anything counting outstanding cards must therefore bound on token_expires_at
 * as well as status, or it will count dead links forever.
 */
export const SCORECARD_STATUS = Object.freeze({
  PENDING: 'pending',
  SUBMITTED: 'submitted',
  EXPIRED: 'expired',
});

/** Human label for a stage, from the admin-editable rpa_pipeline_stages table. */
async function stageLabelFor(stageKey) {
  const row = await prisma.rpa_pipeline_stages.findUnique({ where: { stage_key: stageKey } });
  return row?.label || stageKey;
}

/** Which stages use the HR-specific card vs the shared technical card (Q18). */
const HR_STAGE_KEYS = new Set([STAGE_KEYS.HR_ROUND]);

/** Recipient role recorded per stage, used to pick the invite template + card. */
function roleForStage(stageKey) {
  if (stageKey === STAGE_KEYS.HR_ROUND) return 'hr';
  if (stageKey === STAGE_KEYS.CEO) return 'ceo';
  return 'interviewer';
}

const TEMPLATE_NAMES = Object.freeze({
  inviteInterviewer: 'Scorecard Invitation — Interviewer',
  inviteHrCeo: 'Scorecard Invitation — Leadership Round',
});

/** Loads an active template row by name, or null. */
async function getTemplate(name) {
  return prisma.rpa_email_templates.findFirst({ where: { name, is_active: true } });
}

/**
 * Serializes a scorecard row for the API (BigInt -> Number, Decimal -> Number).
 *
 * NAMED FIELDS, NEVER A SPREAD — and that is the whole point of this function
 * rather than an incidental style choice.
 *
 * getScorecardByToken() loads this row with `include: { rpa_candidate_pipeline:
 * { include: { rpa_shortlisted_candidates: { include: { mrf: true } } } } }`,
 * and returns the result through here to a PUBLIC route: scorecard.routes.js
 * mounts /scorecard with no authenticate middleware, because interviewers have
 * no ATS session. A `...row` therefore put the entire shortlist row
 * (recruiter_notes, stage_notes, email_body_snapshot), the entire rpa_mrf row
 * (client_details, hiring_manager_name, ceo_panel_details, submitter_email) and
 * the schedule's teams_passcode / graph_event_id into an unauthenticated
 * response body. The page never rendered any of it, so it was over-transmission
 * rather than display — but it was on the wire, and app.js's global BigInt json
 * replacer meant nothing failed loudly to reveal it.
 *
 * Same construction, and the same reason, as serializeRecording() in
 * interviewRecording.service.js and pickCvProfile() in dossierRedaction.js: a
 * column added to rpa_interview_scorecard next month is invisible to this
 * response until somebody consciously adds it here, and a future `include`
 * cannot leak a relation at all.
 *
 * Deliberately absent: `token` (the caller already holds it; echoing a
 * credential back is pointless risk), `submitted_ip`, `created_at`,
 * `modified_at`, and every relation except the skill rows.
 *
 * Four callers depend on this shape — the public getScorecardByToken() and
 * submitScorecardByToken(), plus the recruiter-facing getCandidateScorecardReport(),
 * which additionally reads every HR_TEXT_FIELDS key off the result. Anything
 * removed from this list must be checked against all four.
 */
function serializeCard(row) {
  if (!row) return null;
  const num = (v) => (v === null || v === undefined ? null : Number(v));
  return {
    id: Number(row.id),
    schedule_id: Number(row.schedule_id),
    pipeline_id: Number(row.pipeline_id),
    stage_key: row.stage_key,
    card_type: row.card_type,
    recipient_email: row.recipient_email,
    recipient_name: row.recipient_name,
    recipient_role: row.recipient_role,
    status: row.status,
    token_expires_at: row.token_expires_at,
    sent_at: row.sent_at,
    opened_at: row.opened_at,
    submitted_at: row.submitted_at,
    communication: num(row.communication),
    attitude: num(row.attitude),
    final_rating: num(row.final_rating),
    avg_score: num(row.avg_score),
    recommendation: row.recommendation,
    comments: row.comments,
    recording_url: row.recording_url,
    // The HR round's own free-text block. Copied by name from the same list the
    // submit path writes and the drawer report reads, so the three cannot drift.
    ...Object.fromEntries(HR_TEXT_FIELDS.map((f) => [f, row[f] ?? null])),
    rpa_interview_scorecard_skill: (row.rpa_interview_scorecard_skill || []).map((s) => ({
      id: Number(s.id),
      scorecard_id: Number(s.scorecard_id),
      skill_label: s.skill_label,
      rating: num(s.rating),
      remark: s.remark,
      sort_order: s.sort_order,
    })),
  };
}

/**
 * Builds the initial skill rows. Seeds ONE blank row: the interviewer types the
 * skill name themselves on the card (we intentionally do NOT pre-fill it from
 * the MRF mandatory_skills, which can be placeholder text like "Same as JD").
 * The form tops this up to its three required rows, so one is enough here.
 */
function initialSkillRows() {
  return [{ skill_label: '', rating: null, remark: null, sort_order: 0 }];
}

/**
 * Compiles and emails the link for each card, recording the outcome ON THE ROW:
 * `sent_at` is stamped only once Graph has accepted the message.
 *
 * Delivery used to be fire-and-forget — a failed send was logged and swallowed,
 * the row still claimed sent_at, and the caller returned success either way. So
 * the UI told the recruiter "scorecard link sent to the interviewer(s)" for mail
 * that never left, and nothing anywhere recorded otherwise. Reporting what
 * actually happened costs one extra write and makes the failure recoverable:
 * a card with sent_at IS NULL is one the re-send path can pick up.
 *
 * @param {Array<object>} cards - rpa_interview_scorecard rows
 * @param {object} ctx - { role, stageLabel, candidateName, position }
 * @returns {Promise<{delivered: number, failed: number, failures: Array<{email: string, error: string}>}>}
 */
async function deliverScorecards(cards, { role, stageLabel, candidateName, position, allEmails = '' }) {
  const tplName = role === 'interviewer' ? TEMPLATE_NAMES.inviteInterviewer : TEMPLATE_NAMES.inviteHrCeo;
  const tpl = await getTemplate(tplName);

  const failures = [];
  let delivered = 0;

  for (const card of cards) {
    // A link that has already lapsed is not worth re-sending, so a retry gets a
    // fresh window. On the first send this is always a no-op.
    let expiresAt = card.token_expires_at;
    if (!expiresAt || new Date(expiresAt).getTime() <= Date.now()) {
      expiresAt = new Date(Date.now() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
      await prisma.rpa_interview_scorecard.update({
        where: { id: card.id },
        data: { token_expires_at: expiresAt, modified_at: new Date() },
      });
    }

    const link = `${config.cors.frontendUrl}/scorecard/${card.token}`;
    const tokens = {
      candidate_name: candidateName,
      position,
      stage_label: stageLabel,
      // "Hi all," when the round has more than one interviewer — the recipient
      // name is only stored on the card when there was exactly one.
      interviewer_name: interviewerGreeting(card.recipient_name, allEmails),
      scorecard_link: link,
    };
    const compiled = tpl
      ? compileTemplate(tpl.subject, tpl.body_html, tokens)
      : {
          subject: `Please score your ${stageLabel} — ${candidateName}`,
          html: `<p>Hi ${tokens.interviewer_name},</p>
                 <p>Please submit your feedback for the <strong>${stageLabel}</strong> interview with
                 <strong>${tokens.candidate_name}</strong> (${position}). No login is needed.</p>
                 <p><a href="${link}" style="background:#7a922e;color:#fff;padding:11px 22px;text-decoration:none;border-radius:8px;font-weight:700;display:inline-block;">Open scorecard</a></p>
                 <p>This link works once and expires on ${new Date(expiresAt).toDateString()}.</p>
                 <p>Best regards,<br/>AAPNA Recruitment Team</p>`,
        };

    const { to } = resolveRecipients('scorecardInvite', card.recipient_email);
    if (!to) {
      // No route for the flow key — the same dead end as a missing address, and
      // just as invisible if we let it pass as a success.
      logger.error(`Scorecard dispatch: no recipient resolved for ${card.recipient_email} — nothing sent.`);
      failures.push({ email: card.recipient_email, error: 'no recipient resolved for the scorecardInvite flow' });
      continue;
    }

    try {
      // Header headline = the email's own subject (RT decision, 2026-07-25).
      const brandedHtml = wrapBrandedEmail(compiled.html, { title: compiled.subject });
      // OPERATOR_ADDRESSED: the scorecard goes to the panel mailbox the
      // booking was made against, so it is reached in every environment.
      await sendGraphEmail({ sender: config.microsoft.defaultSender, to, subject: compiled.subject, html: brandedHtml, allowRealRecipients: true });
      await prisma.rpa_interview_scorecard.update({
        where: { id: card.id },
        data: { sent_at: new Date(), modified_at: new Date() },
      });
      delivered += 1;
    } catch (err) {
      logger.error(`Scorecard dispatch: email failed for card ${card.id} → ${card.recipient_email}: ${err.message}`);
      failures.push({ email: card.recipient_email, error: err.message });
      // sent_at stays null so the manual "Send scorecard link" button can retry.
    }
  }

  return { delivered, failed: failures.length, failures };
}

/**
 * Creates + emails the tokenized scorecard link to every interviewer on a
 * confirmed-held interview. Idempotent: guarded by
 * rpa_interview_schedule.scorecard_dispatched_at, so the manual button and the
 * occurrence sweep can both call it and the link is sent exactly once.
 *
 * @param {number|bigint} scheduleId
 * @param {object} params
 * @param {string} [params.trigger] - 'manual' | 'graph' | 'sweep' (audit only)
 * @param {number} [params.actedBy]
 * @returns {Promise<{dispatched: boolean, alreadySent?: boolean, resent?: boolean,
 *   count?: number, delivered?: number, failed?: number,
 *   failures?: Array<{email: string, error: string}>, reason?: string}>}
 *   `dispatched` now means mail actually went out — check `delivered`/`failures`
 *   before telling anyone the link was sent.
 */
export async function dispatchScorecards(scheduleId, { trigger = 'manual', actedBy = null } = {}) {
  const schedule = await prisma.rpa_interview_schedule.findUnique({
    where: { id: BigInt(scheduleId) },
    include: { rpa_candidate_pipeline: { include: { rpa_shortlisted_candidates: { include: { mrf: true } } } } },
  });
  if (!schedule) throw new AppError('Interview booking not found.', 404);

  // Never dispatch for an interview that isn't confirmed held.
  if (schedule.occurrence_status !== 'held') {
    return { dispatched: false, alreadySent: false, reason: 'not_held' };
  }
  // Never dispatch for a round the system does not invite for. The recipient is
  // whatever was typed into the booking's interviewer_email, and on the Client
  // Interview that is plausibly the CLIENT's own address — emailing them a
  // scorecard link is exactly what Q14 forbids ("the system must not generate
  // anything for the client"). The same switch already gates invites, cancels
  // and reminders; it was missing here.
  if (!stageSendsInvites(schedule.stage_key)) {
    logger.info(`Scorecard dispatch: schedule ${scheduleId} is a manually-coordinated round (${schedule.stage_key}) — nothing sent.`);
    return { dispatched: false, alreadySent: false, reason: 'manually_coordinated' };
  }
  // The single-fire guard (scorecard_dispatched_at) is applied BELOW, after the
  // delivery context is built: an already-dispatched round re-sends only the
  // cards that never reached anyone. It used to return here, before that
  // branch, so the drawer's "Retry scorecard link" replied "already sent" and
  // sent nothing (L08).

  const pipeline = schedule.rpa_candidate_pipeline;
  const candidate = pipeline?.rpa_shortlisted_candidates;
  const mrf = candidate?.mrf;
  const stageKey = schedule.stage_key;
  const cardType = HR_STAGE_KEYS.has(stageKey) ? 'hr' : 'technical';
  const role = roleForStage(stageKey);
  const stageLabel = await stageLabelFor(stageKey);
  const position = mrf?.position_hiring_for || candidate?.position_applied || 'the role';

  const candidateName = candidate?.candidate_name || 'the candidate';

  const { emails } = parseInterviewerEmails(schedule.interviewer_email || '');
  if (emails.length === 0) {
    // Deliberately does NOT stamp the guard. It used to, on the reasoning that a
    // booking with no recipient can never send — but that turned a fixable data
    // problem into a permanent one: adding the interviewer's address afterwards
    // left "Send scorecard link" replying "already sent" forever, and the round
    // could never produce a score. Leaving it unstamped keeps that door open.
    logger.warn(`Scorecard dispatch: schedule ${scheduleId} has no interviewer email — nothing to send.`);
    return { dispatched: false, count: 0, delivered: 0, failed: 0, reason: 'no_recipient' };
  }

  // Everything deliverScorecards() needs to compile the email. `allEmails` is
  // what decides between "Hi <name>," and "Hi all," — the card itself only
  // carries a recipient_name when the round had a single interviewer.
  const deliveryCtx = { role, stageLabel, candidateName, position, allEmails: emails.join(',') };

  // Already dispatched → the only work left is retrying anything that was
  // created but never actually delivered (sent_at IS NULL). This is what makes
  // the manual "Send scorecard link" button a real retry rather than a no-op.
  if (schedule.scorecard_dispatched_at) {
    const undelivered = await prisma.rpa_interview_scorecard.findMany({
      where: { schedule_id: schedule.id, status: SCORECARD_STATUS.PENDING, sent_at: null },
    });
    if (undelivered.length === 0) {
      return { dispatched: false, alreadySent: true, delivered: 0, failed: 0 };
    }
    const retry = await deliverScorecards(undelivered, deliveryCtx);
    logger.info(`Scorecard re-send: schedule ${scheduleId} → ${retry.delivered}/${undelivered.length} delivered (${trigger}).`);
    return {
      dispatched: retry.delivered > 0,
      alreadySent: true,
      resent: true,
      count: undelivered.length,
      ...retry,
    };
  }

  const expiresAt = new Date(Date.now() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  const skillRows = initialSkillRows();

  // Create one scorecard (+ its seed skill row) per interviewer mailbox.
  const created = [];
  for (const email of emails) {
    const card = await prisma.rpa_interview_scorecard.create({
      data: {
        schedule_id: schedule.id,
        pipeline_id: schedule.pipeline_id,
        stage_key: stageKey,
        card_type: cardType,
        recipient_email: email,
        recipient_name: emails.length === 1 ? schedule.interviewer_name : null,
        recipient_role: role,
        token_expires_at: expiresAt,
        // Stamped by deliverScorecards() only once Graph accepts the message —
        // sent_at means "delivered", not "created".
        sent_at: null,
        rpa_interview_scorecard_skill: { create: skillRows },
      },
    });
    created.push(card);
  }

  // Stamp the guard BEFORE emailing so a mail failure can't cause a re-dispatch
  // that duplicates the rows.
  await prisma.rpa_interview_schedule.update({
    where: { id: schedule.id },
    data: { scorecard_dispatched_at: new Date(), modified_at: new Date() },
  });

  // Compile + send each link. deliverScorecards() is the ONLY sender: this
  // function used to inline a second, near-identical compile-and-send loop here
  // before calling it, so every interviewer received the same scorecard email
  // twice (one copy from each loop) — visible in Outlook as two identical
  // messages in the same minute, with only one rpa_interview_scorecard row and
  // one sent_at behind them.
  const { delivered, failed, failures } = await deliverScorecards(created, deliveryCtx);

  // Audit trail on the journey — records what was actually delivered, so a
  // failure is legible on the candidate's timeline instead of reading as a send.
  await prisma.rpa_pipeline_stage_events.create({
    data: {
      pipeline_id: schedule.pipeline_id,
      stage_key: stageKey,
      event_type: 'note',
      notes: failed === 0
        ? `Scorecard link sent to ${emails.join(', ')} (${trigger})`
        : `Scorecard link: ${delivered}/${created.length} delivered (${trigger}) — failed for ${failures.map((f) => f.email).join(', ')}`,
      acted_by: actedBy || null,
    },
  });

  // The card is now "awaiting feedback" — the single biggest stall point in the
  // whole flow (loophole L3), so it goes on the team's board immediately.
  //
  // When nothing got out the notification says so instead. The sweep can trigger
  // this with no one watching a screen, so the bell is the only place a delivery
  // failure would otherwise surface.
  await notify({
    type: NOTIFICATION_TYPES.INTERVIEW_AWAITING_FEEDBACK,
    title: delivered > 0
      ? `Awaiting interviewer feedback — ${stageLabel}`
      : `Scorecard link could NOT be emailed — ${stageLabel}`,
    description: delivered > 0
      ? `${candidateName} · link sent to ${emails.join(', ')}`
      : `${candidateName} · sending failed for ${failures.map((f) => f.email).join(', ')} — use “Send scorecard link” to retry`,
    pipelineId: schedule.pipeline_id,
    meta: { stage_key: stageKey, recipients: emails.length, delivered, failed },
  });

  logger.info(`Scorecard dispatched: schedule ${scheduleId} → ${delivered}/${created.length} delivered (${trigger}).`);
  return { dispatched: delivered > 0, count: created.length, delivered, failed, failures };
}

/** The no-login link a scorecard token opens. */
export function scorecardLinkFor(token) {
  return `${config.cors.frontendUrl}/scorecard/${token}`;
}

/** The card, its booking and the candidate, for a re-send. */
async function loadCardForSend(cardId) {
  const card = await prisma.rpa_interview_scorecard.findUnique({
    where: { id: BigInt(cardId) },
    include: {
      rpa_interview_schedule: true,
      rpa_candidate_pipeline: { include: { rpa_shortlisted_candidates: { include: { mrf: true } } } },
    },
  });
  if (!card) throw new AppError('Scorecard not found.', 404);
  if (card.status === SCORECARD_STATUS.SUBMITTED) {
    throw new AppError('This scorecard has already been submitted, so there is nothing to re-send.', 409);
  }
  const candidate = card.rpa_candidate_pipeline?.rpa_shortlisted_candidates;
  const ctx = {
    role: roleForStage(card.stage_key),
    stageLabel: await stageLabelFor(card.stage_key),
    candidateName: candidate?.candidate_name || 'the candidate',
    position: candidate?.mrf?.position_hiring_for || candidate?.position_applied || 'the role',
    allEmails: parseInterviewerEmails(card.rpa_interview_schedule?.interviewer_email || '').emails.join(','),
  };
  return { card, ctx };
}

const isCardExpired = (card) => card.status === SCORECARD_STATUS.EXPIRED
  || (card.token_expires_at && new Date(card.token_expires_at).getTime() <= Date.now());

/**
 * Re-send ONE card's SAME link (L08 Forms & Links, and the drawer's "Re-send"):
 * for an interviewer who cannot find the email, or one it never reached. An
 * expired card is refused: renewScorecard() is the explicit way to extend it.
 *
 * @param {number|string} cardId
 * @param {{ user?: object }} [opts]
 * @returns {Promise<{ delivered: boolean, expires_at: Date, recipient: string }>}
 */
export async function resendScorecard(cardId, { user = null } = {}) {
  const { card, ctx } = await loadCardForSend(cardId);
  if (isCardExpired(card)) {
    throw new AppError('This scorecard link has expired. Use "Renew & re-send" to give it 7 more days.', 409);
  }
  const result = await deliverScorecards([card], ctx);
  if (result.delivered !== 1) {
    throw new AppError(`The scorecard email could not be sent: ${result.failures[0]?.error || 'unknown error'}.`, 502);
  }
  await prisma.rpa_pipeline_stage_events.create({
    data: {
      pipeline_id: card.pipeline_id,
      stage_key: card.stage_key,
      event_type: 'note',
      notes: `Scorecard link for ${ctx.stageLabel} re-sent to ${card.recipient_email} by ${user?.username || user?.email || 'a recruiter'}.`,
      acted_by: user?.id || null,
    },
  }).catch((err) => logger.warn(`Scorecard re-send not noted on the timeline: ${err.message}`));
  return { delivered: true, expires_at: card.token_expires_at, recipient: card.recipient_email };
}

/**
 * Renew an expired card for another TOKEN_TTL_DAYS and send it again (L08,
 * design decision D5): the SAME link starts working again, so a round whose
 * interviewer missed the window can still be scored. Before this a lapsed card
 * could never be submitted and the round stayed unscored.
 *
 * @param {number|string} cardId
 * @param {{ user?: object }} [opts]
 * @returns {Promise<{ delivered: boolean, expires_at: Date, recipient: string }>}
 */
export async function renewScorecard(cardId, { user = null } = {}) {
  const { card, ctx } = await loadCardForSend(cardId);
  if (card.rpa_interview_schedule?.occurrence_status === 'no_show') {
    throw new AppError('This interview was marked as not held, so its scorecard cannot be renewed.', 409);
  }
  const expiresAt = new Date(Date.now() + TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  const renewed = await prisma.rpa_interview_scorecard.update({
    where: { id: card.id },
    data: { status: SCORECARD_STATUS.PENDING, token_expires_at: expiresAt, modified_at: new Date() },
  });
  const result = await deliverScorecards([renewed], ctx);
  await prisma.rpa_pipeline_stage_events.create({
    data: {
      pipeline_id: card.pipeline_id,
      stage_key: card.stage_key,
      event_type: 'note',
      notes: `Scorecard link for ${ctx.stageLabel} renewed until ${expiresAt.toDateString()}`
        + `${result.delivered === 1 ? ` and re-sent to ${card.recipient_email}` : ' (the email could not be sent)'}`
        + ` by ${user?.username || user?.email || 'a recruiter'}.`,
      acted_by: user?.id || null,
    },
  }).catch((err) => logger.warn(`Scorecard renewal not noted on the timeline: ${err.message}`));
  if (result.delivered !== 1) {
    throw new AppError(`The link was renewed, but the email could not be sent: ${result.failures[0]?.error || 'unknown error'}. Copy the link instead.`, 502);
  }
  return { delivered: true, expires_at: expiresAt, recipient: card.recipient_email };
}

/**
 * Public read for the tokenized form. Returns the pre-filled read-only context
 * plus the occurrence state (so the page shows the "did it happen?" gate when
 * unresolved). Marks the token expired if past TTL; refuses an already-used one.
 *
 * @param {string} token - uuid
 * @returns {Promise<object>} view model for the scorecard page
 */
export async function getScorecardByToken(token) {
  const card = await prisma.rpa_interview_scorecard.findUnique({
    where: { token },
    include: {
      rpa_interview_scorecard_skill: { orderBy: { sort_order: 'asc' } },
      rpa_interview_schedule: true,
      rpa_candidate_pipeline: { include: { rpa_shortlisted_candidates: { include: { mrf: true } } } },
    },
  });
  if (!card) throw new AppError('This scorecard link is invalid.', 404);

  // Already submitted → closed.
  if (card.status === 'submitted') {
    return { state: 'submitted', card: serializeCard(card) };
  }
  // Expired by time → mark and close.
  if (card.status === 'expired' || new Date(card.token_expires_at) < new Date()) {
    if (card.status !== 'expired') {
      await prisma.rpa_interview_scorecard.update({ where: { id: card.id }, data: { status: 'expired', modified_at: new Date() } });
    }
    return { state: 'expired', card: serializeCard(card) };
  }

  // First open — stamp opened_at once.
  if (!card.opened_at) {
    await prisma.rpa_interview_scorecard.update({ where: { id: card.id }, data: { opened_at: new Date() } });
  }

  const schedule = card.rpa_interview_schedule;
  const candidate = card.rpa_candidate_pipeline?.rpa_shortlisted_candidates;
  const mrf = candidate?.mrf;
  const stageLabel = await stageLabelFor(card.stage_key);

  return {
    // The page shows the occurrence gate first when the interview isn't yet
    // confirmed held; a no_show link never reveals the form.
    state: schedule?.occurrence_status === 'no_show' ? 'no_show' : 'open',
    occurrence_status: schedule?.occurrence_status || null,
    card: serializeCard(card),
    context: {
      candidate_name: candidate?.candidate_name || null,
      candidate_email: candidate?.candidate_email || null,
      position: mrf?.position_hiring_for || candidate?.position_applied || null,
      stage_key: card.stage_key,
      stage_label: stageLabel,
      interviewer_name: card.recipient_name || schedule?.interviewer_name || null,
      card_type: card.card_type,
      scheduled_start_at: schedule?.scheduled_start_at || null,
    },
  };
}

/**
 * The HR round's own card fields, mirroring the HR Round sheet of
 * docs/Interview Evaluation Format V2.xlsx (the MS Forms process this replaces).
 * All free text; the numeric ratings it shares with the technical card
 * (communication / attitude / final_rating) are handled separately.
 */
const HR_TEXT_FIELDS = [
  'hr_family_background',
  'hr_general_other',
  'hr_timings',
  'hr_communication_comments',
  'hr_attitude_comments',
  'hr_relocation',
  'hr_notice_period',
  'hr_current_ctc',
  'hr_expected_ctc',
  'hr_strengths',
  'hr_weakness',
  'hr_only_negative',
  'hr_other_observation',
  'hr_final_feedback',
  'hr_next_step',
];

/**
 * Column widths for the HR fields that are NOT unbounded TEXT. Overflowing a
 * VARCHAR raises Postgres 22001 and fails the whole submit — and this form is a
 * public single-use link with no draft saved, so the interviewer would lose
 * everything they typed. Truncating is the kinder failure.
 */
const HR_FIELD_MAX = {
  hr_notice_period: 100,
  hr_current_ctc: 100,
  hr_expected_ctc: 100,
  hr_relocation: 100,
  hr_timings: 255,
};

/** Picks the HR card fields off a submit payload, trimmed + capped, empty -> null. */
function hrFieldsFrom(payload) {
  return Object.fromEntries(
    HR_TEXT_FIELDS.map((f) => {
      const max = HR_FIELD_MAX[f];
      const value = (payload[f] || '').trim();
      return [f, (max ? value.slice(0, max) : value) || null];
    })
  );
}

/** Clamps a rating to 0..5 in 0.5 steps; returns null for empty. */
function normalizeRating(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (Number.isNaN(n) || n < 0 || n > 5) throw new AppError('Ratings must be between 0 and 5.', 400);
  return Math.round(n * 2) / 2;
}

/**
 * Public write for the tokenized form. Enforces single-use + not-expired,
 * persists the card + skill rows, computes avg_score, and records who/when.
 *
 * @param {string} token
 * @param {object} payload - { skills:[{label,rating,remark}], communication,
 *   attitude, final_rating, recommendation, comments, recording_url, hr_* }
 * @param {object} meta - { ip }
 */
export async function submitScorecardByToken(token, payload = {}, { ip = null } = {}) {
  const card = await prisma.rpa_interview_scorecard.findUnique({
    where: { token },
    include: { rpa_interview_schedule: true },
  });
  if (!card) throw new AppError('This scorecard link is invalid.', 404);
  if (card.status === 'submitted') throw new AppError('This scorecard has already been submitted.', 409);
  if (card.status === 'expired' || new Date(card.token_expires_at) < new Date()) {
    throw new AppError('This scorecard link has expired.', 410);
  }
  if (card.rpa_interview_schedule?.occurrence_status === 'no_show') {
    throw new AppError('This interview was marked as not held, so no scorecard can be submitted.', 409);
  }

  const rec = payload.recommendation ? String(payload.recommendation).toLowerCase() : null;
  if (rec && !['approve', 'hold', 'reject'].includes(rec)) {
    throw new AppError("recommendation must be 'approve', 'hold' or 'reject'.", 400);
  }

  const communication = normalizeRating(payload.communication);
  const attitude = normalizeRating(payload.attitude);
  const finalRating = normalizeRating(payload.final_rating);

  const skills = Array.isArray(payload.skills) ? payload.skills : [];
  const normSkills = skills
    .filter((s) => (s?.label || '').trim())
    .map((s, i) => ({ skill_label: String(s.label).trim().slice(0, 150), rating: normalizeRating(s.rating), remark: (s.remark || '').trim().slice(0, 255) || null, sort_order: i }));

  // Before the claim below, so a refused submit does not use up the link.
  if (card.card_type !== 'hr') assertSkillsComplete(skills);

  // avg_score = mean of all provided numeric ratings (skills + the three fixed).
  const nums = [...normSkills.map((s) => s.rating), communication, attitude, finalRating].filter((n) => n !== null);
  const avg = nums.length ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100 : null;

  const updated = await prisma.$transaction(async (tx) => {
    // CLAIM the card before writing anything.
    //
    // The status check above is a read, and this is a public no-login page: a
    // double-click on a slow connection sends two submits that both pass it.
    // Both then wrote skill rows, both stamped the card, and both went on to
    // write an audit note and fan out a notification to every recruiter — so a
    // single interviewer's feedback arrived twice, with the later payload
    // silently overwriting the earlier.
    //
    // Flipping pending → submitted conditionally means exactly one caller can
    // win; the loser's whole transaction rolls back and it gets the same 409 a
    // sequential re-submit would have received.
    const claim = await tx.rpa_interview_scorecard.updateMany({
      where: { id: card.id, status: { not: 'submitted' } },
      data: { status: 'submitted', submitted_at: new Date(), submitted_ip: ip },
    });
    if (claim.count !== 1) {
      throw new AppError('This scorecard has already been submitted.', 409);
    }

    // Replace skill rows with the submitted set.
    await tx.rpa_interview_scorecard_skill.deleteMany({ where: { scorecard_id: card.id } });
    if (normSkills.length) {
      await tx.rpa_interview_scorecard_skill.createMany({
        data: normSkills.map((s) => ({ ...s, scorecard_id: card.id })),
      });
    }
    return tx.rpa_interview_scorecard.update({
      where: { id: card.id },
      data: {
        communication,
        attitude,
        final_rating: finalRating,
        recommendation: rec,
        comments: (payload.comments || '').trim() || null,
        recording_url: (payload.recording_url || '').trim() || null,
        ...hrFieldsFrom(payload),
        avg_score: avg,
        // status / submitted_at / submitted_ip were set by the claim above.
        modified_at: new Date(),
      },
      include: { rpa_interview_scorecard_skill: { orderBy: { sort_order: 'asc' } } },
    });
  });

  // Note it on the journey.
  await prisma.rpa_pipeline_stage_events.create({
    data: {
      pipeline_id: card.pipeline_id,
      stage_key: card.stage_key,
      event_type: 'note',
      notes: `Scorecard submitted by ${card.recipient_email}${rec ? ` — recommends ${rec}` : ''}${avg !== null ? ` (avg ${avg})` : ''}`,
    },
  });

  // Notify the team: the round is unblocked and the recruiter can now set the
  // official outcome. This is the "HR notified on submission" the old MS Forms
  // + Power Automate flow did natively (03-DEVELOPMENT-PLAN.md §M3).
  const stageLabel = await stageLabelFor(card.stage_key);
  await notify({
    type: NOTIFICATION_TYPES.INTERVIEW_FEEDBACK_RECEIVED,
    title: `Feedback received — ${stageLabel}`,
    description: `${card.recipient_email}${rec ? ` recommends ${rec}` : ' submitted a scorecard'}${avg !== null ? ` · avg ${avg}/5` : ''} — ready for your decision`,
    pipelineId: card.pipeline_id,
    meta: { stage_key: card.stage_key, recommendation: rec, avg_score: avg },
  });

  // L14: and the recruitment mailbox by email. Not awaited: the interviewer's
  // submission has succeeded, and a slow or failing mailbox must not hold up
  // the page they are waiting on.
  sendFeedbackReceivedEmail({
    card, stageLabel, recommendation: rec, avg, comments: updated.comments, submittedAt: updated.submitted_at,
  }).catch(() => {});

  logger.info(`Scorecard submitted: card ${card.id} (schedule ${card.schedule_id}) by ${card.recipient_email}.`);
  return serializeCard(updated);
}

const RECOMMENDATION_WORDS = Object.freeze({
  approve: 'Move forward', hold: 'Hold', reject: 'Reject',
});

/**
 * "Feedback received: <candidate> · <round>" to the recruitment mailbox (L14,
 * Harish 23 Oct). Recipients: flow key `scorecardSubmitted` (Settings › Email
 * recipients); wording: the editable "Interview Feedback Received" template.
 * The in-app bell (notify above) is unchanged. Never throws.
 *
 * @returns {Promise<boolean>} true when sent
 */
export async function sendFeedbackReceivedEmail({ card, stageLabel, recommendation, avg, comments, submittedAt }) {
  try {
    const { to, cc } = resolveRecipients('scorecardSubmitted');
    if (!to) return false;
    const journey = await prisma.rpa_candidate_pipeline.findUnique({
      where: { id: BigInt(card.pipeline_id) },
      select: {
        rpa_shortlisted_candidates: {
          select: { candidate_name: true, position_applied: true, mrf: { select: { position_hiring_for: true } } },
        },
      },
    });
    const s = journey?.rpa_shortlisted_candidates;
    const rendered = await renderInterviewTemplate(INTERVIEW_EMAIL_TEMPLATE_NAMES.feedbackReceived, {
      candidate_name: s?.candidate_name || 'the candidate',
      stage_label: stageLabel,
      interviewer: card.recipient_name || card.recipient_email || 'The interviewer',
      position: s?.mrf?.position_hiring_for || s?.position_applied || 'the role',
      recommendation: RECOMMENDATION_WORDS[recommendation] || 'Not given',
      avg_score: avg !== null && avg !== undefined ? `${avg} / 5` : 'Not scored',
      submitted_at: fmtDateTimeIst(submittedAt || new Date()),
      comments: comments || '—',
      candidate_link: `${config.cors.frontendUrl}/pipeline?candidate=${card.pipeline_id}`,
    });
    await sendGraphEmail({ sender: config.microsoft.defaultSender, to, cc, subject: rendered.subject, html: rendered.html });
    await prisma.rpa_email_log.create({
      data: {
        email_type: 'scorecard_submitted',
        recipient_email: to,
        recipient_name: 'Recruitment team',
        subject: rendered.subject,
        body_html: rendered.html,
        reference_id: Number(card.pipeline_id),
        sent_at: new Date(),
      },
    }).catch((err) => logger.warn(`Feedback-received email sent but not logged: ${err.message}`));
    return true;
  } catch (err) {
    logger.warn(`Feedback-received email for scorecard ${card?.id} failed: ${err.message}`);
    return false;
  }
}

/**
 * Per-candidate scorecard report: every SUBMITTED scorecard grouped by round,
 * plus an overall sum/average across the interview rounds (Tech1..CEO). Feeds
 * the drawer report panel and future analytics.
 *
 * Rounds still WAITING on their interviewer come back separately in
 * `pending_rounds`. The report used to show submitted cards and nothing else, so
 * "Rounds scored: 2" looked identical whether the third round had never been run
 * or had been held and was sitting on an interviewer who had not filled the form
 * in. Whoever makes the decision at a later round could not tell those apart —
 * and rounds do get approved before their scorecard lands, because Approve /
 * Reject is not gated on it.
 *
 * @param {number} pipelineId
 */
export async function getCandidateScorecardReport(pipelineId) {
  const [cards, outstanding] = await Promise.all([
    prisma.rpa_interview_scorecard.findMany({
      where: { pipeline_id: BigInt(pipelineId), status: SCORECARD_STATUS.SUBMITTED },
      include: { rpa_interview_scorecard_skill: { orderBy: { sort_order: 'asc' } } },
      orderBy: [{ stage_key: 'asc' }, { submitted_at: 'asc' }],
    }),
    prisma.rpa_interview_scorecard.findMany({
      where: {
        pipeline_id: BigInt(pipelineId),
        status: { in: [SCORECARD_STATUS.PENDING, SCORECARD_STATUS.EXPIRED] },
      },
      orderBy: [{ stage_key: 'asc' }, { sent_at: 'asc' }],
    }),
  ]);

  // One lookup of all stage labels rather than per-row.
  const stageRows = await prisma.rpa_pipeline_stages.findMany({ select: { stage_key: true, label: true } });
  const labelByKey = Object.fromEntries(stageRows.map((r) => [r.stage_key, r.label]));

  const rounds = cards.map((c) => {
    const s = serializeCard(c);
    return {
      scorecard_id: s.id,
      // The booking it belongs to: the drawer splits a re-done stage's cards
      // into this attempt and earlier attempts by it (L02-C).
      schedule_id: s.schedule_id ?? null,
      stage_key: s.stage_key,
      stage_label: labelByKey[s.stage_key] || s.stage_key,
      card_type: s.card_type,
      recipient_email: s.recipient_email,
      recipient_role: s.recipient_role,
      recommendation: s.recommendation,
      avg_score: s.avg_score,
      communication: s.communication,
      attitude: s.attitude,
      final_rating: s.final_rating,
      comments: s.comments,
      recording_url: s.recording_url,
      submitted_at: s.submitted_at,
      skills: s.rpa_interview_scorecard_skill.map((sk) => ({ label: sk.skill_label, rating: sk.rating, remark: sk.remark })),
      // The HR round captures a whole different field set; only attach it there
      // so technical rounds don't carry 15 null keys.
      ...(s.card_type === 'hr' ? { hr: Object.fromEntries(HR_TEXT_FIELDS.map((f) => [f, s[f]])) } : {}),
    };
  });

  // Rounds still owed a scorecard. `expired` is computed rather than trusted:
  // pending → expired is applied LAZILY, on open (see SCORECARD_STATUS), so a
  // link nobody ever clicked keeps status='pending' long past its TTL.
  const now = Date.now();
  const pendingRounds = outstanding.map((c) => ({
    scorecard_id: Number(c.id),
    stage_key: c.stage_key,
    stage_label: labelByKey[c.stage_key] || c.stage_key,
    recipient_email: c.recipient_email,
    recipient_role: c.recipient_role,
    sent_at: c.sent_at,
    // sent_at is stamped only once Graph accepts the message, so a null here
    // means the link never actually reached anyone — a different problem from
    // an interviewer who simply hasn't got round to it.
    delivered: Boolean(c.sent_at),
    expires_at: c.token_expires_at,
    expired: c.status === SCORECARD_STATUS.EXPIRED
      || (c.token_expires_at ? new Date(c.token_expires_at).getTime() <= now : false),
  }));

  const scored = rounds.map((r) => r.avg_score).filter((n) => n !== null && n !== undefined);
  const sum = scored.length ? Math.round(scored.reduce((a, b) => a + b, 0) * 100) / 100 : null;
  const average = scored.length ? Math.round((sum / scored.length) * 100) / 100 : null;

  return {
    pipeline_id: Number(pipelineId),
    rounds,
    pending_rounds: pendingRounds,
    overall: { count: scored.length, sum, average, outstanding: pendingRounds.length },
    consolidated_feedback: buildConsolidatedFeedback(rounds, { average, outstanding: pendingRounds.length }),
  };
}

/**
 * The consolidated feedback block: every interviewer's verdict on one candidate,
 * as a single readable passage.
 *
 * Whoever makes the final call — the CEO round, or HR writing the offer — has
 * until now had to open each round's card in turn and hold the picture in their
 * head. The data was all there; nothing assembled it. That assembly is the whole
 * feature, so it lives here next to the report it summarises rather than being
 * rebuilt in the drawer, the email templates and anywhere else that needs it.
 *
 * Returns null when nothing has been submitted yet — an empty summary is worse
 * than none, because it reads as "no concerns raised".
 *
 * @param {Array<object>} rounds - the serialized rounds above
 * @param {{average: number|null, outstanding?: number}} overall
 * @returns {{summary: string, lines: Array<object>, recommendation_counts: object}|null}
 */
export function buildConsolidatedFeedback(rounds, { average, outstanding = 0 }) {
  if (!rounds.length) return null;

  // Count the explicit recommendations, so "3 of 4 interviewers said hire" can
  // be stated rather than inferred from prose.
  const recommendationCounts = {};
  for (const r of rounds) {
    if (!r.recommendation) continue;
    recommendationCounts[r.recommendation] = (recommendationCounts[r.recommendation] || 0) + 1;
  }

  const lines = rounds.map((r) => {
    // Strongest signals first: what they concluded, then how they scored it,
    // then what they actually wrote.
    const parts = [];
    if (r.recommendation) parts.push(`Recommendation: ${r.recommendation}`);
    if (r.avg_score !== null && r.avg_score !== undefined) parts.push(`Score: ${r.avg_score}`);
    if (r.final_rating !== null && r.final_rating !== undefined) parts.push(`Overall rating: ${r.final_rating}`);

    const weakSkills = (r.skills || [])
      .filter((s) => s.rating !== null && s.rating !== undefined && s.rating <= 2)
      .map((s) => s.skill_label || s.label)
      .filter(Boolean);

    return {
      stage_key: r.stage_key,
      stage_label: r.stage_label,
      interviewer: r.recipient_email,
      role: r.recipient_role,
      recommendation: r.recommendation || null,
      avg_score: r.avg_score ?? null,
      comments: (r.comments || '').trim() || null,
      // Surfaced separately because a low skill rating is the thing a later
      // interviewer most wants to probe, and it is easy to miss inside a card.
      concerns: weakSkills,
      headline: `${r.stage_label} — ${parts.join(' · ') || 'submitted, no ratings given'}`,
      submitted_at: r.submitted_at,
    };
  });

  const verdict = Object.entries(recommendationCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${n}× ${k}`)
    .join(', ');

  const summaryParts = [
    `${rounds.length} interview${rounds.length === 1 ? '' : 's'} scored`,
    average !== null ? `average ${average}` : null,
    verdict || null,
    // Stated in the headline, not just further down: an average over 2 of 3
    // rounds should never be read as if it were the whole picture.
    outstanding > 0 ? `${outstanding} awaiting feedback` : null,
  ].filter(Boolean);

  return {
    summary: summaryParts.join(' · '),
    lines,
    recommendation_counts: recommendationCounts,
  };
}
