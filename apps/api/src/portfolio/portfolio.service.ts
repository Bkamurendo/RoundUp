import { HttpStatus, Injectable } from '@nestjs/common';
import { centsToNumber, formatCents, formatUnits, parseUnits, valueInCents } from '@roundup/domain';
import type { GoalBody } from '@roundup/shared';
import { ApiError, Errors } from '../common/api-error.js';
import { FundService, RISK_DISCLOSURE } from '../fund/fund.service.js';
import { PrismaService } from '../infra/prisma.service.js';
import { LedgerService } from '../ledger/ledger.service.js';

const money = (cents: bigint) => ({ cents: centsToNumber(cents), display: formatCents(cents) });
const RESERVING = ['REQUESTED', 'ORDER_SUBMITTED'] as const;
const MAX_GOALS = 10;

export type ActivityType = 'ROUNDUP' | 'DEBIT' | 'UNITS_BOUGHT' | 'WITHDRAWAL';

interface ActivityItem {
  id: string;
  type: ActivityType;
  at: string;
  status: string;
  amountCents: number;
  amountDisplay: string;
  units?: string;
  description: string;
}

@Injectable()
export class PortfolioService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly funds: FundService,
  ) {}

  /** Units held (ledger), units reserved by open withdrawals, and what is left to redeem. */
  async holdings(userId: string) {
    const held = await this.prisma.$transaction((tx) =>
      this.ledger.balance(tx, 'USER', userId, 'FUND_UNITS_HELD'),
    );
    const open = await this.prisma.withdrawal.findMany({
      where: { userId, status: { in: [...RESERVING] } },
      select: { units: true },
    });
    const reserved = open.reduce((s, w) => s + (w.units ? parseUnits(w.units.toFixed(6)) : 0n), 0n);
    return { held, reserved, redeemable: held > reserved ? held - reserved : 0n };
  }

  /** `GET /v1/portfolio`: value at the latest price, net invested, gain/loss (not guaranteed). */
  async portfolio(userId: string) {
    const fund = await this.funds.activeFund();
    const latest = await this.funds.latestPrice(fund.id);
    const { held, reserved, redeemable } = await this.holdings(userId);
    const [allocated, paidOut, inTransit, pending] = await Promise.all([
      this.prisma.unitAllocation.aggregate({ where: { userId }, _sum: { amountCents: true } }),
      this.prisma.withdrawal.aggregate({
        where: { userId, payoutCents: { not: null } },
        _sum: { payoutCents: true },
      }),
      this.prisma.$transaction((tx) =>
        this.ledger.balance(tx, 'USER', userId, 'IN_TRANSIT_TO_FUND'),
      ),
      this.prisma.$transaction((tx) => this.ledger.balance(tx, 'USER', userId, 'PENDING_ROUNDUPS')),
    ]);
    const value = latest ? valueInCents(held, latest.price) : 0n;
    // Net invested = money that bought units minus money paid back out.
    const invested = (allocated._sum.amountCents ?? 0n) - (paidOut._sum.payoutCents ?? 0n);
    return {
      fund: { id: fund.id, name: fund.name },
      units: formatUnits(held),
      redeemableUnits: formatUnits(redeemable),
      pendingWithdrawalUnits: formatUnits(reserved),
      price: latest ? { pricePerUnit: latest.price, priceDate: latest.priceDate } : null,
      value: money(value),
      redeemableValue: money(latest ? valueInCents(redeemable, latest.price) : 0n),
      invested: money(invested),
      gainLoss: { ...money(value - invested), label: 'Based on the latest price; not guaranteed' },
      inTransitToFund: money(inTransit),
      pendingRoundUps: money(pending),
      riskDisclosure: RISK_DISCLOSURE,
    };
  }

  /**
   * `GET /v1/activity`: round-ups, sweep debits, units bought and withdrawals, newest first.
   * Cursor = last item's timestamp + id; each source is read past the cursor and merged.
   */
  async activity(userId: string, cursor: string | undefined, limit = 30) {
    let before: { at: Date; id: string } | undefined;
    if (cursor) {
      const [ts, id] = Buffer.from(cursor, 'base64url').toString().split('|');
      const at = new Date(ts ?? '');
      if (!id || Number.isNaN(at.getTime())) throw Errors.validation('Invalid cursor');
      before = { at, id };
    }
    const page = (field: 'createdAt') =>
      before
        ? { OR: [{ [field]: { lt: before.at } }, { [field]: before.at, id: { lt: before.id } }] }
        : {};
    const order = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
    const take = limit + 1;

    const [roundUps, debits, allocations, withdrawals] = await Promise.all([
      this.prisma.roundUp.findMany({
        where: { userId, ...page('createdAt') },
        orderBy: order,
        take,
      }),
      this.prisma.debitInstruction.findMany({
        where: { userId, ...page('createdAt') },
        orderBy: order,
        take,
      }),
      this.prisma.unitAllocation.findMany({
        where: { userId, ...page('createdAt') },
        orderBy: order,
        take,
        include: { fundOrder: true },
      }),
      this.prisma.withdrawal.findMany({
        where: { userId, ...page('createdAt') },
        orderBy: order,
        take,
      }),
    ]);
    const items: (ActivityItem & { _at: Date })[] = [
      ...roundUps.map((r) => ({
        _at: r.createdAt,
        id: r.id,
        type: 'ROUNDUP' as const,
        at: r.createdAt.toISOString(),
        status: r.status,
        amountCents: centsToNumber(r.roundupCents),
        amountDisplay: formatCents(r.roundupCents),
        description: `Round-up on a ${formatCents(r.txnAmountCents)} payment${r.multiplier > 1 ? ` (×${r.multiplier})` : ''}`,
      })),
      ...debits.map((d) => ({
        _at: d.createdAt,
        id: d.id,
        type: 'DEBIT' as const,
        at: d.createdAt.toISOString(),
        status: d.status,
        amountCents: centsToNumber(d.amountCents),
        amountDisplay: formatCents(d.amountCents),
        description: 'Weekly sweep to the fund',
      })),
      ...allocations.map((a) => ({
        _at: a.createdAt,
        id: a.id,
        type: 'UNITS_BOUGHT' as const,
        at: a.createdAt.toISOString(),
        status: 'CONFIRMED',
        amountCents: centsToNumber(a.amountCents),
        amountDisplay: formatCents(a.amountCents),
        units: a.units.toFixed(6),
        description: `Bought ${a.units.toFixed(6)} units at ${a.fundOrder.price?.toFixed(8) ?? '—'}`,
      })),
      ...withdrawals.map((w) => ({
        _at: w.createdAt,
        id: w.id,
        type: 'WITHDRAWAL' as const,
        at: w.createdAt.toISOString(),
        status: w.status,
        amountCents: centsToNumber(w.payoutCents ?? w.amountCents),
        amountDisplay: formatCents(w.payoutCents ?? w.amountCents),
        ...(w.units ? { units: w.units.toFixed(6) } : {}),
        description: w.requestedAll ? 'Withdraw everything' : 'Withdrawal',
      })),
    ];
    items.sort(
      (x, y) => y._at.getTime() - x._at.getTime() || (y.id < x.id ? -1 : y.id > x.id ? 1 : 0),
    );
    const pageItems = items.slice(0, limit);
    const last = pageItems.at(-1);
    return {
      items: pageItems.map(({ _at, ...rest }) => rest),
      nextCursor:
        items.length > limit && last
          ? Buffer.from(`${last.at}|${last.id}`).toString('base64url')
          : null,
    };
  }

  // ---------- Goals (display only: all money sits in one fund holding) ----------

  private async goalView(userId: string) {
    const fund = await this.funds.activeFund();
    const latest = await this.funds.latestPrice(fund.id);
    const { held } = await this.holdings(userId);
    const value = latest ? valueInCents(held, latest.price) : 0n;
    return (g: { id: string; name: string; targetCents: bigint; createdAt: Date }) => {
      const pct = g.targetCents > 0n ? Number((value * 10_000n) / g.targetCents) / 100 : 0;
      return {
        id: g.id,
        name: g.name,
        target: money(g.targetCents),
        progress: {
          value: money(value),
          percent: Math.min(pct, 100),
          reached: value >= g.targetCents,
        },
        createdAt: g.createdAt.toISOString(),
      };
    };
  }

  async listGoals(userId: string) {
    const [goals, view] = await Promise.all([
      this.prisma.goal.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
      this.goalView(userId),
    ]);
    return goals.map(view);
  }

  async createGoal(userId: string, body: GoalBody) {
    if ((await this.prisma.goal.count({ where: { userId } })) >= MAX_GOALS) {
      throw Errors.conflict('GOAL_LIMIT', `At most ${MAX_GOALS} goals`);
    }
    const g = await this.prisma.goal.create({
      data: { userId, name: body.name, targetCents: BigInt(body.targetCents) },
    });
    return (await this.goalView(userId))(g);
  }

  async updateGoal(userId: string, id: string, body: GoalBody) {
    const updated = await this.prisma.goal.updateMany({
      where: { id, userId },
      data: { name: body.name, targetCents: BigInt(body.targetCents) },
    });
    if (updated.count !== 1)
      throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Goal not found');
    return (await this.goalView(userId))(
      await this.prisma.goal.findUniqueOrThrow({ where: { id } }),
    );
  }

  async deleteGoal(userId: string, id: string) {
    const deleted = await this.prisma.goal.deleteMany({ where: { id, userId } });
    if (deleted.count !== 1)
      throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Goal not found');
  }
}
