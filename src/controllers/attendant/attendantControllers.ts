import { Request } from '../../utils/customRequest';
import { Response } from 'express';
import { errorHandler, resSender } from '../../utils/responseService';
import { Slash, SlashStatus } from '../../models/slash';
import { IAttendant } from '../../models/hubAttendant';
import { Account } from '../../models/account';
import qrService from '../../utils/qrService';
import { base64ToString } from '../../utils/encryption';
import { Types } from 'mongoose';

const getTodayBounds = () => {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  return { start, end };
};

const formatScheduleTime = (timeLimit: string | undefined, fallbackDate: Date) => {
  if (timeLimit && timeLimit.trim()) {
    return timeLimit;
  }
  return fallbackDate.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
};

const getDeliveryStatusLabel = (status: SlashStatus) => {
  switch (status) {
    case SlashStatus.PURCHASING:
      return 'Arriving Soon';
    case SlashStatus.PICKUP:
      return 'Arrived';
    case SlashStatus.COMPLETED:
      return 'Verified';
    default:
      return 'Pending';
  }
};

export const dashboard = async (req: Request, res: Response) => {
  try {
    if (req.userRole !== 'attendant') {
      return resSender(res, 403, 'fail', 'Only attendants can access this dashboard');
    }

    const attendant = req.user as IAttendant | null;
    if (!attendant || !attendant._id) {
      return resSender(res, 401, 'fail', 'Unauthorized');
    }

    if (!attendant.hub) {
      return resSender(res, 400, 'fail', 'Attendant is not assigned to a hub');
    }

    const { start, end } = getTodayBounds();
    const hubId = attendant.hub;

    const [awaitingDelivery, readyForPickup, activeSlashes, verifiedDeliveries, collectedTodayAgg] =
      await Promise.all([
        Slash.countDocuments({ hub: hubId, status: SlashStatus.PURCHASING }),
        Slash.countDocuments({ hub: hubId, status: SlashStatus.PICKUP }),
        Slash.countDocuments({
          hub: hubId,
          status: { $in: [SlashStatus.OPEN, SlashStatus.PURCHASING, SlashStatus.PICKUP] },
        }),
        Slash.countDocuments({ hub: hubId, status: SlashStatus.COMPLETED }),
        Slash.aggregate([
          {
            $match: {
              hub: hubId,
              updatedAt: { $gte: start, $lte: end },
              'joined.claimed': true,
            },
          },
          {
            $project: {
              claimedCount: {
                $size: {
                  $filter: {
                    input: '$joined',
                    as: 'item',
                    cond: { $eq: ['$$item.claimed', true] },
                  },
                },
              },
            },
          },
          {
            $group: {
              _id: null,
              total: { $sum: '$claimedCount' },
            },
          },
        ]),
      ]);

    const collectedToday = collectedTodayAgg?.[0]?.total || 0;

    const todaySlashes = await Slash.find({
      hub: hubId,
      status: { $in: [SlashStatus.OPEN, SlashStatus.PURCHASING, SlashStatus.PICKUP] },
      createdAt: { $gte: start, $lte: end },
    })
      .populate('product', 'name quantity pricePerSlot totalValue')
      .populate('hub', 'name')
      .populate('createdBy', 'name')
      .sort({ createdAt: 1 })
      .lean();

    const schedule = todaySlashes.map((slash) => {
      const product = (slash.product as any) || {};
      const createdBy = slash.createdBy as any;
      const members = Array.isArray(slash.joined) ? slash.joined.length : 0;
      const time = formatScheduleTime(slash.timeLimit, slash.createdAt);
      const slashId = slash._id?.toString?.() ?? '';
      const shortId = slashId.slice(-4);
      let title = 'Collection Window Opens';
      let description = `${product.name ?? 'Product'} — Slash #${shortId}`;

      if (slash.status === SlashStatus.PURCHASING) {
        title = 'Delivery Expected';
        description = `${product.name ?? 'Product'} from ${(slash.hub as any)?.name ?? 'your hub'}`;
      }

      return {
        id: slashId,
        time,
        title,
        subtitle: description,
        members,
        status: slash.status,
        leader: createdBy?.name || 'Unknown',
      };
    });

    const activeDeliveriesData = await Slash.find({
      hub: hubId,
      status: { $in: [SlashStatus.PURCHASING, SlashStatus.PICKUP, SlashStatus.COMPLETED] },
    })
      .populate('product', 'name quantity pricePerSlot totalValue emoji')
      .populate('hub', 'name')
      .populate('createdBy', 'name')
      .lean();

    const activeDeliveries = activeDeliveriesData.map((slash) => {
      const product = (slash.product as any) || {};
      const createdBy = slash.createdBy as any;
      const collectedCount = Array.isArray(slash.joined)
        ? slash.joined.filter((item: any) => item.claimed).length
        : 0;
      const totalMembers = Array.isArray(slash.joined) ? slash.joined.length : 0;
      const pendingCount = Math.max(totalMembers - collectedCount, 0);
      const progress = totalMembers > 0 ? Math.round((collectedCount / totalMembers) * 100) : 0;
      const statusLabel = getDeliveryStatusLabel(slash.status);

      return {
        id: slash._id?.toString?.() ?? '',
        productName: product.name || 'Unknown product',
        package:
          totalMembers > 0
            ? `${totalMembers} slot${totalMembers === 1 ? '' : 's'}`
            : 'Unknown package',
        vendor: (slash.hub as any)?.name || 'Hub vendor',
        price: Number(product.totalValue ?? 0),
        leader: createdBy?.name || 'Unknown leader',
        statusLabel,
        collectedCount,
        pendingCount,
        progress,
        slashRef: `#${slash._id?.toString().slice(-4)}`,
      };
    });

    const dashboardData = {
      counts: {
        awaitingDelivery,
        readyForPickup,
        collectedToday,
        activeSlashes,
      },
      deliverySummary: {
        arriving: awaitingDelivery,
        arrived: readyForPickup,
        verified: verifiedDeliveries,
      },
      schedule,
      activeDeliveries,
    };

    return resSender(res, 200, 'success', 'Attendant dashboard fetched', null, dashboardData);
  } catch (error: any) {
    return errorHandler(error, res, 'Error fetching dashboard');
  }
};


