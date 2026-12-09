/**
 * Pure authorization and validation helpers for course analytics. Keeping
 * these free of database imports lets the rules be unit tested without
 * PostgreSQL and keeps tenant scoping explicit at the handler boundary.
 */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const DEFAULT_ENGAGEMENT_DAYS = 30;
export const MAX_ENGAGEMENT_DAYS = 365;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

/**
 * Course analytics are visible to an administrator in the course's
 * organization or to the teacher who owns the course. Route-level role checks
 * remain, but ownership must also be enforced here because a teacher in another
 * organization must not read a course they do not own.
 */
export function canViewCourseAnalytics(
  role: string | undefined,
  userId: string | undefined,
  teacherId: string | null | undefined,
): boolean {
  if (!role || !userId) return false;
  if (role === 'admin') return true;
  return role === 'teacher' && Boolean(teacherId) && teacherId === userId;
}

/** Parses the `days` window for engagement, bounding it to a sane range. */
export function parseEngagementDays(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    return DEFAULT_ENGAGEMENT_DAYS;
  }
  const days =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number(value)
        : Number.NaN;
  if (!Number.isInteger(days) || days < 1 || days > MAX_ENGAGEMENT_DAYS) {
    throw new Error(`days must be an integer between 1 and ${MAX_ENGAGEMENT_DAYS}`);
  }
  return days;
}

/** Percent of max points, rounded to two decimals; null when ungraded. */
export function scorePercent(
  grade: number | string | null | undefined,
  maxPoints: number | string | null | undefined,
): number | null {
  const score = Number(grade);
  const max = Number(maxPoints);
  if (grade === null || grade === undefined || !Number.isFinite(score)) return null;
  if (!Number.isFinite(max) || max <= 0) return null;
  return Math.round((Math.min(Math.max(score, 0), max) / max) * 10000) / 100;
}

// ---------------------------------------------------------------------------
// Organization KPI reporting
// ---------------------------------------------------------------------------

/** Ratio as a percentage rounded to two decimals; null when undefined. */
export function ratePercent(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return null;
  }
  return Math.round((numerator / denominator) * 10000) / 100;
}

/** Raw counts collected from persisted tables; rates are derived, not stored. */
export interface KpiCounts {
  totalUsers: number;
  verifiedUsers: number;
  dau: number;
  mau: number;
  activeUsersInWindow: number;
  totalCourses: number;
  activeCourses: number;
  totalEnrollments: number;
  completedEnrollments: number;
  activeAssignments: number;
  expectedSubmissions: number;
  submissions: number;
  onTimeSubmissions: number;
  assessmentAttempts: number;
  assessmentPassed: number;
}

export interface OrganizationKpis {
  days: number;
  generatedAt: string;
  window: { from: string; to: string };
  definitions: {
    dau: string;
    mau: string;
    courseCompletionRate: string;
    assignmentSubmissionRate: string;
    assessmentPassRate: string;
  };
  users: {
    total: number;
    verified: number;
    dau: number;
    mau: number;
    activeInWindow: number;
  };
  courses: { total: number; active: number };
  enrollments: {
    total: number;
    completed: number;
    completionRate: number | null;
  };
  assignments: {
    active: number;
    expectedSubmissions: number;
    submissions: number;
    onTimeSubmissions: number;
    submissionRate: number | null;
    onTimeRate: number | null;
  };
  assessments: {
    attempts: number;
    passed: number;
    passRate: number | null;
  };
}

/**
 * Composes the KPI report from raw counts. DAU counts distinct users who
 * created an authentication session since UTC midnight; MAU uses a fixed
 * 30-day window. Completion is enrollment status 'completed'; submission rates
 * use active enrollments per active assignment as the expected denominator;
 * pass rate covers submitted quiz attempts only.
 */
export function composeKpis(
  counts: KpiCounts,
  days: number,
  now: Date = new Date(),
): OrganizationKpis {
  const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return {
    days,
    generatedAt: now.toISOString(),
    window: { from: from.toISOString(), to: now.toISOString() },
    definitions: {
      dau: 'Distinct users with an authentication session created since UTC midnight',
      mau: 'Distinct users with an authentication session created in the last 30 days',
      courseCompletionRate: 'Enrollments with status completed / all enrollments',
      assignmentSubmissionRate: 'Submissions / (active assignments x active enrollments)',
      assessmentPassRate: 'Submitted quiz attempts marked passed / all submitted attempts',
    },
    users: {
      total: counts.totalUsers,
      verified: counts.verifiedUsers,
      dau: counts.dau,
      mau: counts.mau,
      activeInWindow: counts.activeUsersInWindow,
    },
    courses: { total: counts.totalCourses, active: counts.activeCourses },
    enrollments: {
      total: counts.totalEnrollments,
      completed: counts.completedEnrollments,
      completionRate: ratePercent(counts.completedEnrollments, counts.totalEnrollments),
    },
    assignments: {
      active: counts.activeAssignments,
      expectedSubmissions: counts.expectedSubmissions,
      submissions: counts.submissions,
      onTimeSubmissions: counts.onTimeSubmissions,
      submissionRate: ratePercent(counts.submissions, counts.expectedSubmissions),
      onTimeRate: ratePercent(counts.onTimeSubmissions, counts.expectedSubmissions),
    },
    assessments: {
      attempts: counts.assessmentAttempts,
      passed: counts.assessmentPassed,
      passRate: ratePercent(counts.assessmentPassed, counts.assessmentAttempts),
    },
  };
}
