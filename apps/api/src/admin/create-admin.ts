/**
 * Create (or rotate the token of) an admin user and print the token once:
 *   pnpm --filter @roundup/api admin:create --email ops@example.com --name "Ops One" --role OPS
 * The token is shown only here; only its hash is stored.
 */
import { parseArgs } from 'node:util';
import { PrismaPg } from '@prisma/adapter-pg';
import { ADMIN_ROLES, type AdminRoleName, loadConfig } from '@roundup/shared';
import { PrismaClient } from '../generated/prisma/client.js';
import { hashAdminToken, newAdminToken } from './admin-auth.js';

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' } },
  });
  const role = values.role as AdminRoleName | undefined;
  if (!values.email || !values.name || !role || !ADMIN_ROLES.includes(role)) {
    console.error(`usage: --email <email> --name <name> --role <${ADMIN_ROLES.join('|')}>`);
    process.exit(2);
  }
  const config = loadConfig();
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: config.DATABASE_URL }),
  });
  const token = newAdminToken();
  try {
    const admin = await prisma.adminUser.upsert({
      where: { email: values.email },
      update: { name: values.name, role, tokenHash: hashAdminToken(token), active: true },
      create: { email: values.email, name: values.name, role, tokenHash: hashAdminToken(token) },
    });
    await prisma.auditLog.create({
      data: {
        actorType: 'SYSTEM',
        action: 'ADMIN_TOKEN_ISSUED',
        entity: 'AdminUser',
        entityId: admin.id,
        after: { role },
      },
    });
    console.warn(`Admin ${admin.email} (${role}). Token (shown once):\n${token}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
