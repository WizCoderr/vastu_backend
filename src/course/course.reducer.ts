import { prisma } from "../core/prisma";
import { Result } from '../core/result';
import { CourseDto } from './course.dto';
import { mapCourseSections, sectionOrderBy, sortSectionsByOrder, withSectionIndex } from './section.utils';
import { courseAccessDenial, hasCourseAccess } from './course.access';

export class CourseReducer {
    static async listCourses(): Promise<Result<CourseDto[]>> {
        const courses = await prisma.course.findMany({
            where: { isVisible: true },
            orderBy: { id: 'desc' },
            include: {
                sections: {
                    orderBy: sectionOrderBy,
                    include: {
                        lectures: true,
                        liveClasses: {
                            where: { status: { in: ['SCHEDULED', 'LIVE'] } },
                            orderBy: { scheduledAt: 'asc' }
                        }
                    }
                },
                courseResources: true,
                liveClasses: {
                    where: {
                        status: { in: ['SCHEDULED', 'LIVE'] },
                        scheduledAt: { gte: new Date() }
                    },
                    orderBy: { scheduledAt: 'asc' },
                    take: 5
                }
            }
        });
        const { resolveThumbnailUrl, resolveResourceUrl, resolveMediaUrl } = await import('../core/cloudinaryService');

        // Map Decimal to number for DTO & resolve media URLs
        const dtos = await Promise.all(courses.map(async (c) => {
            return {
                id: c.id,
                title: c.title,
                description: c.description,
                price: Number(c.price),
                instructorId: c.instructorId,
                thumbnail: await resolveThumbnailUrl(c.thumbnail, c.s3Key, c.s3Bucket) || c.thumbnail,
                studentCount: await prisma.enrollment.count({ where: { courseId: c.id } }),
                // The catalog never carries lecture video URLs for paid courses, whoever asks
                // (it serves /api/public/courses and /api/student/courses). Players load the
                // course detail, which checks enrollment, instructor and admin.
                sections: await mapCourseSections(
                    c.sections,
                    Number(c.price) === 0
                        ? (l) => resolveMediaUrl(l.videoUrl, l.s3Key, l.s3Bucket, 'video').then((url) => url || l.videoUrl)
                        : null
                ),
                // Likewise, PAID resource URLs are never in the catalog (empty url); the course
                // detail returns them to enrolled students, the instructor and admins.
                resources: await Promise.all(c.courseResources
                    .map(async (r) => ({
                        id: r.id,
                        title: r.title,
                        type: r.type,
                        url: r.s3Key && r.type !== 'PAID' ? await resolveResourceUrl(r.s3Key, r.s3Bucket).catch(() => '') : ''
                    }))
                ),
                liveClasses: c.liveClasses ? c.liveClasses.map(lc => ({
                    id: lc.id,
                    title: lc.title,
                    description: lc.description,
                    scheduledAt: lc.scheduledAt,
                    durationMinutes: lc.durationMinutes,
                    status: lc.status,
                    meetingUrl: lc.meetingUrl
                })) : undefined
            };
        }));

        return Result.ok(dtos);
    }

