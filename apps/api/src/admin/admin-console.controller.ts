import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  type AdminReasonBody,
  adminReasonSchema,
  type AdminSignInBody,
  adminSignInSchema,
  type AmlDecisionBody,
  amlDecisionSchema,
  type ReconRunBody,
  reconRunSchema,
  type TicketReplyBody,
  ticketReplySchema,
} from '@roundup/shared';
import { businessDate } from '@roundup/domain';
import { AuditService } from '../audit/audit.service.js';
import { ClientIp } from '../auth/guards.js';
import { ApiError, Errors } from '../common/api-error.js';
import { openApiSchema, ZodValidationPipe } from '../common/zod.js';
import { AmlService } from '../compliance/aml.service.js';
import type { AmlAlertStatus, TicketStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../infra/prisma.service.js';
import { ReconciliationService } from '../reconciliation/reconciliation.service.js';
import { SupportService } from '../support/support.service.js';
import { SweepService } from '../sweep/sweep.service.js';
import {
  type AdminContext,
  AdminAuthGuard,
  AdminSessionService,
  CurrentAdmin,
  Roles,
} from './admin-auth.js';
import { AdminUsersService } from './admin-users.service.js';

/** Console sign-in (token + authenticator code → session). Public, rate-limited, audited. */
@ApiTags('admin')
@Controller('admin/v1/auth')
export class AdminAuthController {
  constructor(private readonly sessions: AdminSessionService) {}

  @Post('session')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with email + personal token + 6-digit authenticator code' })
  @ApiBody({ schema: openApiSchema(adminSignInSchema) })
  signIn(
    @Body(new ZodValidationPipe(adminSignInSchema)) body: AdminSignInBody,
    @ClientIp() ip: string | null,
  ) {
    if (!this.sessions.ipAllowed(ip))
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'IP_NOT_ALLOWED',
        'Admin access is not allowed from this network',
      );
    return this.sessions.signIn(body.email, body.token, body.code, ip);
  }
}

