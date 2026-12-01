import { Global, Module } from '@nestjs/common';
import { AlertNotifierService } from './alert-notifier.service.js';
import { AlertsService } from './alerts.service.js';
import { MetricsService } from './metrics.service.js';
import { MetricsController } from './monitoring.controller.js';

@Global()
@Module({
  controllers: [MetricsController],
  providers: [AlertsService, AlertNotifierService, MetricsService],
  exports: [AlertsService, AlertNotifierService, MetricsService],
})
export class MonitoringModule {}
