import { Global, HttpStatus, Inject, Injectable, Module } from '@nestjs/common';
import { parsePrice, type Price } from '@roundup/domain';
import type { AppConfig } from '@roundup/shared';
import Decimal from 'decimal.js';
import { ApiError } from '../common/api-error.js';
import { APP_CONFIG } from '../config.module.js';
import type { Fund } from '../generated/prisma/client.js';
import { PrismaService } from '../infra/prisma.service.js';

export const RISK_DISCLOSURE =
  'Returns are not guaranteed. The value of your investment can go down as well as up.';
export const HISTORICAL_LABEL = 'Historical returns, not guaranteed';

/** Phase 1 invests in one fund: FUND_ID if configured, else the earliest active fund. */
@Injectable()
export class FundService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly prisma: PrismaService,
  ) {}

  async activeFund(): Promise<Fund> {
    const fund = this.config.FUND_ID
      ? await this.prisma.fund.findFirst({ where: { id: this.config.FUND_ID, active: true } })
      : await this.prisma.fund.findFirst({
          where: { active: true },
          orderBy: { createdAt: 'asc' },
        });
    if (!fund)
      throw new ApiError(HttpStatus.SERVICE_UNAVAILABLE, 'FUND_UNAVAILABLE', 'No active fund');
    return fund;
  }

  async latestPrice(fundId: string): Promise<{ price: Price; priceDate: string } | null> {
    const p = await this.prisma.fundPrice.findFirst({
      where: { fundId },
      orderBy: { priceDate: 'desc' },
    });
    return p
      ? {
          price: parsePrice(p.pricePerUnit.toFixed(8)),
          priceDate: p.priceDate.toISOString().slice(0, 10),
        }
      : null;
  }

  /** Price change over trailing periods, from stored daily prices. Null when there's no history. */
  async historicalReturns(fundId: string) {
    const latest = await this.prisma.fundPrice.findFirst({
      where: { fundId },
      orderBy: { priceDate: 'desc' },
    });
    const periods = [30, 90, 365];
    const out: { days: number; returnPct: string | null; from: string | null }[] = [];
    for (const days of periods) {
      if (!latest) {
        out.push({ days, returnPct: null, from: null });
        continue;
      }
      const since = new Date(latest.priceDate.getTime() - days * 86_400_000);
      const old = await this.prisma.fundPrice.findFirst({
        where: { fundId, priceDate: { lte: since } },
        orderBy: { priceDate: 'desc' },
      });
      out.push({
        days,
        returnPct: old
          ? new Decimal(latest.pricePerUnit.toString())
              .div(old.pricePerUnit.toString())
              .minus(1)
              .mul(100)
              .toFixed(2)
          : null,
        from: old ? old.priceDate.toISOString().slice(0, 10) : null,
      });
    }
    return out;
  }

  /** `GET /v1/fund`: who manages and holds the money, price, labelled historical returns. */
  async info() {
    const fund = await this.activeFund();
    const [latest, returns] = await Promise.all([
      this.latestPrice(fund.id),
      this.historicalReturns(fund.id),
    ]);
    return {
      id: fund.id,
      name: fund.name,
      manager: fund.manager,
      licenceNumber: fund.licenceNo,
      custodian: fund.custodian,
      currency: fund.currency,
      latestPrice: latest ? { pricePerUnit: latest.price, priceDate: latest.priceDate } : null,
      historicalReturns: { label: HISTORICAL_LABEL, guaranteed: false, periods: returns },
      riskDisclosure: RISK_DISCLOSURE,
      documentsUrl: this.config.FUND_DOCUMENTS_URL,
      withdrawalServiceLevel: this.config.WITHDRAWAL_SLA_TEXT,
      fees: this.config.FEE_DISCLOSURE,
    };
  }
}

@Global()
@Module({ providers: [FundService], exports: [FundService] })
export class FundModule {}
