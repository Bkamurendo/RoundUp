-- CreateTable
CREATE TABLE "client_errors" (
    "id" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "stack" TEXT,
    "fatal" BOOLEAN NOT NULL DEFAULT false,
    "app_version" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "os_version" TEXT,
    "route" TEXT,
    "install_hash" TEXT,
    "occurred_at" TIMESTAMPTZ NOT NULL,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_errors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "client_errors_fingerprint_received_at_idx" ON "client_errors"("fingerprint", "received_at");

-- CreateIndex
CREATE INDEX "client_errors_received_at_idx" ON "client_errors"("received_at");

