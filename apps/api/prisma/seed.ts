/**
 * Development seed: one mock fund with 30 days of prices, system ledger accounts and three test
 * users. Idempotent — safe to run repeatedly. Phone numbers are fictional test numbers; no PINs
 * or other secrets are seeded (sign in via OTP to set one).
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { loadConfig } from '@roundup/shared';
import Decimal from 'decimal.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { FieldCrypto, masterKeyFrom } from '../src/infra/field-crypto.service.js';
import { SYSTEM_OWNER_ID } from '../src/ledger/constants.js';

const FUND_ID = '00000000-0000-4000-8000-000000000001';
const SYSTEM_ACCOUNTS = [
  { code: 'COMMITMENTS_CONTRA', asset: 'USD_CENTS' },
  { code: 'EXTERNAL_USER_FUNDS', asset: 'USD_CENTS' },
  { code: 'FUND_UNITS_ISSUED', asset: 'FUND_UNITS' },
] as const;
const TEST_USERS = [
  { phone: '+263770000001', name: 'Test User One', dob: '1990-04-12', kycTier: 2 },
  { phone: '+263770000002', name: 'Test User Two', dob: '1985-09-30', kycTier: 1 },
  { phone: '+263770000003', name: null, dob: null, kycTier: 0 },
];

async function main(): Promise<void> {
  const config = loadConfig();
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: config.DATABASE_URL }),
  });
  const crypto = new FieldCrypto(masterKeyFrom(config.DATA_ENCRYPTION_KEY));

  try {
    await prisma.fund.upsert({
      where: { id: FUND_ID },
      update: {},
      create: {
        id: FUND_ID,
        name: 'Mock USD Money Market Fund',
        manager: 'Mock Asset Management (test data)',
        licenceNo: 'TEST-LICENCE-0001',
        custodian: 'Mock Custodian (test data)',
      },
    });

    // Deterministic gentle upward drift from US$1.00000000.
    let price = new Decimal(1);
    const today = new Date();
    for (let i = 29; i >= 0; i--) {
      const d = new Date(
        Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i),
      );
      await prisma.fundPrice.upsert({
        where: { fundId_priceDate: { fundId: FUND_ID, priceDate: d } },
        update: {},
        create: { fundId: FUND_ID, priceDate: d, pricePerUnit: price.toFixed(8), source: 'SEED' },
      });
      price = price.mul(new Decimal(1).plus(new Decimal(((i * 7) % 5) + 1).div(100_000)));
    }

    for (const a of SYSTEM_ACCOUNTS) {
      await prisma.ledgerAccount.upsert({
        where: {
          ownerType_ownerId_code: { ownerType: 'SYSTEM', ownerId: SYSTEM_OWNER_ID, code: a.code },
        },
        update: {},
        create: { ownerType: 'SYSTEM', ownerId: SYSTEM_OWNER_ID, ...a },
      });
    }

    for (const u of TEST_USERS) {
      const phoneHash = crypto.hash(u.phone, 'phone');
      const user = await prisma.user.upsert({
        where: { phoneHash },
        update: {},
        create: {
          phoneEnc: crypto.encrypt(u.phone),
          phoneHash,
          name: u.name,
          dob: u.dob ? new Date(u.dob) : null,
          kycTier: u.kycTier,
          roundUpSettings: { create: { weeklyCapCents: BigInt(config.DEFAULT_WEEKLY_CAP_CENTS) } },
        },
      });
      for (const [type, version] of [
        ['TERMS', config.TERMS_VERSION],
        ['RISK', config.RISK_DISCLOSURE_VERSION],
        ['DATA', config.DATA_CONSENT_VERSION],
      ] as const) {
        const has = await prisma.consent.findFirst({ where: { userId: user.id, type, version } });
        if (!has) await prisma.consent.create({ data: { userId: user.id, type, version } });
      }
    }
    console.warn(
      `Seeded fund, 30 prices, ${SYSTEM_ACCOUNTS.length} system accounts, ${TEST_USERS.length} users`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
