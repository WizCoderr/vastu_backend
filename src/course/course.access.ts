/**
 * The single rule for whether a user may watch a course's lectures and open its PAID resources.
 * Used by the stream-url check, course detail, enrolled courses and curriculum, so they agree.
 */
export type AccessEnrollment = { expiresAt: Date | null; status: string } | null | undefined;

export type CourseAccessInput = {
    enrollment: AccessEnrollment;
    courseEndDate: Date | null | undefined;
    isAdmin?: boolean;
    isInstructor?: boolean;
    now?: Date;
};

/** Returns why access is denied, or null when the user may watch. Admins and the instructor always may. */
export function courseAccessDenial({
    enrollment,
    courseEndDate,
    isAdmin = false,
    isInstructor = false,
    now = new Date(),
}: CourseAccessInput): string | null {
    if (isAdmin || isInstructor) return null;
    if (!enrollment) return 'You are not enrolled in this course';
    if (enrollment.expiresAt && now > enrollment.expiresAt) {
        return 'Access denied: Your access to this course has expired.';
    }
    if (enrollment.status === 'PAYMENT_DUE') {
        return 'Access restricted: Payment overdue. Please complete your pending payment.';
    }
    if (courseEndDate && now > courseEndDate) {
        return 'Access denied: This course has expired.';
    }
    return null;
}

export function hasCourseAccess(input: CourseAccessInput): boolean {
    return courseAccessDenial(input) === null;
}