    static async listEnrolledCourses(userId: string): Promise<Result<CourseDto[]>> {
        const now = new Date();
        const enrollments = await prisma.enrollment.findMany({
            where: { 
                userId,
                OR: [
                    { expiresAt: null },
                    { expiresAt: { gt: now } }
                ]
            },
            include: {
                course: {
                    include: {
                        sections: {
                            orderBy: sectionOrderBy,
                            include: {
                                lectures: true,
                                liveClasses: {
                                    where: { status: { in: ['SCHEDULED', 'LIVE'] } },
                                    orderBy: { scheduledAt: 'asc' }
                                }
                            }
                        },
                        courseResources: true,
                        liveClasses: {
                            where: {
                                status: { in: ['SCHEDULED', 'LIVE'] },
                                scheduledAt: { gte: new Date() }
                            },
                            orderBy: { scheduledAt: 'asc' },
                            take: 5
                        }
                    }
                }
            },
        });

        const { resolveThumbnailUrl, resolveResourceUrl, resolveMediaUrl } = await import('../core/cloudinaryService');

        // Map Decimal to number for DTO & resolve media URLs
        const dtos = await Promise.all(enrollments.map(async (e) => {
            const c = e.course;
            // The course stays listed (so the student sees it and any payment due), but lecture
            // and PAID resource URLs need live access: not overdue, course not ended.
            const hasAccess = hasCourseAccess({
                enrollment: e,
                courseEndDate: c.endDate,
                isInstructor: c.instructorId === userId,
                now,
            });
            const canViewVideos = hasAccess || Number(c.price) === 0;
            return {
                id: c.id,
                title: c.title,
                description: c.description,
                price: Number(c.price),
                instructorId: c.instructorId,
                thumbnail: await resolveThumbnailUrl(c.thumbnail, c.s3Key, c.s3Bucket) || c.thumbnail,
                isEnrolled: true,
                serialNumber: e.serialNumber,
                // number of students enrolled
                studentCount: await prisma.enrollment.count({ where: { courseId: c.id } }),
                sections: await mapCourseSections(
                    c.sections,
                    canViewVideos
                        ? (l) => resolveMediaUrl(l.videoUrl, l.s3Key, l.s3Bucket, 'video').then((url) => url || l.videoUrl)
                        : null
                ),
                resources: await Promise.all(c.courseResources
                    .map(async (r) => ({
                        id: r.id,
                        title: r.title,
                        type: r.type,
                        url: r.s3Key && (r.type !== 'PAID' || hasAccess)
                            ? await resolveResourceUrl(r.s3Key, r.s3Bucket).catch(() => '')
                            : ''
                    }))
                ),
                liveClasses: c.liveClasses ? c.liveClasses.map(lc => ({
                    id: lc.id,
                    title: lc.title,
                    description: lc.description,
                    scheduledAt: lc.scheduledAt,
                    durationMinutes: lc.durationMinutes,
                    status: lc.status,
                    meetingUrl: lc.meetingUrl
                })) : undefined
            };
        }));

        return Result.ok(dtos);
    }

    static async getCourseDetail(courseId: string, userId?: string, role?: string): Promise<Result<CourseDto>> {
        const course = await prisma.course.findUnique({
            where: { id: courseId },
            include: {
                sections: {
                    orderBy: sectionOrderBy,
                    include: {
                        lectures: true,
                        liveClasses: {
                            where: { status: { in: ['SCHEDULED', 'LIVE'] } },
                            orderBy: { scheduledAt: 'asc' }
                        }
                    }
                },
                courseResources: true,
            }
        });

        if (!course) return Result.fail('Course not found');

        let enrollment = null;
        if (userId) {
            enrollment = await prisma.enrollment.findUnique({
                where: {
                    userId_courseId: {
                        userId,
                        courseId,
                    },
                },
            });
        }

        const { resolveThumbnailUrl, resolveResourceUrl, resolveMediaUrl } = await import('../core/cloudinaryService');
        const signedThumbnail = await resolveThumbnailUrl(course.thumbnail, course.s3Key, course.s3Bucket) || course.thumbnail;

        // Lecture video URLs only go to callers who may watch: students with live access (enrolled,
        // not expired, no payment overdue, course not ended), the course's instructor, admins, or
        // anyone when the course is free. Others get id, title and videoProvider per lecture, and
        // nothing is signed for them. isEnrolled below still reports the enrollment itself.
        const isFree = Number(course.price) === 0;
        const isInstructor = !!userId && course.instructorId === userId;
        const isAdmin = role === 'admin';
        const hasAccess = hasCourseAccess({ enrollment, courseEndDate: course.endDate, isAdmin, isInstructor });
        const canViewVideos = isFree || hasAccess;

        const sectionsWithSignedUrls = await mapCourseSections(
            course.sections,
            canViewVideos
                ? (l) => resolveMediaUrl(l.videoUrl, l.s3Key, l.s3Bucket, 'video').then((url) => url || l.videoUrl)
                : null
        );

        // PAID resources need live access (or instructor/admin) even in a free course, matching the
        // app's lock on them. Locked resources keep id, title and type with an empty url.
        const canViewPaidResources = hasAccess;

        const resources = await Promise.all(course.courseResources.map(async (r) => {
            const url = r.s3Key && (r.type !== 'PAID' || canViewPaidResources)
                ? await resolveResourceUrl(r.s3Key, r.s3Bucket).catch(() => '')
                : '';

            return {
                id: r.id,
                title: r.title,
                url,
                type: r.type
            };
        }));

        const studentCount = await prisma.enrollment.count({ where: { courseId } });

        const liveClasses = await prisma.liveClass.findMany({
            where: {
                courseId: courseId,
                status: { in: ['SCHEDULED', 'LIVE'] },
                scheduledAt: { gte: new Date() }
            },
            orderBy: { scheduledAt: 'asc' },
            take: 5
        });

        return Result.ok({
            id: course.id,
            title: course.title,
            description: course.description,
            price: Number(course.price),
            instructorId: course.instructorId,
            thumbnail: signedThumbnail,
            isEnrolled: !!enrollment,
            serialNumber: enrollment?.serialNumber || null,
            studentCount,
            sections: sectionsWithSignedUrls,
            resources,
            liveClasses: liveClasses.length > 0 ? liveClasses : undefined
        });
    }

