import { Module } from '@nestjs/common';
import { SweepModule } from '../sweep/sweep.module.js';
import { WithdrawalsModule } from '../withdrawals/withdrawals.module.js';
import { ReconciliationService } from './reconciliation.service.js';

@Module({
  imports: [SweepModule, WithdrawalsModule],
  providers: [ReconciliationService],
  exports: [ReconciliationService],
})
export class ReconciliationModule {}