const getAttendantHub = (req: Request, res: Response) => {
  if (req.userRole !== 'attendant') {
    resSender(res, 403, 'fail', 'Only attendants can do this');
    return null;
  }
  const attendant = req.user as IAttendant | null;
  if (!attendant || !attendant._id) {
    resSender(res, 401, 'fail', 'Unauthorized');
    return null;
  }
  if (!attendant.hub) {
    resSender(res, 400, 'fail', 'Attendant is not assigned to a hub');
    return null;
  }
  return attendant.hub;
};

/**
 * GET /attendant/collections
 * Orders at this hub that are on the way, ready, or finished, with every member and whether they collected.
 */
export const collections = async (req: Request, res: Response) => {
  try {
    const hubId = getAttendantHub(req, res);
    if (!hubId) return;

    const slashes = await Slash.find({
      hub: hubId,
      status: { $in: [SlashStatus.PURCHASING, SlashStatus.PICKUP, SlashStatus.COMPLETED] },
    })
      .populate('product', 'name quantity pricePerSlot totalValue emoji')
      .populate('createdBy', 'name')
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();

    const userIds = slashes.flatMap((s) => (s.joined || []).map((j: any) => j.user));
    const users = await Account.find({ _id: { $in: userIds } }, 'name phone').lean();
    const userMap = new Map(users.map((u: any) => [u._id.toString(), u]));

    const data = slashes.map((slash) => {
      const product = (slash.product as any) || {};
      const members = (slash.joined || []).map((j: any, i: number) => {
        const u: any = userMap.get(j.user.toString()) || {};
        return {
          userId: j.user.toString(),
          name: u.name || 'Member',
          phone: u.phone || '',
          slotNumber: i + 1,
          collected: !!j.claimed,
        };
      });
      return {
        id: (slash as any)._id.toString(),
        ref: `#${(slash as any)._id.toString().slice(-4)}`,
        status: slash.status,
        productName: product.name || 'Product',
        productEmoji: product.emoji || '',
        leader: (slash.createdBy as any)?.name || '',
        collectedCount: members.filter((m) => m.collected).length,
        totalMembers: members.length,
        members,
      };
    });

    return resSender(res, 200, 'success', 'Collections fetched', null, { collections: data });
  } catch (error: any) {
    return errorHandler(error, res, 'Error fetching collections');
  }
};

/**
 * PATCH /attendant/slashes/:id/status
 * The attendant tells the system the goods have arrived at the hub.
 * Only purchasing -> pickup is allowed. Completion happens by itself when everyone has collected.
 */
