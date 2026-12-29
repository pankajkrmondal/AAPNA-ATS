/**
 * Block B — M3a Interview Scheduling and Interviewer Scorecards.
 * Run: node --test src/tests/integration/schedulingAndScorecard.test.js
 *
 * Covers SCHED-02, 03, 04, 05, 08, 09, 10, 12, 13, 14, 15, 16, 17, 18.
 *
 * NOT covered here — recorded as Manual in the results doc because they need a
 * real Teams/Outlook round trip or a human reading a mailbox:
 *   SCHED-01 (calendar event + Teams meeting actually created)
 *   SCHED-06/07 (reschedule/cancel email wording, one-email-per-side)
 *   SCHED-11 (occurrence sweep + Graph attendance — also gated on the pending
 *             IT grant; see readiness assessment B4)
 *   SCHED-19 (reminder job timing window)
 *
 * ⚠ PANEL EMAIL IS NOT REDIRECTED. interviewScheduledPanel / scorecardInvite are
 * in OPERATOR_ADDRESSED (emailRecipients.js:159), so whatever interviewer
 * address these tests use receives REAL mail. They use the supplied test
 * mailbox for exactly that reason — never a colleague's address.
 *
 * ⚠ 2026-08-25: SCHED-05/08/09/10 and the scorecard cases moved from the Client
 * round to the CEO round, because the Client Interview is now arranged offline
 * and is no longer bookable in-app. They previously used 'client' precisely
 * BECAUSE it sent nothing, so these cases now send real panel mail on every run
 * where they did not before.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

import prisma from '../../config/database.js';
import { disconnectRedis } from '../../config/redis.js';
import { createPipelineJourney, setStageOutcome } from '../../services/pipeline.service.js';
import {
  scheduleInterviewRound,
  markInterviewOccurrence,
  getLiveSchedule,
  stageSendsInvites,
  isSchedulableStage,
  parseInterviewerEmails,
  SCHEDULABLE_STAGES,
  OCCURRENCE_STATUS,
} from '../../services/interviewSchedule.service.js';
import {
  dispatchScorecards,
  getScorecardByToken,
  submitScorecardByToken,
  getCandidateScorecardReport,
  SCORECARD_STATUS,
} from '../../services/interviewScorecard.service.js';
import { FIXTURE_TAG, CANDIDATE_EMAIL } from '../helpers/fixture.js';

// Fixture journeys carry no Zeko/assessment/scorecard score, so an approval
// needs the "approve without score" note since N25.
const NO_SCORE_NOTE = 'Approved by the integration test without a score (N25).';

const ACTED_BY = 2;
/** Panel address — receives REAL mail (see header). */
const INTERVIEWER = 'claudepankajmondal@gmail.com';

const createdJourneys = [];
const createdCvs = [];
let mrfSingleId;

const futureAt = (hoursAhead) => new Date(Date.now() + hoursAhead * 3600 * 1000);

