/** Response shapes used by the app (subset of docs/openapi.json). Amounts are integer cents. */
export interface Money {
  cents: number;
  display: string;
}

export interface Me {
  id: string;
  phoneMasked: string;
  name: string | null;
  kycTier: number;
  hasPin: boolean;
  pinLocked: boolean;
  requiredConsentsAccepted: boolean;
  limits: { monthlyInvestmentLimitCents: number; monthlyInvestmentLimitDisplay: string };
  consents: {
    type: 'TERMS' | 'RISK' | 'DATA';
    currentVersion: string;
    acceptedVersion: string | null;
    upToDate: boolean;
  }[];
}

export interface KycStatus {
  kycTier: number;
  monthlyInvestmentLimitDisplay: string;
  latestCase: {
    id: string;
    status: string;
    requestedTier: number;
    resultReason: string | null;
  } | null;
}

export interface Source {
  id: string;
  type: string;
  provider: string;
  maskedAccount: string;
  status: string;
  linkedAt: string | null;
}

export interface Portfolio {
  fund: { id: string; name: string };
  units: string;
  redeemableUnits: string;
  pendingWithdrawalUnits: string;
  price: { pricePerUnit: string; priceDate: string } | null;
  value: Money;
  redeemableValue: Money;
  invested: Money;
  gainLoss: Money & { label: string };
  inTransitToFund: Money;
  pendingRoundUps: Money;
  riskDisclosure: string;
}

export interface Summary {
  weekKey: string;
  thisWeekPendingCents: number;
  thisWeekPendingDisplay: string;
  thisWeekRoundUps: number;
  capRemainingDisplay: string;
  topupCents: number;
  nextSweepEstimateDisplay: string;
  nextSweepAt: string;
  paused: boolean;
  multiplier: number;
}

export interface ActivityItem {
  id: string;
  type: 'ROUNDUP' | 'DEBIT' | 'UNITS_BOUGHT' | 'WITHDRAWAL';
  at: string;
  status: string;
  amountDisplay: string;
  units?: string;
  description: string;
}

export interface Settings {
  multiplier: number;
  weeklyCapCents: number;
  topupCents: number;
  paused: boolean;
  limits: { maxMultiplier: number; maxWeeklyCap: Money; topupRange: { min: Money; max: Money } };
}

export interface Goal {
  id: string;
  name: string;
  target: Money;
  progress: { value: Money; percent: number; reached: boolean };
}

export interface Withdrawal {
  id: string;
  status: string;
  all: boolean;
  requestedDisplay: string;
  payoutDisplay: string | null;
  units: string | null;
  failureReason: string | null;
  expected: string;
}

export interface Ticket {
  id: string;
  category: string;
  status: string;
  openedAt: string;
  messages: { from: 'USER' | 'ADMIN'; body: string; at: string }[];
}

export interface FundInfo {
  name: string;
  manager: string;
  licenceNumber: string;
  custodian: string;
  latestPrice: { pricePerUnit: string; priceDate: string } | null;
  historicalReturns: { label: string; periods: { days: number; returnPct: string | null }[] };
  riskDisclosure: string;
  documentsUrl: string;
  withdrawalServiceLevel: string;
  fees: string;
}