export const markArrived = async (req: Request, res: Response) => {
  try {
    const hubId = getAttendantHub(req, res);
    if (!hubId) return;
    const id = String(req.params.id);
    if (!Types.ObjectId.isValid(id)) return resSender(res, 400, 'fail', 'Invalid order id');

    const updated = await Slash.findOneAndUpdate(
      { _id: id, hub: hubId, status: SlashStatus.PURCHASING },
      { $set: { status: SlashStatus.PICKUP } },
      { returnDocument: 'after' },
    );
    if (!updated) {
      return resSender(res, 409, 'fail', 'This order is not waiting for delivery at your hub');
    }
    return resSender(res, 200, 'success', 'Marked as arrived. Members can now collect.', null, {
      id: (updated as any)._id.toString(),
      status: updated.status,
    });
  } catch (error: any) {
    return errorHandler(error, res, 'Error updating order');
  }
};

/**
 * POST /attendant/handover   body: { qrCode } or { code }
 * Checks the QR or claim code, makes sure it belongs to this hub, is ready for pickup and has not been
 * collected, then marks that member as collected in one atomic step.
 */
export const handover = async (req: Request, res: Response) => {
  try {
    const hubId = getAttendantHub(req, res);
    if (!hubId) return;

    const qrCode = typeof req.body?.qrCode === 'string' ? req.body.qrCode : '';
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!qrCode && !code) return resSender(res, 400, 'fail', 'QR code or claim code is required');

    let slashId = '';
    let userId = '';
    let slash: any = null;

    if (qrCode) {
      const verified = await qrService.verifyQR(qrCode);
      if (!verified) return resSender(res, 403, 'fail', 'This QR code is not valid');
      const [u, sId] = base64ToString(verified.data).split(':');
      if (!u || !sId || !Types.ObjectId.isValid(sId)) {
        return resSender(res, 400, 'fail', 'This QR code is not valid');
      }
      userId = u;
      slashId = sId;
      slash = await Slash.findById(slashId).populate('product', 'name emoji').populate('hub', 'name');
    } else {
      slash = await Slash.findOne({ 'joined.claimCode': code })
        .populate('product', 'name emoji')
        .populate('hub', 'name');
      const entry = slash?.joined.find((j: any) => j.claimCode === code);
      if (entry) {
        userId = entry.user.toString();
        slashId = slash._id.toString();
      }
    }

    if (!slash || !userId) return resSender(res, 404, 'fail', 'No order found for this code');
    if (slash.hub._id.toString() !== hubId.toString()) {
      return resSender(res, 403, 'fail', 'This order belongs to a different hub');
    }
    if (slash.status !== SlashStatus.PICKUP) {
      return resSender(
        res,
        409,
        'fail',
        slash.status === SlashStatus.COMPLETED
          ? 'This order is already complete'
          : 'The goods for this order have not arrived at the hub yet',
      );
    }

    const index = slash.joined.findIndex((j: any) => j.user.toString() === userId);
    if (index < 0) return resSender(res, 404, 'fail', 'This member is not in the order');

    const member: any = await Account.findById(userId, 'name phone').lean();
    const memberInfo = {
      name: member?.name || 'Member',
      phone: member?.phone || '',
      slotNumber: index + 1,
    };

    if (slash.joined[index].claimed) {
      return resSender(res, 409, 'fail', `${memberInfo.name} has already collected this order`);
    }

    // Atomic: only succeeds if this member is still unclaimed.
    const result = await Slash.updateOne(
      { _id: slashId, status: SlashStatus.PICKUP, joined: { $elemMatch: { user: userId, claimed: false } } },
      { $set: { 'joined.$.claimed': true } },
    );
    if (result.modifiedCount === 0) {
      return resSender(res, 409, 'fail', `${memberInfo.name} has already collected this order`);
    }

    const after = await Slash.findById(slashId, 'joined');
    const allDone = !!after && after.joined.length > 0 && after.joined.every((j: any) => j.claimed);
    if (allDone) {
      await Slash.updateOne({ _id: slashId, status: SlashStatus.PICKUP }, { $set: { status: SlashStatus.COMPLETED } });
    }

    return resSender(res, 200, 'success', 'Verified. Hand over the goods.', null, {
      member: memberInfo,
      product: { name: slash.product?.name || 'Order', emoji: slash.product?.emoji || '' },
      hub: slash.hub?.name || '',
      orderComplete: allDone,
    });
  } catch (error: any) {
    return errorHandler(error, res, 'Error verifying handover');
  }
};
