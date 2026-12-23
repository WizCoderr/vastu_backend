import { Response } from 'express';
import { AuthRequest } from '../core/authMiddleware';
import { Result } from '../core/result';
import logger from '../utils/logger';
import { deviceRequestListSchema } from './device.dto';
import {
    approveDeviceRequest,
    countPendingDeviceRequests,
    listDeviceRequests,
    listUserDevices,
    rejectDeviceRequest,
    removeDevice,
    type AdminDeviceResult,
} from './device.service';

const send = (res: Response, result: AdminDeviceResult) =>
    result.ok
        ? res.json(Result.ok(result.device))
        : res.status(result.status).json(Result.fail(result.error));

const param = (req: AuthRequest, name: string) => String(req.params[name] ?? '');

export class DeviceAdminIntent {
    /** GET /api/admin/device-requests?status=PENDING */
    static async listRequests(req: AuthRequest, res: Response) {
        const parsed = deviceRequestListSchema.safeParse(req.query);
        if (!parsed.success) return res.status(400).json(Result.fail('Invalid status'));

        try {
            const requests = await listDeviceRequests(parsed.data.status);
            return res.json(Result.ok(requests));
        } catch (error) {
            logger.error('DeviceAdminIntent.listRequests failed', { error });
            return res.status(500).json(Result.fail('Failed to load device requests'));
        }
    }

    /** GET /api/admin/device-requests/count */
    static async pendingCount(_req: AuthRequest, res: Response) {
        try {
            return res.json(Result.ok({ pending: await countPendingDeviceRequests() }));
        } catch (error) {
            logger.error('DeviceAdminIntent.pendingCount failed', { error });
            return res.status(500).json(Result.fail('Failed to count device requests'));
        }
    }

    /** POST /api/admin/device-requests/:id/approve */
    static async approve(req: AuthRequest, res: Response) {
        try {
            return send(res, await approveDeviceRequest(param(req, 'id'), req.user?.userId));
        } catch (error) {
            logger.error('DeviceAdminIntent.approve failed', { error });
            return res.status(500).json(Result.fail('Failed to approve device'));
        }
    }

    /** POST /api/admin/device-requests/:id/reject */
    static async reject(req: AuthRequest, res: Response) {
        try {
            return send(res, await rejectDeviceRequest(param(req, 'id'), req.user?.userId));
        } catch (error) {
            logger.error('DeviceAdminIntent.reject failed', { error });
            return res.status(500).json(Result.fail('Failed to reject device'));
        }
    }

    /** GET /api/admin/students/:userId/devices */
    static async listForStudent(req: AuthRequest, res: Response) {
        try {
            return res.json(Result.ok(await listUserDevices(param(req, 'userId'))));
        } catch (error) {
            logger.error('DeviceAdminIntent.listForStudent failed', { error });
            return res.status(500).json(Result.fail('Failed to load devices'));
        }
    }

    /** POST /api/admin/devices/:id/remove — logs the device out and frees its slot */
    static async remove(req: AuthRequest, res: Response) {
        try {
            return send(res, await removeDevice(param(req, 'id'), req.user?.userId));
        } catch (error) {
            logger.error('DeviceAdminIntent.remove failed', { error });
            return res.status(500).json(Result.fail('Failed to remove device'));
        }
    }
}