    static async getCurriculum(courseId: string, userId: string): Promise<Result<any>> {
        const enrollment = await prisma.enrollment.findUnique({
            where: {
                userId_courseId: { userId, courseId },
            },
        });

        if (!enrollment) {
            return Result.fail('Access denied: You are not enrolled in this course');
        }

        // The curriculum (structure and progress) stays available to anyone enrolled, but lecture
        // URLs and the fields that rebuild them need live access, or a free course.
        const course = await prisma.course.findUnique({
            where: { id: courseId },
            select: { price: true, endDate: true, instructorId: true },
        });
        const canViewVideos = !!course && (
            Number(course.price) === 0 ||
            hasCourseAccess({ enrollment, courseEndDate: course.endDate, isInstructor: course.instructorId === userId })
        );

        const sections = await prisma.section.findMany({
            where: { courseId },
            orderBy: sectionOrderBy,
            include: {
                lectures: {
                    include: {
                        progress: {
                            where: { userId },
                        },
                    },
                },
            },
        });

        const { resolveMediaUrl } = await import('../core/cloudinaryService');

        const sectionsWithSignedUrls = await Promise.all(
            sortSectionsByOrder(sections).map(async (s, i) =>
                withSectionIndex({
                    ...s,
                    lectures: await Promise.all(s.lectures.map(async (l) => {
                        if (!canViewVideos) {
                            const { videoUrl: _v, s3Key: _k, s3Bucket: _b, muxAssetId: _a, muxPlaybackId: _p, ...rest } = l;
                            return rest;
                        }
                        return {
                            ...l,
                            videoUrl: l.s3Key
                                ? await resolveMediaUrl(l.videoUrl, l.s3Key, l.s3Bucket, 'video').then((url) => url || l.videoUrl)
                                : l.videoUrl,
                        };
                    })),
                }, i + 1)
            )
        );

        return Result.ok(sectionsWithSignedUrls);
    }

    static async validateLectureAccess(lectureId: string, userId: string, role: string): Promise<Result<any>> {
        const lecture = await prisma.lecture.findUnique({
            where: { id: lectureId },
            include: { section: { include: { course: { include: { enrollments: { where: { userId } } } } } } }
        });

        if (!lecture) {
            return Result.fail('Lecture not found');
        }

        const denial = courseAccessDenial({
            enrollment: lecture.section.course.enrollments[0],
            courseEndDate: lecture.section.course.endDate,
            isAdmin: role === 'admin',
            isInstructor: lecture.section.course.instructorId === userId,
        });
        if (denial) {
            return Result.fail(denial);
        }

        return Result.ok(lecture);
    }
}
