import { Router } from 'express';
import { authMiddleware } from '../middlewares/authMiddleware';
import { dashboard, collections, markArrived, handover } from '../controllers/attendant/attendantControllers';
import { requireRole } from '../middlewares/roleMiddleware';
import { attendantRateLimit } from '../middlewares/rateLimiter';

const route = Router();

// Apply attendant route limits
route.use(attendantRateLimit);

route.get('/attendant/dashboard', authMiddleware, requireRole('admin', 'attendant'), dashboard);
route.get('/attendant/collections', authMiddleware, requireRole('attendant'), collections);
route.patch('/attendant/slashes/:id/status', authMiddleware, requireRole('attendant'), markArrived);
route.post('/attendant/handover', authMiddleware, requireRole('attendant'), handover);

export default route;
