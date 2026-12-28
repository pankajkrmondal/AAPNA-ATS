/**
 * scorecardSkills.js: the skill rule on the technical / CEO scorecard.
 *
 * Skills 1-3 are required and 4-5 optional, as on the Interview Evaluation
 * Format the in-app form replaced. The HR card has no skills, so callers skip
 * it. The form applies the same rule (frontend InterviewScorecard.jsx).
 */
import AppError from './AppError.js';

export const REQUIRED_SKILLS = 3;
export const MAX_SKILLS = 5;

/**
 * Throws a 400 unless 3 to 5 skills are given, each with a name and a rating.
 * Fully blank rows are ignored; a half-filled one is refused, not dropped.
 *
 * @param {Array<{label?: string, rating?: number|string|null, remark?: string}>} skills
 */
export function assertSkillsComplete(skills) {
  const hasLabel = (s) => Boolean(String(s?.label ?? '').trim());
  const hasRating = (s) => s?.rating !== null && s?.rating !== undefined && s?.rating !== '';
  const filled = skills.filter((s) => hasLabel(s) || hasRating(s) || String(s?.remark ?? '').trim());

  if (filled.length > MAX_SKILLS) {
    throw new AppError(`A scorecard can have at most ${MAX_SKILLS} skills.`, 400);
  }
  if (filled.length < REQUIRED_SKILLS || filled.some((s) => !hasLabel(s) || !hasRating(s))) {
    throw new AppError(`Please give a name and a rating for at least ${REQUIRED_SKILLS} skills, and for any other skill you add.`, 400);
  }
}
