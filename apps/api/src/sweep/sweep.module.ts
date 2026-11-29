import { Module } from '@nestjs/common';
import { SweepSchedulerService } from './sweep-scheduler.service.js';
import { SweepService } from './sweep.service.js';

@Module({
  providers: [SweepService, SweepSchedulerService],
  exports: [SweepService, SweepSchedulerService],
})
export class SweepModule {}