const AML_STATUSES: AmlAlertStatus[] = ['OPEN', 'ESCALATED', 'DISMISSED', 'REPORTED'];
const TICKET_STATUSES: TicketStatus[] = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'];

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(AdminAuthGuard)
@Controller('admin/v1')
export class AdminConsoleController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: AdminUsersService,
    private readonly aml: AmlService,
    private readonly recon: ReconciliationService,
    private readonly support: SupportService,
    private readonly sweep: SweepService,
    private readonly audit: AuditService,
  ) {}

  @Get('me')
  async me(@CurrentAdmin() admin: AdminContext) {
    const a = await this.prisma.adminUser.findUniqueOrThrow({ where: { id: admin.adminId } });
    return { id: a.id, email: a.email, name: a.name, role: a.role };
  }

  @Get('overview')
  @ApiOperation({ summary: 'Work queues at a glance' })
  overview() {
    return this.users.overview();
  }

  // ---------- Users ----------

  @Get('users')
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  @ApiQuery({ name: 'q', required: true, description: 'User id, phone number or part of a name' })
  async search(@Query('q') q = '') {
    return { users: await this.users.search(q) };
  }

  @Get('users/:id')
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  userDetail(@Param('id', ParseUUIDPipe) id: string) {
    return this.users.detail(id);
  }

  @Post('users/:id/unmask')
  @HttpCode(200)
  @Roles('OPS', 'COMPLIANCE')
  @ApiBody({ schema: openApiSchema(adminReasonSchema) })
  unmaskUser(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) body: AdminReasonBody,
    @CurrentAdmin() admin: AdminContext,
    @ClientIp() ip: string | null,
  ) {
    return this.users.unmask(id, body.reason, admin.adminId, ip);
  }

  // ---------- Audit ----------

  @Get('audit')
  @Roles('COMPLIANCE', 'OPS')
  @ApiQuery({ name: 'entity', required: false })
  @ApiQuery({ name: 'entityId', required: false })
  @ApiQuery({ name: 'actorId', required: false })
  @ApiQuery({ name: 'action', required: false })
  @ApiQuery({ name: 'before', required: false, description: 'Cursor: entries older than this id' })
  auditLog(
    @Query('entity') entity?: string,
    @Query('entityId') entityId?: string,
    @Query('actorId') actorId?: string,
    @Query('action') action?: string,
    @Query('before') before?: string,
  ) {
    const f = Object.fromEntries(
      Object.entries({ entity, entityId, actorId, action, before }).filter(([, v]) => v),
    ) as Record<string, string>;
    return this.users.auditLog(f);
  }

  // ---------- AML ----------

  @Get('aml/alerts')
  @Roles('COMPLIANCE', 'READ_ONLY')
  @ApiQuery({ name: 'status', required: false, enum: AML_STATUSES })
  async alerts(@Query('status') status?: string) {
    if (status && !AML_STATUSES.includes(status as AmlAlertStatus))
      throw Errors.validation('Unknown status');
    return { alerts: await this.aml.list((status as AmlAlertStatus) ?? 'OPEN') };
  }

  @Post('aml/alerts/:id/decision')
  @HttpCode(200)
  @Roles('COMPLIANCE')
  @ApiBody({ schema: openApiSchema(amlDecisionSchema) })
  decideAlert(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(amlDecisionSchema)) body: AmlDecisionBody,
    @CurrentAdmin() admin: AdminContext,
    @ClientIp() ip: string | null,
  ) {
    return this.aml.decide(id, body.status, body.reason, admin.adminId, ip);
  }

  @Post('aml/alerts/:id/export')
  @HttpCode(200)
  @Roles('COMPLIANCE')
  @ApiOperation({
    summary: 'Export for a suspicious-transaction report (unmasked; reason required; audited)',
  })
  @ApiBody({ schema: openApiSchema(adminReasonSchema) })
  exportAlert(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) body: AdminReasonBody,
    @CurrentAdmin() admin: AdminContext,
    @ClientIp() ip: string | null,
  ) {
    return this.aml.export(id, body.reason, admin.adminId, ip);
  }

  // ---------- Reconciliation ----------

  @Get('reconciliation')
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  async reports() {
    return { reports: await this.recon.listReports(), openBreaks: await this.recon.openBreaks() };
  }

  @Get('reconciliation/:id')
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  report(@Param('id', ParseUUIDPipe) id: string) {
    return this.recon.report(id);
  }

  @Post('reconciliation/run')
  @HttpCode(200)
  @Roles('OPS')
  @ApiOperation({
    summary: "Reconcile a business date's fund statement (default today) and pending requests",
  })
  @ApiBody({ schema: openApiSchema(reconRunSchema) })
  async runRecon(
    @Body(new ZodValidationPipe(reconRunSchema)) body: ReconRunBody,
    @CurrentAdmin() admin: AdminContext,
  ) {
    const date = body.date ?? businessDate(new Date());
    const fundReport = await this.recon.reconcileFundStatement(date);
    const pending = await this.recon.reconcilePendingRequests(new Date());
    await this.audit.record({
      actorType: 'ADMIN',
      actorId: admin.adminId,
      action: 'RECONCILIATION_RUN_REQUESTED',
      entity: 'ReconciliationReport',
      entityId: fundReport.id,
      after: { date },
    });
    return {
      fundReport: await this.recon.report(fundReport.id),
      pendingReport: await this.recon.report(pending.id),
    };
  }

  @Post('reconciliation/breaks/:id/resolve')
  @HttpCode(200)
  @Roles('OPS', 'COMPLIANCE')
  @ApiBody({ schema: openApiSchema(adminReasonSchema) })
  resolveBreak(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) body: AdminReasonBody,
    @CurrentAdmin() admin: AdminContext,
    @ClientIp() ip: string | null,
  ) {
    return this.recon.resolve(id, body.reason, admin.adminId, ip);
  }

  // ---------- Support tickets ----------

  @Get('tickets')
  @Roles('OPS', 'COMPLIANCE', 'READ_ONLY')
  @ApiQuery({ name: 'status', required: false, enum: TICKET_STATUSES })
  async tickets(@Query('status') status?: string) {
    if (status && !TICKET_STATUSES.includes(status as TicketStatus))
      throw Errors.validation('Unknown status');
    return { tickets: await this.support.listForOps(status as TicketStatus | undefined) };
  }

  @Post('tickets/:id/reply')
  @HttpCode(200)
  @Roles('OPS')
  @ApiBody({ schema: openApiSchema(ticketReplySchema) })
  reply(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(ticketReplySchema)) body: TicketReplyBody,
    @CurrentAdmin() admin: AdminContext,
    @ClientIp() ip: string | null,
  ) {
    return this.support.reply(id, body.message, admin.adminId, ip);
  }

  @Post('tickets/:id/resolve')
  @HttpCode(200)
  @Roles('OPS')
  @ApiBody({ schema: openApiSchema(adminReasonSchema) })
  resolveTicket(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) body: AdminReasonBody,
    @CurrentAdmin() admin: AdminContext,
    @ClientIp() ip: string | null,
  ) {
    return this.support.resolve(id, body.reason, admin.adminId, ip);
  }

  // ---------- Sweep batch actions ----------

  @Post('sweeps/:id/debits/:debitId/retry')
  @HttpCode(200)
  @Roles('OPS')
  @ApiOperation({ summary: 'Send a debit awaiting its 24 h retry now (reason; audited)' })
  @ApiBody({ schema: openApiSchema(adminReasonSchema) })
  retryDebit(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('debitId', ParseUUIDPipe) debitId: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) body: AdminReasonBody,
    @CurrentAdmin() admin: AdminContext,
    @ClientIp() ip: string | null,
  ) {
    return this.sweep.retryDebitNow(id, debitId, body.reason, admin.adminId, ip);
  }

  @Post('sweeps/:id/orders/:orderId/resubmit')
  @HttpCode(200)
  @Roles('OPS')
  @ApiOperation({ summary: 'Re-submit a subscription the fund rejected (reason; audited)' })
  @ApiBody({ schema: openApiSchema(adminReasonSchema) })
  resubmit(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) body: AdminReasonBody,
    @CurrentAdmin() admin: AdminContext,
    @ClientIp() ip: string | null,
  ) {
    return this.sweep.resubmitOrder(id, orderId, body.reason, admin.adminId, ip);
  }
}