async function makeJourney(name) {
  const cv = await prisma.rpa_cv.create({
    data: {
      Name: `${name} ${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      EmailID: CANDIDATE_EMAIL, PositionApplied: 'RPA Developer',
      statusActive: 'Active', MetaData: FIXTURE_TAG,
      createdAt: new Date(), modifiedAt: new Date(),
    },
  });
  createdCvs.push(cv.id);
  const shortlist = await prisma.rpa_shortlisted_candidates.create({
    data: {
      cv_id: cv.id, mrf_id: mrfSingleId, candidate_name: cv.Name,
      candidate_email: CANDIDATE_EMAIL, position_applied: 'RPA Developer',
      shortlisted_by: 'phase3-testpass', recruiter_notes: FIXTURE_TAG,
    },
  });
  const journey = await createPipelineJourney({
    cvId: cv.id, mrfId: mrfSingleId, shortlistId: shortlist.id, source: 'screening_shortlist',
  });
  createdJourneys.push(BigInt(journey.id));
  return journey;
}

/** Walks a journey from zeko_hr up to the requested stage by approving. */
async function advanceTo(journeyId, targetStage) {
  const order = ['assessment', 'zeko_fn', 'tech1', 'tech2', 'tech3', 'hr_round', 'ceo', 'client'];
  for (const stage of order) {
    const row = await prisma.rpa_candidate_pipeline.findUnique({ where: { id: BigInt(journeyId) } });
    if (row.current_stage_key === targetStage) return;
    await setStageOutcome(journeyId, { outcomeKey: 'approved', notes: NO_SCORE_NOTE, actedBy: ACTED_BY });
    if (stage === targetStage) return;
  }
}

before(async () => {
  const mrf = await prisma.rpa_mrf.findFirst({
    where: { additional_information: { contains: FIXTURE_TAG }, number_of_positions: 1 }, select: { id: true },
  });
  assert.ok(mrf, 'Fixture MRF missing — run: node src/tests/helpers/fixture.js seed');
  mrfSingleId = mrf.id;
});

after(async () => {
  if (createdJourneys.length) {
    const cards = await prisma.rpa_interview_scorecard.findMany({
      where: { pipeline_id: { in: createdJourneys } }, select: { id: true },
    });
    if (cards.length) {
      await prisma.rpa_interview_scorecard_skill.deleteMany({ where: { scorecard_id: { in: cards.map((c) => c.id) } } });
    }
    await prisma.rpa_interview_scorecard.deleteMany({ where: { pipeline_id: { in: createdJourneys } } });
    await prisma.rpa_interview_schedule.deleteMany({ where: { pipeline_id: { in: createdJourneys } } });
    await prisma.rpa_pipeline_stage_events.deleteMany({ where: { pipeline_id: { in: createdJourneys } } });
    await prisma.rpa_notifications.deleteMany({ where: { pipeline_id: { in: createdJourneys } } });
    await prisma.rpa_candidate_pipeline.deleteMany({ where: { id: { in: createdJourneys } } });
  }
  if (createdCvs.length) {
    await prisma.rpa_email_messages.deleteMany({ where: { candidate_id: { in: createdCvs } } });
    await prisma.rpa_shortlisted_candidates.deleteMany({ where: { cv_id: { in: createdCvs } } });
    await prisma.rpa_cv.deleteMany({ where: { id: { in: createdCvs } } });
  }
  await prisma.$disconnect();
  try { await disconnectRedis(); } catch { /* already closed */ }
});

// ── The six rounds ────────────────────────────────────────────────────

describe('SCHED — the five schedulable rounds and their invite policy', () => {
  test('all five bookable rounds auto-invite; Client is not bookable at all', async () => {
    const keys = Object.keys(SCHEDULABLE_STAGES);
    assert.deepEqual(keys, ['tech1', 'tech2', 'tech3', 'hr_round', 'ceo']);
    for (const k of keys) {
      assert.equal(stageSendsInvites(k), true, `${k} must auto-invite`);
    }
    // The Client Interview is arranged offline and only marked in the app
    // (2026-08-25), so it is no longer bookable here.
    assert.equal(isSchedulableStage('client'), false, 'the Client round is not booked in-app');
    assert.equal(isSchedulableStage('documents'), false);
    assert.equal(isSchedulableStage('offer'), false);
  });

  test('the Client round never generates anything outward, bookable or not (Q14)', async () => {
    // This must hold independently of SCHEDULABLE_STAGES: historical bookings
    // exist, and this switch is what stops a scorecard link, an invite or a
    // reminder reaching the client. Deriving it from the (now absent) stage
    // entry would silently flip it to true — the exact bug this guards.
    assert.equal(stageSendsInvites('client'), false, 'the Client round must never auto-invite (Q14)');
  });
});

// ── SCHED-04 — input validation ───────────────────────────────────────

describe('SCHED-04 — invalid interviewer email / past date', () => {
  test('a malformed interviewer address is refused', async () => {
    const journey = await makeJourney('SCHED04a');
    await advanceTo(journey.id, 'tech1');

    await assert.rejects(
      () => scheduleInterviewRound(journey.id, {
        stageKey: 'tech1', startAt: futureAt(48), interviewerEmail: 'not-an-email', actedBy: ACTED_BY,
      }),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /Not a valid email address/);
        return true;
      }
    );
  });

  test('no interviewer address at all is refused', async () => {
    const journey = await makeJourney('SCHED04b');
    await advanceTo(journey.id, 'tech1');

    await assert.rejects(
      () => scheduleInterviewRound(journey.id, {
        stageKey: 'tech1', startAt: futureAt(48), interviewerEmail: '', actedBy: ACTED_BY,
      }),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /At least one interviewer's email is required/);
        return true;
      }
    );
  });

  test('a start time in the past is refused', async () => {
    const journey = await makeJourney('SCHED04c');
    await advanceTo(journey.id, 'tech1');

    await assert.rejects(
      () => scheduleInterviewRound(journey.id, {
        stageKey: 'tech1', startAt: new Date(Date.now() - 3600 * 1000), interviewerEmail: INTERVIEWER, actedBy: ACTED_BY,
      }),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /in the past/);
        return true;
      }
    );
  });

  test('parseInterviewerEmails splits a comma list and reports the invalid ones', () => {
    const ok = parseInterviewerEmails('a@b.com, c@d.com');
    assert.deepEqual(ok.emails, ['a@b.com', 'c@d.com']);
    assert.deepEqual(ok.invalid, []);

    const bad = parseInterviewerEmails('a@b.com, nope');
    assert.deepEqual(bad.invalid, ['nope']);
  });
});

// ── SCHED-03 — off-stage scheduling ───────────────────────────────────

describe('SCHED-03 — scheduling a round the candidate is not on', () => {
  test('booking tech2 while the candidate sits on tech1 is refused', async () => {
    const journey = await makeJourney('SCHED03');
    await advanceTo(journey.id, 'tech1');

    await assert.rejects(
      () => scheduleInterviewRound(journey.id, {
        stageKey: 'tech2', startAt: futureAt(48), interviewerEmail: INTERVIEWER, actedBy: ACTED_BY,
      }),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /not currently on/);
        return true;
      }
    );
  });
});

// ── SCHED-02 — the Client round sends nothing ─────────────────────────

describe('SCHED-02 — the Client round is arranged offline, never by the ATS', () => {
  test('the client round cannot be booked in-app and sends no email', async () => {
    const journey = await makeJourney('SCHED02');
    await advanceTo(journey.id, 'client');

    const emailsBefore = await prisma.rpa_email_messages.count({ where: { candidate_id: { in: createdCvs } } });

    // 2026-08-25: RT arranges the client interview directly with the client and
    // the app only marks the round, so booking it is refused outright rather
    // than recorded-but-silent as it used to be.
    await assert.rejects(
      () => scheduleInterviewRound(journey.id, {
        stageKey: 'client', startAt: futureAt(72), interviewerEmail: INTERVIEWER, actedBy: ACTED_BY,
      }),
      (err) => {
        assert.equal(err.statusCode, 400);
        return true;
      }
    );

    const emailsAfter = await prisma.rpa_email_messages.count({ where: { candidate_id: { in: createdCvs } } });
    assert.equal(emailsAfter, emailsBefore, 'the Client round must send NO email (Q14)');
  });

  test('a legacy client booking marked held dispatches NO scorecard (Q14)', async () => {
    // Bookings made before in-app booking was withdrawn still exist. The
    // interviewer address on one of them is plausibly the CLIENT's own, so
    // dispatching a scorecard link would email the client — exactly what Q14
    // forbids, and what dispatchScorecards() used to do.
    const journey = await makeJourney('SCHED02L');
    await advanceTo(journey.id, 'client');

    const legacy = await prisma.rpa_interview_schedule.create({
      data: {
        pipeline_id: BigInt(journey.id),
        stage_key: 'client',
        interviewer_email: INTERVIEWER,
        scheduled_start_at: futureAt(-4),
        scheduled_end_at: futureAt(-3),
        status: 'scheduled',
        created_by: ACTED_BY,
      },
    });

    const emailsBefore = await prisma.rpa_email_messages.count({ where: { candidate_id: { in: createdCvs } } });

    await markInterviewOccurrence(Number(legacy.id), {
      outcome: OCCURRENCE_STATUS.HELD, source: 'manual', actedBy: ACTED_BY,
    });

    const cards = await prisma.rpa_interview_scorecard.count({ where: { schedule_id: legacy.id } });
    assert.equal(cards, 0, 'a client round must never dispatch a scorecard');

    const emailsAfter = await prisma.rpa_email_messages.count({ where: { candidate_id: { in: createdCvs } } });
    assert.equal(emailsAfter, emailsBefore, 'nothing may be emailed for a client round');
  });
});

// ── SCHED-05 — one live booking per stage ─────────────────────────────

describe('SCHED-05 — only one live booking per round', () => {
  test('a second booking on the same round without cancelling is refused', async () => {
    const journey = await makeJourney('SCHED05');
    // Was 'client' (chosen for producing no email noise) until 2026-08-25, when
    // that round stopped being bookable in-app. These now run on 'ceo' and DO
    // send real panel mail to INTERVIEWER — see the header warning.
    await advanceTo(journey.id, 'ceo');

    await scheduleInterviewRound(journey.id, {
      stageKey: 'ceo', startAt: futureAt(48), interviewerEmail: INTERVIEWER, actedBy: ACTED_BY,
    });

    await assert.rejects(
      () => scheduleInterviewRound(journey.id, {
        stageKey: 'ceo', startAt: futureAt(72), interviewerEmail: INTERVIEWER, actedBy: ACTED_BY,
      }),
      (err) => {
        assert.equal(err.statusCode, 409);
        assert.equal(err.message, 'This round already has a scheduled interview. Cancel it first to rebook.');
        return true;
      }
    );
  });
});

// ── SCHED-08 / 09 / 10 — occurrence ───────────────────────────────────

describe('SCHED-08 / 09 / 10 — occurrence verdicts', () => {
  test('SCHED-08: held completes the booking and dispatches a scorecard', async () => {
    const journey = await makeJourney('SCHED08');
    await advanceTo(journey.id, 'ceo');
    const booking = await scheduleInterviewRound(journey.id, {
      stageKey: 'ceo', startAt: futureAt(2), interviewerEmail: INTERVIEWER, actedBy: ACTED_BY,
    });

    await markInterviewOccurrence(booking.id, {
      outcome: OCCURRENCE_STATUS.HELD, source: 'manual', actedBy: ACTED_BY,
    });

    const row = await prisma.rpa_interview_schedule.findUnique({ where: { id: BigInt(booking.id) } });
    assert.equal(row.occurrence_status, 'held');

    const cards = await prisma.rpa_interview_scorecard.findMany({ where: { schedule_id: BigInt(booking.id) } });
    assert.ok(cards.length >= 1, 'a held interview must dispatch at least one scorecard');
    assert.ok(cards[0].token, 'each card carries a unique token');
    const after = await prisma.rpa_interview_schedule.findUnique({ where: { id: BigInt(booking.id) } });
    assert.ok(after.scorecard_dispatched_at, 'scorecard_dispatched_at must be stamped (single-fire marker)');
  });

  test('SCHED-09: a no-show dispatches NO scorecard and does not auto-reject the candidate', async () => {
    const journey = await makeJourney('SCHED09');
    await advanceTo(journey.id, 'ceo');
    const stageBefore = await prisma.rpa_candidate_pipeline.findUnique({ where: { id: BigInt(journey.id) } });

    const booking = await scheduleInterviewRound(journey.id, {
      stageKey: 'ceo', startAt: futureAt(2), interviewerEmail: INTERVIEWER, actedBy: ACTED_BY,
    });
    await markInterviewOccurrence(booking.id, {
      outcome: OCCURRENCE_STATUS.NO_SHOW, source: 'manual', party: 'candidate',
      reason: 'Did not join', actedBy: ACTED_BY,
    });

    const row = await prisma.rpa_interview_schedule.findUnique({ where: { id: BigInt(booking.id) } });
    assert.equal(row.occurrence_status, 'no_show');
    assert.equal(row.no_show_party, 'candidate');

    const cards = await prisma.rpa_interview_scorecard.count({ where: { schedule_id: BigInt(booking.id) } });
    assert.equal(cards, 0, 'a no-show must NOT dispatch a scorecard');

    const stageAfter = await prisma.rpa_candidate_pipeline.findUnique({ where: { id: BigInt(journey.id) } });
    assert.equal(stageAfter.current_stage_key, stageBefore.current_stage_key, 'a human must decide — no auto-advance');
    assert.equal(stageAfter.current_stage_status, 'in_progress', 'a no-show must NOT auto-reject or auto-hold (Q9)');
  });

  test('SCHED-10: a repeated occurrence call is idempotent', async () => {
    const journey = await makeJourney('SCHED10');
    await advanceTo(journey.id, 'ceo');
    const booking = await scheduleInterviewRound(journey.id, {
      stageKey: 'ceo', startAt: futureAt(2), interviewerEmail: INTERVIEWER, actedBy: ACTED_BY,
    });

    await markInterviewOccurrence(booking.id, { outcome: OCCURRENCE_STATUS.HELD, source: 'manual', actedBy: ACTED_BY });
    const cardsAfterFirst = await prisma.rpa_interview_scorecard.count({ where: { schedule_id: BigInt(booking.id) } });

    const second = await markInterviewOccurrence(booking.id, {
      outcome: OCCURRENCE_STATUS.HELD, source: 'manual', actedBy: ACTED_BY,
    });
    assert.equal(second.alreadyResolved, true, 'the second call reports the existing verdict');

    const cardsAfterSecond = await prisma.rpa_interview_scorecard.count({ where: { schedule_id: BigInt(booking.id) } });
    assert.equal(cardsAfterSecond, cardsAfterFirst, 'scorecards must not be dispatched twice');
  });
});

// ── SCHED-12 / 13 / 14 / 15 / 16 / 17 — scorecards ────────────────────

/** The three skills every technical / CEO scorecard must carry. */
const SKILLS = [{ label: 'SQL', rating: 4 }, { label: 'UiPath', rating: 5 }, { label: 'APIs', rating: 4.5 }];

/** Books a CEO round, marks it held, and returns its first scorecard token. */
async function heldInterviewWithCard(name) {
  const journey = await makeJourney(name);
  await advanceTo(journey.id, 'ceo');
  const booking = await scheduleInterviewRound(journey.id, {
    stageKey: 'ceo', startAt: futureAt(2), interviewerEmail: INTERVIEWER, actedBy: ACTED_BY,
  });
  await markInterviewOccurrence(booking.id, { outcome: OCCURRENCE_STATUS.HELD, source: 'manual', actedBy: ACTED_BY });
  const card = await prisma.rpa_interview_scorecard.findFirst({ where: { schedule_id: BigInt(booking.id) } });
  assert.ok(card, 'precondition: a scorecard was dispatched');
  return { journey, booking, card };
}

describe('SCHED-12 / 13 — submit and double-submit', () => {
  test('SCHED-12: a valid submit stores ratings and computes avg_score', async () => {
    const { card } = await heldInterviewWithCard('SCHED12');

    const fetched = await getScorecardByToken(card.token);
    assert.ok(fetched, 'the public GET must resolve the token');

    const result = await submitScorecardByToken(card.token, {
      communication: 4, attitude: 5, final_rating: 4.5, recommendation: 'approve',
      comments: 'Automated test submission', skills: SKILLS,
    });
    assert.equal(result.status, SCORECARD_STATUS.SUBMITTED);
    // mean of 4, 5, 4.5 (the three fixed ratings) and 4, 5, 4.5 (the skills)
    assert.equal(Number(result.avg_score), 4.5);
    assert.equal(result.recommendation, 'approve');
  });

  test('SCHED-13: two simultaneous submits give one 200 and one 409', async () => {
    const { card } = await heldInterviewWithCard('SCHED13');

    const [a, b] = await Promise.allSettled([
      submitScorecardByToken(card.token, { communication: 4, attitude: 4, final_rating: 4, skills: SKILLS }),
      submitScorecardByToken(card.token, { communication: 2, attitude: 2, final_rating: 2, skills: SKILLS }),
    ]);

    const ok = [a, b].filter((r) => r.status === 'fulfilled');
    const bad = [a, b].filter((r) => r.status === 'rejected');
    assert.equal(ok.length, 1, `expected 1 winner, got ${ok.length}`);
    assert.equal(bad.length, 1, `expected 1 loser, got ${bad.length}`);
    assert.equal(bad[0].reason.statusCode, 409);
    assert.equal(bad[0].reason.message, 'This scorecard has already been submitted.');

    // Exactly one skill-row write / one card.
    const cards = await prisma.rpa_interview_scorecard.findMany({ where: { id: card.id } });
    assert.equal(cards[0].status, 'submitted');
  });
});

describe('SCHED-14 / 15 / 16 — expiry, no-show gate, rating range', () => {
  test('SCHED-14: an expired token flips to expired on open and refuses submit with 410', async () => {
    const { card } = await heldInterviewWithCard('SCHED14');
    await prisma.rpa_interview_scorecard.update({
      where: { id: card.id },
      data: { token_expires_at: new Date(Date.now() - 24 * 3600 * 1000) },
    });

    const beforeOpen = await prisma.rpa_interview_scorecard.findUnique({ where: { id: card.id } });
    assert.equal(beforeOpen.status, 'pending', 'stays pending in the DB until someone opens it (lazy)');

    await getScorecardByToken(card.token);
    const afterOpen = await prisma.rpa_interview_scorecard.findUnique({ where: { id: card.id } });
    assert.equal(afterOpen.status, 'expired', 'the first open performs the lazy transition');

    await assert.rejects(
      () => submitScorecardByToken(card.token, { communication: 3 }),
      (err) => {
        assert.equal(err.statusCode, 410);
        assert.equal(err.message, 'This scorecard link has expired.');
        return true;
      }
    );
  });

  test('SCHED-15: a scorecard on a no-show interview is refused', async () => {
    const { booking, card } = await heldInterviewWithCard('SCHED15');
    // Force the booking to no_show after the card was issued.
    await prisma.rpa_interview_schedule.update({
      where: { id: BigInt(booking.id) }, data: { occurrence_status: 'no_show' },
    });

    await assert.rejects(
      () => submitScorecardByToken(card.token, { communication: 3 }),
      (err) => {
        assert.equal(err.statusCode, 409);
        assert.equal(err.message, 'This interview was marked as not held, so no scorecard can be submitted.');
        return true;
      }
    );
  });

  test('SCHED-16: out-of-range ratings are refused; a non-0.5 step is ROUNDED not refused', async () => {
    const { card } = await heldInterviewWithCard('SCHED16');

    await assert.rejects(
      () => submitScorecardByToken(card.token, { final_rating: 6 }),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /Ratings must be between 0 and 5/);
        return true;
      }
    );
    await assert.rejects(
      () => submitScorecardByToken(card.token, { communication: -1 }),
      (err) => { assert.equal(err.statusCode, 400); return true; }
    );

    // Documented behaviour, recorded rather than asserted as "correct":
    // normalizeRating ROUNDS to the nearest 0.5 instead of rejecting. 2.3 -> 2.5.
    const ok = await submitScorecardByToken(card.token, { communication: 2.3, skills: SKILLS });
    assert.equal(Number(ok.communication), 2.5, '2.3 is rounded to 2.5, NOT rejected — see results doc');
  });

  test('SCHED-17: HR text fields are silently truncated, not refused', async () => {
    const { card } = await heldInterviewWithCard('SCHED17');
    const long = 'x'.repeat(400);

    const result = await submitScorecardByToken(card.token, {
      hr_notice_period: long, hr_timings: long, communication: 3, skills: SKILLS,
    });
    assert.equal(result.hr_notice_period.length, 100, 'capped at HR_FIELD_MAX (100)');
    assert.equal(result.hr_timings.length, 255, 'capped at HR_FIELD_MAX (255)');
  });
});

describe('Skills 1-3 required, 4-5 optional', () => {
  const five = [...SKILLS, { label: 'Git', rating: 3 }, { label: 'Docker', rating: 2.5 }];

  test('2 or 6 skills are refused without using up the link; 5 are saved in order', async () => {
    const { card } = await heldInterviewWithCard('SKILLS5');
    for (const skills of [SKILLS.slice(0, 2), [...five, { label: 'Extra', rating: 1 }]]) {
      await assert.rejects(
        () => submitScorecardByToken(card.token, { final_rating: 4, skills }),
        (err) => { assert.equal(err.statusCode, 400); return true; }
      );
    }
    const still = await prisma.rpa_interview_scorecard.findUnique({ where: { id: card.id } });
    assert.equal(still.status, SCORECARD_STATUS.PENDING);

    const result = await submitScorecardByToken(card.token, { final_rating: 4, skills: five });
    assert.deepEqual(result.rpa_interview_scorecard_skill.map((s) => s.skill_label), five.map((s) => s.label));
  });

  test('an HR card needs no skills', async () => {
    const { card } = await heldInterviewWithCard('SKILLSHR');
    await prisma.rpa_interview_scorecard.update({ where: { id: card.id }, data: { card_type: 'hr' } });
    const result = await submitScorecardByToken(card.token, { final_rating: 4 });
    assert.equal(result.status, SCORECARD_STATUS.SUBMITTED);
  });
});

// ── SCHED-18 — consolidated report ────────────────────────────────────

describe('SCHED-18 — consolidated feedback report', () => {
  test('only submitted cards appear, grouped by round, with an overall average', async () => {
    const { journey, card } = await heldInterviewWithCard('SCHED18');
    await submitScorecardByToken(card.token, {
      communication: 4, attitude: 4, final_rating: 4, recommendation: 'approve',
      skills: [{ label: 'SQL', rating: 2 }, { label: 'UiPath', rating: 5 }, { label: 'APIs', rating: 4 }],
    });

    const report = await getCandidateScorecardReport(journey.id);
    assert.ok(report, 'a report must be produced');
    assert.ok(report.overall, 'it carries an overall block');
    assert.ok(Number(report.overall.average) > 0, 'the overall average is computed');

    const rounds = report.rounds || report.by_round || [];
    assert.ok(rounds.length >= 1, 'at least one round is represented');
  });
});
