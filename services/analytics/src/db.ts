import {
  getDb,
  assignments,
  courses,
  enrollments,
  sessions,
  submissions,
  users,
} from '@edunet/database';
import { and, avg, count, eq, isNull, sql } from 'drizzle-orm';
import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { KpiCounts } from './policy';

/**
 * Read-only projections of assessment-owned tables. The assessments service
 * owns these tables; analytics only reads aggregate counts for KPI reporting
 * and never writes. Column set is limited to what the KPI query needs.
 */
const kpiQuizzes = pgTable('quizzes', {
  id: uuid('id').primaryKey(),
  courseId: uuid('course_id').notNull(),
  isActive: text('is_active'),
  deletedAt: timestamp('deleted_at'),
});

const kpiQuizAttempts = pgTable('quiz_attempts', {
  id: uuid('id').primaryKey(),
  quizId: uuid('quiz_id').notNull(),
  studentId: uuid('student_id').notNull(),
  submittedAt: timestamp('submitted_at'),
  passed: text('passed'),
  deletedAt: timestamp('deleted_at'),
});

/**
 * Every analytics query is scoped by course id AND the caller's organization.
 * Handlers additionally enforce course ownership, so this is defence in depth
 * against cross-tenant IDOR if a route check regresses.
 */
function courseScope(courseId: string, organizationId: string) {
  return and(
    eq(courses.id, courseId),
    eq(courses.organizationId, organizationId),
    isNull(courses.deletedAt),
  );
}

export async function findCourseForAnalytics(
  courseId: string,
  organizationId: string,
): Promise<{ id: string; teacherId: string } | null> {
  const [course] = await getDb()
    .select({ id: courses.id, teacherId: courses.teacherId })
    .from(courses)
    .where(courseScope(courseId, organizationId))
    .limit(1);
  return course ?? null;
}

export async function getCourseAnalytics(courseId: string, organizationId: string) {
  const db = getDb();

  const enrollmentCount = await db
    .select({ count: count() })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(and(courseScope(courseId, organizationId), isNull(enrollments.deletedAt)));

  const assignmentCount = await db
    .select({ count: count() })
    .from(assignments)
    .innerJoin(courses, eq(assignments.courseId, courses.id))
    .where(and(courseScope(courseId, organizationId), isNull(assignments.deletedAt)));

  const submissionScope = and(
    courseScope(courseId, organizationId),
    isNull(assignments.deletedAt),
    isNull(submissions.deletedAt),
  );

  const submissionsCount = await db
    .select({ count: count() })
    .from(submissions)
    .innerJoin(assignments, eq(submissions.assignmentId, assignments.id))
    .innerJoin(courses, eq(assignments.courseId, courses.id))
    .where(submissionScope);

  const gradedSubmissions = await db
    .select({ count: count() })
    .from(submissions)
    .innerJoin(assignments, eq(submissions.assignmentId, assignments.id))
    .innerJoin(courses, eq(assignments.courseId, courses.id))
    .where(and(submissionScope, sql`${submissions.grade} is not null`));

  const averageGrade = await db
    .select({ avg: avg(submissions.grade) })
    .from(submissions)
    .innerJoin(assignments, eq(submissions.assignmentId, assignments.id))
    .innerJoin(courses, eq(assignments.courseId, courses.id))
    .where(and(submissionScope, sql`${submissions.grade} is not null`));

  const averagePercent = await db
    .select({
      value: sql<string | null>`avg(
        case
          when ${assignments.maxPoints} > 0 and ${submissions.grade} is not null
          then (${submissions.grade}::numeric / ${assignments.maxPoints}) * 100
        end
      )`,
    })
    .from(submissions)
    .innerJoin(assignments, eq(submissions.assignmentId, assignments.id))
    .innerJoin(courses, eq(assignments.courseId, courses.id))
    .where(and(submissionScope, sql`${submissions.grade} is not null`));

  const percent = averagePercent[0]?.value;

  return {
    enrollmentCount: Number(enrollmentCount[0]?.count ?? 0),
    assignmentCount: Number(assignmentCount[0]?.count ?? 0),
    submissionsCount: Number(submissionsCount[0]?.count ?? 0),
    gradedSubmissions: Number(gradedSubmissions[0]?.count ?? 0),
    averageGrade: averageGrade[0]?.avg === null || averageGrade[0]?.avg === undefined
      ? null
      : Number(averageGrade[0].avg),
    averagePercent: percent === null || percent === undefined
      ? null
      : Math.round(Number(percent) * 100) / 100,
  };
}

