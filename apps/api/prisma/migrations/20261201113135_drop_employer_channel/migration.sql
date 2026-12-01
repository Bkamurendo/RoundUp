-- DropForeignKey
ALTER TABLE "employer_admins" DROP CONSTRAINT "employer_admins_employer_id_fkey";

-- DropForeignKey
ALTER TABLE "employer_invites" DROP CONSTRAINT "employer_invites_employer_id_fkey";

-- DropTable
DROP TABLE "employer_admins";

-- DropTable
DROP TABLE "employer_invites";

-- DropTable
DROP TABLE "employers";

-- DropEnum
DROP TYPE "InviteStatus";

