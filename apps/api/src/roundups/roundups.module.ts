import { Module } from '@nestjs/common';
import { RoundUpsController } from './roundups.controller.js';
import { RoundUpsService } from './roundups.service.js';

@Module({
  controllers: [RoundUpsController],
  providers: [RoundUpsService],
  exports: [RoundUpsService],
})
export class RoundUpsModule {}
