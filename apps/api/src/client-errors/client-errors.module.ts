import { Module } from '@nestjs/common';
import { AdminClientErrorsController, ClientErrorsController } from './client-errors.controller.js';
import { ClientErrorsService } from './client-errors.service.js';

@Module({
  controllers: [ClientErrorsController, AdminClientErrorsController],
  providers: [ClientErrorsService],
  exports: [ClientErrorsService],
})
export class ClientErrorsModule {}
