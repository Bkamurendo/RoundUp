import { Module } from '@nestjs/common';
import { ReconciliationModule } from '../reconciliation/reconciliation.module.js';
import { SweepModule } from '../sweep/sweep.module.js';
import { JobsSchedulerService } from './jobs-scheduler.service.js';

@Module({
  imports: [SweepModule, ReconciliationModule],
  providers: [JobsSchedulerService],
  exports: [JobsSchedulerService],
})
export class JobsModule {}
