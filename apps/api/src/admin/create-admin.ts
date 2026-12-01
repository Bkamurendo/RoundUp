/**
 * Create (or rotate the token of) an admin user and print the token once:
 *   pnpm --filter @roundup/api admin:create --email ops@example.com --name "Ops One" --role OPS
 * The token is shown only here; only its hash is stored.
 */
import { parseArgs } from 'node:util';
import { PrismaPg } from '@prisma/adapter-pg';
import { ADMIN_ROLES, type AdminRoleName, loadConfig } from '@roundup/shared';
import { PrismaClient } from '../generated/prisma/client.js';
import { FieldCrypto, masterKeyFrom } from '../infra/field-crypto.service.js';
import { hashAdminToken, newAdminToken } from './admin-auth.js';
import { newTotpSecret, otpauthUri } from './totp.js';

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
  const totp = newTotpSecret();
  const crypto = new FieldCrypto(masterKeyFrom(config.DATA_ENCRYPTION_KEY));
  try {
    const admin = await prisma.adminUser.upsert({
      where: { email: values.email.toLowerCase() },
      update: {
        name: values.name,
        role,
        tokenHash: hashAdminToken(token),
        totpSecretEnc: crypto.encrypt(totp),
        totpLastStep: null,
        active: true,
      },
      create: {
        email: values.email.toLowerCase(),
        name: values.name,
        role,
        tokenHash: hashAdminToken(token),
        totpSecretEnc: crypto.encrypt(totp),
      },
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
    console.warn(
      `Admin ${admin.email} (${role}). Shown once, store securely:
` +
        `  token:         ${token}
` +
        `  authenticator: ${otpauthUri(totp, admin.email, config.APP_NAME)}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
