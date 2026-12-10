import "server-only";
import { db } from "@/lib/db";

/** How many past chats the list shows, and how many earlier messages the assistant is given as context. */
export const CHAT_LIST_LIMIT = 100;
export const CONTEXT_TURNS = 20;

/** A file sent with a message. "gone" means the hub no longer holds it: it was never saved to a contact and its day ran out, or the document was deleted. */
export type SentFile = { id: string; name: string; type: string; gone: boolean };
export type SavedTurn = { role: "user" | "assistant"; text: string; files?: SentFile[] };

/** A chat title from the person's first message: one line, cut at a word near 60 characters. */
export function chatTitle(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return "New chat";
  if (line.length <= 60) return line;
  const cut = line.slice(0, 60);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 30 ? cut.lastIndexOf(" ") : 60)}...`;
}

/** This person's chats, newest first. Chats belong to one person; nobody else, the owner included, can list them. */
export const listChats = (userId: string) =>
  db.assistantChat.findMany({ where: { userId }, orderBy: { lastAt: "desc" }, take: CHAT_LIST_LIMIT, select: { id: true, title: true, lastAt: true } });

/** One chat with its messages, or null when it is not this person's. */
export async function getChat(userId: string, id: string) {
  const chat = await db.assistantChat.findFirst({ where: { id, userId }, include: { turns: { orderBy: { createdAt: "asc" } }, sent: { orderBy: { createdAt: "asc" } } } });
  if (!chat) return null;
  const ids = (key: "documentId" | "uploadId") => chat.sent.map((f) => f[key]).filter((x): x is string => Boolean(x));
  const [docs, waiting] = chat.sent.length ? await Promise.all([
    db.document.findMany({ where: { id: { in: ids("documentId") } }, select: { id: true } }),
    db.assistantUpload.findMany({ where: { id: { in: ids("uploadId") } }, select: { id: true } }),
  ]) : [[], []];
  const held = new Set([...docs, ...waiting].map((x) => x.id));
  return {
    id: chat.id, title: chat.title,
    turns: chat.turns.map((t): SavedTurn => {
      const files = chat.sent.filter((f) => f.turnId === t.id).map((f): SentFile => ({ id: f.id, name: f.name, type: f.type, gone: !held.has(f.documentId ?? f.uploadId ?? "") }));
      return { role: t.role === "assistant" ? "assistant" : "user", text: t.text, ...(files.length ? { files } : {}) };
    }),
  };
}

/** Adds the person's message and the assistant's reply to a chat, starting a new chat when there is no id. Returns the chat id and the id of the person's message. */
export async function saveExchange(userId: string, chatId: string | null, userText: string, reply: string): Promise<{ chatId: string; turnId: string }> {
  const now = new Date();
  // A millisecond apart so the pair always reads back in order.
  const turns = [{ role: "user", text: userText, createdAt: now }, { role: "assistant", text: reply, createdAt: new Date(now.getTime() + 1) }];
  if (chatId) {
    await db.assistantChat.update({ where: { id: chatId }, data: { lastAt: now, turns: { create: turns } } });
  } else {
    chatId = (await db.assistantChat.create({ data: { userId, title: chatTitle(userText.replace(/\n\(Attached: [^\n]*\)$/, "")), lastAt: now, turns: { create: turns } }, select: { id: true } })).id;
  }
  const mine = await db.assistantTurn.findFirst({ where: { chatId, role: "user", createdAt: now }, orderBy: { createdAt: "desc" }, select: { id: true } });
  return { chatId, turnId: mine?.id ?? "" };
}

export async function renameChat(userId: string, id: string, title: string) {
  const clean = title.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!clean) return false;
  return (await db.assistantChat.updateMany({ where: { id, userId }, data: { title: clean } })).count > 0;
}

export const deleteChat = async (userId: string, id: string) => (await db.assistantChat.deleteMany({ where: { id, userId } })).count > 0;
