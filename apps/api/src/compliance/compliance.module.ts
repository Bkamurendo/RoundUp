import { Global, Module } from '@nestjs/common';
import { LedgerService } from '../ledger/ledger.service.js';
import { ComplianceService } from './compliance.service.js';

@Global()
@Module({
  providers: [ComplianceService, LedgerService],
  exports: [ComplianceService, LedgerService],
})
export class ComplianceModule {}