export async function getStudentPerformance(courseId: string, organizationId: string) {
  return getDb()
    .select({
      submissionId: submissions.id,
      studentId: submissions.studentId,
      studentFirstName: users.firstName,
      studentLastName: users.lastName,
      assignmentId: submissions.assignmentId,
      grade: submissions.grade,
      submittedAt: submissions.submittedAt,
      maxPoints: assignments.maxPoints,
      assignmentTitle: assignments.title,
    })
    .from(submissions)
    .innerJoin(assignments, eq(submissions.assignmentId, assignments.id))
    .innerJoin(users, eq(submissions.studentId, users.id))
    .innerJoin(courses, eq(assignments.courseId, courses.id))
    .where(
      and(
        courseScope(courseId, organizationId),
        eq(users.organizationId, organizationId),
        isNull(assignments.deletedAt),
        isNull(submissions.deletedAt),
      ),
    )
    .orderBy(users.lastName, users.firstName);
}

export async function getAssignmentPerformance(courseId: string, organizationId: string) {
  return getDb()
    .select({
      assignmentId: assignments.id,
      assignmentTitle: assignments.title,
      dueDate: assignments.dueDate,
      maxPoints: assignments.maxPoints,
      submissionCount: count(submissions.id),
      averageGrade: avg(submissions.grade),
    })
    .from(assignments)
    .innerJoin(courses, eq(assignments.courseId, courses.id))
    .leftJoin(
      submissions,
      and(
        eq(submissions.assignmentId, assignments.id),
        isNull(submissions.deletedAt),
      ),
    )
    .where(and(courseScope(courseId, organizationId), isNull(assignments.deletedAt)))
    .groupBy(assignments.id)
    .orderBy(assignments.dueDate);
}

export async function getCourseEngagement(
  courseId: string,
  organizationId: string,
  days = 30,
) {
  const db = getDb();
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - days);

  const recentSubmissions = await db
    .select({ count: count() })
    .from(submissions)
    .innerJoin(assignments, eq(submissions.assignmentId, assignments.id))
    .innerJoin(courses, eq(assignments.courseId, courses.id))
    .where(
      and(
        courseScope(courseId, organizationId),
        isNull(assignments.deletedAt),
        isNull(submissions.deletedAt),
        sql`${submissions.submittedAt} >= ${cutoffDate}`,
      ),
    );

  const recentEnrollments = await db
    .select({ count: count() })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(
      and(
        courseScope(courseId, organizationId),
        isNull(enrollments.deletedAt),
        sql`${enrollments.enrolledAt} >= ${cutoffDate}`,
      ),
    );

  return {
    days,
    recentSubmissions: Number(recentSubmissions[0]?.count ?? 0),
    recentEnrollments: Number(recentEnrollments[0]?.count ?? 0),
  };
}

// ---------------------------------------------------------------------------
// Organization KPI counts
// ---------------------------------------------------------------------------

function orgCourseScope(organizationId: string) {
  return and(
    eq(courses.organizationId, organizationId),
    isNull(courses.deletedAt),
  );
}

function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Collects the raw counts behind the organization KPI report. Every query is
 * scoped to the organization; assessment tables are reached through their
 * course's organization. Rates are composed in policy.ts, not here.
 */
