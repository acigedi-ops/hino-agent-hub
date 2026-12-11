-- One row per file sent in an assistant chat, so the chat can show it again. The file itself stays where it already
-- lives: in the contact's Documents once saved, or in the waiting list (AssistantUpload) for a day.
CREATE TABLE "AssistantSent" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "chatId" TEXT NOT NULL,
  "turnId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "uploadId" TEXT,
  "documentId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AssistantSent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AssistantSent_chatId_createdAt_idx" ON "AssistantSent"("chatId", "createdAt");
CREATE INDEX "AssistantSent_uploadId_idx" ON "AssistantSent"("uploadId");
ALTER TABLE "AssistantSent" ADD CONSTRAINT "AssistantSent_chatId_fkey" FOREIGN KEY ("chatId") REFERENCES "AssistantChat"("id") ON DELETE CASCADE ON UPDATE CASCADE;
