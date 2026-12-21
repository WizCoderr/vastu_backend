import { Router } from 'express';
import { requireAdmin } from '../core/authMiddleware';
import { AdminIntent } from '../admin/admin.intent';
import { DeviceAdminIntent } from '../device/device.admin.intent';
import liveClassAdminRoutes from '../live-class/live-class.admin.routes';
import { remidiesAdminRouter } from '../remidies/remidies.routes';
import whatsappRoutes from '../whatsapp/whatsapp.routes';
import telegramRoutes from '../telegram/telegram.routes';
import { walletAdminRouter } from '../wallet/wallet.routes';

const router = Router();

router.post('/enroll', requireAdmin, AdminIntent.enrollStudent);
router.get('/students', requireAdmin, AdminIntent.getAllStudents);
router.get('/videos', requireAdmin, AdminIntent.getVideoLibrary);
router.get('/storage', requireAdmin, AdminIntent.getStorageFiles);
router.delete('/storage', requireAdmin, AdminIntent.deleteStorageFile);

// Login devices (1 website + 1 app per student; new devices need approval)
router.get('/device-requests', requireAdmin, DeviceAdminIntent.listRequests);
router.get('/device-requests/count', requireAdmin, DeviceAdminIntent.pendingCount);
router.post('/device-requests/:id/approve', requireAdmin, DeviceAdminIntent.approve);
router.post('/device-requests/:id/reject', requireAdmin, DeviceAdminIntent.reject);
router.get('/students/:userId/devices', requireAdmin, DeviceAdminIntent.listForStudent);
router.post('/devices/:id/remove', requireAdmin, DeviceAdminIntent.remove);

// DEPRECATED: Standard payments list (moved to payment module)
// router.get('/payments', requireAdmin, AdminIntent.getPaymentStats);

// =============================================================================
// LIVE CLASSES ADMIN ROUTES
// =============================================================================
router.use('/live-classes', liveClassAdminRoutes);

// =============================================================================
// REMIDIES E-COMMERCE ADMIN ROUTES
// =============================================================================
router.use('/remidies', requireAdmin, remidiesAdminRouter);

// =============================================================================
// WHATSAPP ADMIN ROUTES (coupon delivery)
// =============================================================================
router.use('/whatsapp', requireAdmin, whatsappRoutes);

// =============================================================================
// TELEGRAM ADMIN ROUTES (order / stock alerts)
// =============================================================================
router.use('/telegram', requireAdmin, telegramRoutes);

// =============================================================================
// GOOGLE WALLET ADMIN
// =============================================================================
router.use('/wallet', walletAdminRouter);

export default router;
