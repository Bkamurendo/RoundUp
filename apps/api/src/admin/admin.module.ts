import { Module } from '@nestjs/common';
import { KycModule } from '../kyc/kyc.module.js';
import { AdminAuthGuard } from './admin-auth.js';
import { AdminKycController } from './admin-kyc.controller.js';

@Module({ imports: [KycModule], controllers: [AdminKycController], providers: [AdminAuthGuard] })
export class AdminModule {}
