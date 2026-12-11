-- Documents sent to clients for e-signature through SignWell.
CREATE TABLE "SignRequest" (
  "id" TEXT NOT NULL,
  "contactId" TEXT NOT NULL,
  "sentById" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "signerName" TEXT NOT NULL,
  "signerEmail" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SENT',
  "externalId" TEXT NOT NULL,
  "testMode" BOOLEAN NOT NULL DEFAULT false,
  "viewedAt" TIMESTAMP(3),
  "signedAt" TIMESTAMP(3),
  "closedAt" TIMESTAMP(3),
  "remindedAt" TIMESTAMP(3),
  "documentId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SignRequest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SignRequest_externalId_key" ON "SignRequest"("externalId");
CREATE INDEX "SignRequest_contactId_createdAt_idx" ON "SignRequest"("contactId", "createdAt");
ALTER TABLE "SignRequest" ADD CONSTRAINT "SignRequest_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SignRequest" ADD CONSTRAINT "SignRequest_sentById_fkey" FOREIGN KEY ("sentById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
