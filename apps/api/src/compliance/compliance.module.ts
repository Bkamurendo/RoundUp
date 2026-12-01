import { Global, Module } from '@nestjs/common';
import { LedgerService } from '../ledger/ledger.service.js';
import { AmlService } from './aml.service.js';
import { ComplianceService } from './compliance.service.js';

@Global()
@Module({
  providers: [ComplianceService, LedgerService, AmlService],
  exports: [ComplianceService, LedgerService, AmlService],
})
export class ComplianceModule {}
