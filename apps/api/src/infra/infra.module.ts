import { Global, Module } from '@nestjs/common';
import { FieldCryptoService } from './field-crypto.service.js';
import { PrismaService } from './prisma.service.js';
import { RedisService } from './redis.service.js';

@Global()
@Module({
  providers: [PrismaService, RedisService, FieldCryptoService],
  exports: [PrismaService, RedisService, FieldCryptoService],
})
export class InfraModule {}