export async function getOrganizationKpiCounts(
  organizationId: string,
  days: number,
  now: Date = new Date(),
): Promise<KpiCounts> {
  const db = getDb();
  const windowStart = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const monthStart = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const dayStart = startOfUtcDay(now);

  const userScope = and(
    eq(users.organizationId, organizationId),
    isNull(users.deletedAt),
  );

  const [
    userTotals,
    sessionWindows,
    courseTotals,
    enrollmentTotals,
    assignmentTotals,
    expectedSubmissions,
    submissionTotals,
    assessmentTotals,
  ] = await Promise.all([
    db
      .select({
        total: count(),
        verified: sql<number>`count(*) filter (where ${users.isVerified})::int`,
      })
      .from(users)
      .where(userScope),

    db
      .select({
        window: sql<number>`count(distinct ${sessions.userId}) filter (where ${sessions.createdAt} >= ${windowStart})::int`,
        month: sql<number>`count(distinct ${sessions.userId}) filter (where ${sessions.createdAt} >= ${monthStart})::int`,
        day: sql<number>`count(distinct ${sessions.userId}) filter (where ${sessions.createdAt} >= ${dayStart})::int`,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(userScope),

    db
      .select({
        total: count(),
        active: sql<number>`count(*) filter (where ${courses.isActive})::int`,
      })
      .from(courses)
      .where(orgCourseScope(organizationId)),

    db
      .select({
        total: count(),
        completed: sql<number>`count(*) filter (where ${enrollments.status} = 'completed')::int`,
      })
      .from(enrollments)
      .innerJoin(courses, eq(enrollments.courseId, courses.id))
      .where(and(orgCourseScope(organizationId), isNull(enrollments.deletedAt))),

    db
      .select({ count: count() })
      .from(assignments)
      .innerJoin(courses, eq(assignments.courseId, courses.id))
      .where(
        and(
          orgCourseScope(organizationId),
          isNull(assignments.deletedAt),
          eq(assignments.isActive, true),
        ),
      ),

    // Expected submissions: one per active assignment per actively enrolled student.
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(assignments)
      .innerJoin(courses, eq(assignments.courseId, courses.id))
      .innerJoin(
        enrollments,
        and(
          eq(enrollments.courseId, courses.id),
          eq(enrollments.status, 'active'),
          isNull(enrollments.deletedAt),
        ),
      )
      .where(
        and(
          orgCourseScope(organizationId),
          isNull(assignments.deletedAt),
          eq(assignments.isActive, true),
        ),
      ),

    db
      .select({
        total: count(),
        onTime: sql<number>`count(*) filter (where ${submissions.isLate} = false)::int`,
      })
      .from(submissions)
      .innerJoin(assignments, eq(submissions.assignmentId, assignments.id))
      .innerJoin(courses, eq(assignments.courseId, courses.id))
      .where(
        and(
          orgCourseScope(organizationId),
          isNull(assignments.deletedAt),
          isNull(submissions.deletedAt),
        ),
      ),

    db
      .select({
        attempts: sql<number>`count(*) filter (where ${kpiQuizAttempts.submittedAt} is not null)::int`,
        passed: sql<number>`count(*) filter (where ${kpiQuizAttempts.submittedAt} is not null and ${kpiQuizAttempts.passed} = 'true')::int`,
      })
      .from(kpiQuizAttempts)
      .innerJoin(kpiQuizzes, eq(kpiQuizAttempts.quizId, kpiQuizzes.id))
      .innerJoin(courses, eq(kpiQuizzes.courseId, courses.id))
      .where(
        and(
          orgCourseScope(organizationId),
          isNull(kpiQuizzes.deletedAt),
          isNull(kpiQuizAttempts.deletedAt),
        ),
      ),
  ]);

  return {
    totalUsers: Number(userTotals[0]?.total ?? 0),
    verifiedUsers: Number(userTotals[0]?.verified ?? 0),
    activeUsersInWindow: Number(sessionWindows[0]?.window ?? 0),
    mau: Number(sessionWindows[0]?.month ?? 0),
    dau: Number(sessionWindows[0]?.day ?? 0),
    totalCourses: Number(courseTotals[0]?.total ?? 0),
    activeCourses: Number(courseTotals[0]?.active ?? 0),
    totalEnrollments: Number(enrollmentTotals[0]?.total ?? 0),
    completedEnrollments: Number(enrollmentTotals[0]?.completed ?? 0),
    activeAssignments: Number(assignmentTotals[0]?.count ?? 0),
    expectedSubmissions: Number(expectedSubmissions[0]?.count ?? 0),
    submissions: Number(submissionTotals[0]?.total ?? 0),
    onTimeSubmissions: Number(submissionTotals[0]?.onTime ?? 0),
    assessmentAttempts: Number(assessmentTotals[0]?.attempts ?? 0),
    assessmentPassed: Number(assessmentTotals[0]?.passed ?? 0),
  };
}
