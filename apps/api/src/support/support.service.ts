import { HttpStatus, Injectable } from '@nestjs/common';
import { maskName, type TicketBody } from '@roundup/shared';
import { AuditService } from '../audit/audit.service.js';
import { ApiError, Errors } from '../common/api-error.js';
import type { SupportTicket, SupportTicketMessage } from '../generated/prisma/client.js';
import type { TicketStatus } from '../generated/prisma/enums.js';
import { PrismaService } from '../infra/prisma.service.js';

/** Complaints must be acknowledged within 1 working day (COMPLIANCE_SECURITY.md); tracked as 24 h. */
export const ACK_SLA_HOURS = 24;

type WithMessages = SupportTicket & { messages: SupportTicketMessage[] };

@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private view(t: WithMessages, now = new Date()) {
    const ackDue = new Date(t.openedAt.getTime() + ACK_SLA_HOURS * 3_600_000);
    return {
      id: t.id,
      category: t.category,
      status: t.status,
      openedAt: t.openedAt.toISOString(),
      firstResponseAt: t.firstResponseAt?.toISOString() ?? null,
      resolvedAt: t.resolvedAt?.toISOString() ?? null,
      ackDueAt: ackDue.toISOString(),
      ackOverdue: !t.firstResponseAt && now > ackDue,
      messages: t.messages
        .slice()
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((m) => ({ from: m.authorType, body: m.body, at: m.createdAt.toISOString() })),
    };
  }

  async create(userId: string, body: TicketBody) {
    const t = await this.prisma.$transaction(async (tx) => {
      const ticket = await tx.supportTicket.create({
        data: { userId, category: body.category, message: body.message },
      });
      await tx.supportTicketMessage.create({
        data: { ticketId: ticket.id, authorType: 'USER', authorId: userId, body: body.message },
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'TICKET_OPENED',
          entity: 'SupportTicket',
          entityId: ticket.id,
          after: { category: body.category },
        },
        tx,
      );
      return tx.supportTicket.findUniqueOrThrow({
        where: { id: ticket.id },
        include: { messages: true },
      });
    });
    return this.view(t);
  }

  async listMine(userId: string) {
    const rows = await this.prisma.supportTicket.findMany({
      where: { userId },
      include: { messages: true },
      orderBy: { openedAt: 'desc' },
    });
    return rows.map((t) => this.view(t));
  }

  async listForOps(status?: TicketStatus) {
    const rows = await this.prisma.supportTicket.findMany({
      where: status ? { status } : { status: { in: ['OPEN', 'IN_PROGRESS'] } },
      include: { messages: true, user: { select: { name: true } } },
      orderBy: { openedAt: 'asc' },
      take: 200,
    });
    return rows.map((t) => ({
      ...this.view(t),
      userId: t.userId,
      userNameMasked: maskName(t.user.name),
    }));
  }

  async reply(ticketId: string, message: string, adminId: string, ip: string | null) {
    const t = await this.prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!t) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Ticket not found');
    if (t.status === 'CLOSED' || t.status === 'RESOLVED')
      throw Errors.conflict('TICKET_CLOSED', `Ticket is ${t.status}`);
    await this.prisma.$transaction(async (tx) => {
      await tx.supportTicketMessage.create({
        data: { ticketId, authorType: 'ADMIN', authorId: adminId, body: message },
      });
      await tx.supportTicket.update({
        where: { id: ticketId },
        data: {
          status: 'IN_PROGRESS',
          ...(t.firstResponseAt ? {} : { firstResponseAt: new Date() }),
        },
      });
      await this.audit.record(
        {
          actorType: 'ADMIN',
          actorId: adminId,
          action: 'TICKET_REPLIED',
          entity: 'SupportTicket',
          entityId: ticketId,
          ip,
        },
        tx,
      );
    });
    return this.view(
      await this.prisma.supportTicket.findUniqueOrThrow({
        where: { id: ticketId },
        include: { messages: true },
      }),
    );
  }

  async resolve(ticketId: string, reason: string, adminId: string, ip: string | null) {
    const t = await this.prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!t) throw new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Ticket not found');
    if (t.status === 'RESOLVED' || t.status === 'CLOSED')
      throw Errors.conflict('TICKET_CLOSED', `Ticket is ${t.status}`);
    await this.prisma.$transaction(async (tx) => {
      await tx.supportTicketMessage.create({
        data: { ticketId, authorType: 'ADMIN', authorId: adminId, body: reason },
      });
      await tx.supportTicket.update({
        where: { id: ticketId },
        data: {
          status: 'RESOLVED',
          resolvedAt: new Date(),
          ...(t.firstResponseAt ? {} : { firstResponseAt: new Date() }),
        },
      });
      await this.audit.record(
        {
          actorType: 'ADMIN',
          actorId: adminId,
          action: 'TICKET_RESOLVED',
          entity: 'SupportTicket',
          entityId: ticketId,
          after: { reason },
          ip,
        },
        tx,
      );
    });
    return this.view(
      await this.prisma.supportTicket.findUniqueOrThrow({
        where: { id: ticketId },
        include: { messages: true },
      }),
    );
  }
}
