import { Module } from '@nestjs/common';
import { PilotController } from './pilot.controller.js';
import { PilotMetricsService } from './pilot-metrics.service.js';

@Module({ controllers: [PilotController], providers: [PilotMetricsService] })
export class PilotModule {}
