import { Server } from "socket.io";
import type { IncomingMessage, ServerResponse } from "http";
import type { Server as HttpServer } from "http";
import bcrypt from "bcrypt";
import {
  db, messagesTable, usersTable,
  bannedUsersTable, friendRequestsTable, friendshipsTable, privateMessagesTable,
  promotionRequestsTable, roomAdminsTable,
} from "@workspace/db";
import { ensureAccountCode } from "./lib/account-code";
import { eq, ne, or, and, inArray, desc, gte } from "drizzle-orm";
import { logger } from "./lib/logger";
import { verifyAuthToken } from "./lib/auth-token";

interface OnlineUser { userId: number; username: string; role: string; avatar: string | null; room: RoomId | null; }
interface ActiveGame {
  p1: number; p1Name: string; p2: number; p2Name: string;
  score1: number; score2: number; currentTurn: number;
}

const ROOM_IDS = ["iraq-1", "iraq-2"] as const;
type RoomId = typeof ROOM_IDS[number];
const DEFAULT_ROOM: RoomId = "iraq-1";

const activeGames: Record<string, ActiveGame> = {};
const onlineUsers: Record<string, OnlineUser> = {};
const MAX_MESSAGES = 84;
const MAX_MSG_LEN = 188;
const COUNTED_MESSAGE_CHARACTER = /[\p{L}\p{N}]/u;
const ACCOUNT_FIELD_MAX = 20;
const ACCOUNT_SPECIAL_CHARACTERS = new Set(["ـ", "-", "†", "؟"]);
const ARABIC_SCRIPT_CHARACTER = /\p{Script=Arabic}/u;
const LETTER_CHARACTER = /\p{L}/u;

function isValidAccountField(value: string): boolean {
  let count = 0;
  for (const character of value) {
    if (character === " ") continue;
    const isLatinLetter = /^[A-Za-z]$/.test(character);
    const isArabicLetter = ARABIC_SCRIPT_CHARACTER.test(character) && LETTER_CHARACTER.test(character);
    const isNumber = /^[0-9\u0660-\u0669]$/.test(character);
    if (!isLatinLetter && !isArabicLetter && !isNumber && !ACCOUNT_SPECIAL_CHARACTERS.has(character)) return false;
    if (++count > ACCOUNT_FIELD_MAX) return false;
  }
  return count > 0;
}

function countMessageCharacters(value: string): number {
  let count = 0;
  for (const character of value) {
    if (COUNTED_MESSAGE_CHARACTER.test(character)) count++;
  }
  return count;
}

// Muted users: room + stable account ID → unmute timer handle
const mutedUsers: Record<string, ReturnType<typeof setTimeout>> = {};
const MUTE_DURATION_MS = 2 * 60 * 1000; // 2 minutes

// Server auto-close: when owner has been offline for 2 hours, block new joins
let ownerOfflineSince: number | null = null;
let serverClosedTimer: ReturnType<typeof setTimeout> | null = null;
let serverClosed = false;
const OWNER_OFFLINE_CLOSE_MS = 2 * 60 * 60 * 1000; // 2 hours

function isOwnerOnline(): boolean {
  return Object.values(onlineUsers).some(u => u.role === "owner");
}

function onOwnerLeft() {
  if (serverClosedTimer) clearTimeout(serverClosedTimer);
  ownerOfflineSince = Date.now();
  serverClosedTimer = setTimeout(() => {
    if (!isOwnerOnline()) {
      serverClosed = true;
      logger.info("Server closed: owner has been offline for 2 hours");
    }
  }, OWNER_OFFLINE_CLOSE_MS);
}

function onOwnerJoined() {
  serverClosed = false;
  ownerOfflineSince = null;
  if (serverClosedTimer) { clearTimeout(serverClosedTimer); serverClosedTimer = null; }
}

function buildUserList(room: RoomId) {
  return Object.values(onlineUsers)
    .filter(u => u.room === room)
    .map(u => ({ ...u, online: true as const }));
}

function getOnlineUser(userId: number, room?: RoomId): OnlineUser | undefined {
  return Object.values(onlineUsers).find(u => u.userId === userId && (!room || u.room === room));
}

function broadcastPresence(io: Server) {
  for (const room of ROOM_IDS) io.to(room).emit("users", buildUserList(room));
  const counts = Object.fromEntries(ROOM_IDS.map(room => [
    room,
    Object.values(onlineUsers).filter(u => u.room === room).length,
  ]));
  io.emit("roomCounts", counts);
}

async function getRoomRole(userId: number, room: RoomId, accountRole = "user"): Promise<string> {
  if (accountRole === "owner") return "owner";
  const [admin] = await db.select({ id: roomAdminsTable.id })
    .from(roomAdminsTable)
    .where(and(eq(roomAdminsTable.room, room), eq(roomAdminsTable.userId, userId)));
  return admin ? "admin" : "user";
}

export function initSocketIO(server: HttpServer<typeof IncomingMessage, typeof ServerResponse>) {
  const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] },
    maxHttpBufferSize: 5e6,
  });

  const msgRateLimiter: Record<string, number[]> = {};
  const dmRateLimiter: Record<string, number[]> = {};

  function checkRate(store: Record<string, number[]>, key: string, max: number, windowMs: number): boolean {
    const now = Date.now();
    if (!store[key]) store[key] = [];
    store[key] = store[key].filter(t => now - t < windowMs);
    if (store[key].length >= max) return false;
    store[key].push(now);
    return true;
  }

  const gameTurnTimers: Record<string, ReturnType<typeof setTimeout>> = {};
  function clearTurnTimer(userId: number) {
    const key = String(userId);
    if (gameTurnTimers[key]) { clearTimeout(gameTurnTimers[key]); delete gameTurnTimers[key]; }
  }

  function endGameSilently(userId: number) {
    const game = activeGames[String(userId)];
    if (!game) return;
    const opponent = game.p1 === userId ? game.p2 : game.p1;
    const oppSocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === opponent)?.[0];
    const p1 = game.p1; const p2 = game.p2;
    clearTurnTimer(p1); clearTurnTimer(p2);
    delete activeGames[String(p1)]; delete activeGames[String(p2)];
    if (oppSocketId) io.to(oppSocketId).emit("gameTurn", {
      rollerUserId: userId, roll: 0, score1: game.score1, score2: game.score2,
      p1, p1Name: game.p1Name, p2, p2Name: game.p2Name,
      nextTurn: opponent, winner: null, winnerName: null, disconnected: true,
    });
  }

  function doAutoRoll(userId: number) {
    const game = activeGames[String(userId)];
    if (!game || game.currentTurn !== userId) return;
    const roll = Math.floor(Math.random() * 6) + 1;
    const isP1 = game.p1 === userId;
    if (isP1) game.score1 += roll; else game.score2 += roll;
    const nextTurn = isP1 ? game.p2 : game.p1;
    game.currentTurn = nextTurn;
    const winner = game.score1 >= 100 ? game.p1 : game.score2 >= 100 ? game.p2 : null;
    const winnerName = winner === game.p1 ? game.p1Name : winner === game.p2 ? game.p2Name : null;
    const p1SocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === game.p1)?.[0];
    const p2SocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === game.p2)?.[0];
    const payload = {
      rollerUserId: userId, roll, score1: game.score1, score2: game.score2,
      p1: game.p1, p1Name: game.p1Name, p2: game.p2, p2Name: game.p2Name,
      nextTurn, winner, winnerName,
    };
    if (winner) {
      clearTurnTimer(game.p1); clearTurnTimer(game.p2);
      delete activeGames[String(game.p1)]; delete activeGames[String(game.p2)];
    }
    else startTurnTimer(nextTurn);
    if (p1SocketId) io.to(p1SocketId).emit("gameTurn", payload);
    if (p2SocketId) io.to(p2SocketId).emit("gameTurn", payload);
  }

  function startTurnTimer(userId: number) {
    clearTurnTimer(userId);
    const key = String(userId);
    gameTurnTimers[key] = setTimeout(() => { delete gameTurnTimers[key]; doAutoRoll(userId); }, 23000);
  }

  io.on("connection", (socket) => {
    logger.info({ socketId: socket.id }, "Socket connected");

    socket.on("join", async (data: { authToken?: string }) => {
      const userId = verifyAuthToken(data?.authToken ?? "");
      if (!userId) { socket.emit("authFailed"); return; }

      try {
        const [account] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
        if (!account) { socket.emit("authFailed"); return; }
        if (serverClosed && account.role !== "owner") { socket.emit("serverClosed"); return; }

        socket.data.userId = account.id;
        socket.data.username = account.username;
        socket.data.baseRole = account.role;
        socket.data.role = account.role;
        socket.data.room = null;
        socket.data.avatar = account.avatar ?? null;

        const [ban] = await db.select({ id: bannedUsersTable.id })
          .from(bannedUsersTable).where(eq(bannedUsersTable.userId, account.id));
        if (ban) { socket.emit("kicked", { reason: "banned" }); return; }

        await ensureAccountCode(account.id);
        onlineUsers[socket.id] = {
          userId: account.id, username: account.username, role: account.role,
          avatar: account.avatar ?? null, room: null,
        };
        if (account.role === "owner") onOwnerJoined();
        broadcastPresence(io);

        const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
        const friendshipsRaw = await db.select().from(friendshipsTable)
          .where(or(eq(friendshipsTable.user1Id, account.id), eq(friendshipsTable.user2Id, account.id)));
        const friendIds = friendshipsRaw.map(f => f.user1Id === account.id ? f.user2Id : f.user1Id)
          .filter((id): id is number => id !== null);
        const requests = await db.select().from(friendRequestsTable)
          .where(and(eq(friendRequestsTable.toUserId, account.id), eq(friendRequestsTable.status, "pending")));
        const promotionRequests = await db.select().from(promotionRequestsTable)
          .where(and(eq(promotionRequestsTable.toUserId, account.id), eq(promotionRequestsTable.status, "pending")));
        const dms = await db.select().from(privateMessagesTable)
          .where(and(
            or(eq(privateMessagesTable.fromUserId, account.id), eq(privateMessagesTable.toUserId, account.id)),
            gte(privateMessagesTable.createdAt, twoDaysAgo),
          ))
          .orderBy(privateMessagesTable.createdAt);

        const relatedIds = [...new Set([
          ...friendIds,
          ...requests.map(r => r.fromUserId).filter((id): id is number => id !== null),
          ...promotionRequests.map(r => r.fromUserId).filter((id): id is number => id !== null),
          ...dms.flatMap(d => [d.fromUserId, d.toUserId]).filter((id): id is number => id !== null),
        ])];
      const relatedUsers = relatedIds.length
          ? await db.select({ id: usersTable.id, username: usersTable.username, avatar: usersTable.avatar })
              .from(usersTable).where(inArray(usersTable.id, relatedIds))
          : [];
        const relatedById = new Map(relatedUsers.map(u => [u.id, u]));
        socket.emit("loadFriendData", {
          friends: friendIds.map(id => relatedById.get(id)).filter((u): u is typeof relatedUsers[number] => !!u)
            .map(u => ({ userId: u.id, username: u.username, avatar: u.avatar ?? null })),
          requests: requests.map(r => {
            const from = r.fromUserId ? relatedById.get(r.fromUserId) : undefined;
            return {
              id: r.id, fromUserId: r.fromUserId, toUserId: r.toUserId,
              fromUser: from?.username ?? r.fromUser, toUser: account.username,
              status: r.status, fromAvatar: from?.avatar ?? null, createdAt: r.createdAt.toISOString(),
            };
          }),
          promotionRequests: promotionRequests.map(r => {
            const from = r.fromUserId ? relatedById.get(r.fromUserId) : undefined;
            return {
              id: r.id, fromUserId: r.fromUserId, toUserId: r.toUserId,
              fromUser: from?.username ?? r.fromUser, toUser: account.username, room: r.room,
              status: r.status, fromAvatar: from?.avatar ?? null, createdAt: r.createdAt.toISOString(),
            };
          }),
          dms: dms.map(d => ({
            id: d.id, fromUserId: d.fromUserId, toUserId: d.toUserId,
            fromUser: (d.fromUserId && relatedById.get(d.fromUserId)?.username) ?? d.fromUser,
            toUser: (d.toUserId && relatedById.get(d.toUserId)?.username) ?? d.toUser,
            text: d.text, createdAt: d.createdAt.toISOString(), readAt: d.readAt?.toISOString() ?? null,
          })),
        });
      } catch (err) { logger.error({ err }, "Error joining authenticated account"); }
    });

    socket.on("getOwnerAccountDirectory", async () => {
      const userId = socket.data.userId as number | undefined;
      if (!userId) return;

      try {
        const [requester] = await db.select({ role: usersTable.role })
          .from(usersTable).where(eq(usersTable.id, userId));
        if (requester?.role !== "owner") {
          socket.emit("ownerAccountDirectoryError");
          return;
        }

        const accounts = await db.select({
          userId: usersTable.id,
          username: usersTable.username,
          role: usersTable.role,
          avatar: usersTable.avatar,
        }).from(usersTable).where(ne(usersTable.id, userId)).orderBy(usersTable.id);
        socket.emit("ownerAccountDirectory", accounts.map(account => ({
          ...account,
          avatar: account.avatar ?? null,
        })));
      } catch (err) {
        logger.error({ err, userId }, "Error loading owner account directory");
        socket.emit("ownerAccountDirectoryError");
      }
    });

    socket.on("enterRoom", async (requestedRoom: string) => {
      if (!ROOM_IDS.includes(requestedRoom as RoomId) || !socket.data.userId) return;
      const room = requestedRoom as RoomId;
      const previousRoom = socket.data.room as RoomId | null;
      if (previousRoom && previousRoom !== room) socket.leave(previousRoom);

      socket.join(room);
      socket.data.room = room;
      socket.data.role = await getRoomRole(socket.data.userId, room, socket.data.baseRole);
      if (onlineUsers[socket.id]) {
        onlineUsers[socket.id].room = room;
        onlineUsers[socket.id].role = socket.data.role;
      }

      try {
        const rawMessages = await db.select().from(messagesTable)
          .where(eq(messagesTable.room, room))
          .orderBy(desc(messagesTable.createdAt)).limit(MAX_MESSAGES);
        rawMessages.reverse();
        socket.emit("roomEntered", {
          room,
          role: socket.data.role,
          messages: rawMessages.map(m => ({
            id: m.id, user: m.user, text: m.text,
            userRole: m.userRole, userAvatar: m.userAvatar ?? null,
            createdAt: m.createdAt.toISOString(),
          })),
        });
      } catch (err) { logger.error({ err }, "Error loading room messages"); }

      broadcastPresence(io);
    });

    socket.on("leaveRoom", () => {
      const room = socket.data.room as RoomId | null;
      if (room) {
        socket.leave(room);
        socket.data.room = null;
        socket.data.role = socket.data.baseRole ?? "user";
        if (onlineUsers[socket.id]) {
          onlineUsers[socket.id].room = null;
          onlineUsers[socket.id].role = socket.data.role;
        }
      }
      socket.emit("roomLeft");
      broadcastPresence(io);
    });

    socket.on("message", async (text: string) => {
      const room = socket.data.room as RoomId | null;
      const userId = socket.data.userId as number | undefined;
      if (!room || !userId || !socket.data.username || typeof text !== "string" || !text.trim()) return;
      if (!checkRate(msgRateLimiter, String(userId), 6, 5000)) return;
      if (countMessageCharacters(text) > MAX_MSG_LEN) return;
      if (mutedUsers[`${room}:${userId}`]) { socket.emit("muted"); return; }
      try {
        const [msg] = await db.insert(messagesTable).values({
          user: socket.data.username, userId, text: text.trim(),
          room,
          userRole: socket.data.role ?? "user", userAvatar: socket.data.avatar ?? null,
        }).returning();
        io.to(room).emit("message", {
          id: msg.id, userId: msg.userId, user: msg.user, text: msg.text,
          userRole: msg.userRole, userAvatar: msg.userAvatar ?? null,
          createdAt: msg.createdAt.toISOString(),
        });
        const allMsgs = await db.select({ id: messagesTable.id }).from(messagesTable)
          .where(eq(messagesTable.room, room))
          .orderBy(messagesTable.createdAt);
        if (allMsgs.length > MAX_MESSAGES) {
          const idsToDelete = allMsgs.slice(0, allMsgs.length - MAX_MESSAGES).map(m => m.id);
          if (idsToDelete.length > 0) await db.delete(messagesTable).where(inArray(messagesTable.id, idsToDelete));
        }
      } catch (err) { logger.error({ err }, "Error saving message"); }
    });

    socket.on("deleteMessage", async ({ id }: { id: number }) => {
      const me = socket.data.userId as number | undefined;
      const room = socket.data.room as RoomId | null;
      if (!me || !room || typeof id !== "number") return;
      try {
        const [msg] = await db.select().from(messagesTable).where(eq(messagesTable.id, id));
        if (!msg) return;
        // Only allow the owner of the message to delete it
        if (msg.userId !== me || msg.room !== room) return;
        await db.delete(messagesTable).where(eq(messagesTable.id, id));
        io.to(room).emit("messageDeleted", id);
      } catch (err) { logger.error({ err }, "Error deleting message"); }
    });

    socket.on("clear", async () => {
      const room = socket.data.room as RoomId | null;
      if (!room || !["owner", "admin"].includes(socket.data.role)) return;
      try {
        await db.delete(messagesTable).where(eq(messagesTable.room, room));
        io.to(room).emit("clear");
      }
      catch (err) { logger.error({ err }, "Error clearing messages"); }
    });

    socket.on("muteUser", ({ userId }: { userId: number }) => {
      const room = socket.data.room as RoomId | null;
      if (!room || socket.data.role !== "owner") return;
      const target = getOnlineUser(userId, room);
      if (!target || target.role === "owner") return;
      const muteKey = `${room}:${userId}`;
      if (mutedUsers[muteKey]) clearTimeout(mutedUsers[muteKey]);
      const targetSocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === userId && u.room === room)?.[0];
      if (targetSocketId) io.to(targetSocketId).emit("muted");
      io.to(room).emit("userMuted", { userId, username: target.username });
      mutedUsers[muteKey] = setTimeout(() => { delete mutedUsers[muteKey]; }, MUTE_DURATION_MS);
    });

    socket.on("typingDM", ({ toUserId }: { toUserId: number }) => {
      const fromUserId = socket.data.userId as number | undefined;
      if (!fromUserId || !toUserId) return;
      const targetSocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === toUserId)?.[0];
      if (targetSocketId) io.to(targetSocketId).emit("dmTyping", { fromUserId });
    });

    socket.on("offerPromotion", async (targetUserId: number) => {
      const room = socket.data.room as RoomId | null;
      if (!room || !["owner", "admin"].includes(socket.data.role)) return;
      const fromUserId = socket.data.userId as number | undefined;
      if (!fromUserId || !targetUserId || fromUserId === targetUserId) return;
      try {
        const targetSocketId = Object.entries(onlineUsers)
          .find(([, u]) => u.userId === targetUserId && u.room === room)?.[0];
        const target = onlineUsers[targetSocketId ?? ""];
        if (!targetSocketId || !target || await getRoomRole(targetUserId, room, target.role) !== "user") return;
        const [existing] = await db.select({ id: promotionRequestsTable.id })
          .from(promotionRequestsTable)
          .where(and(
            eq(promotionRequestsTable.fromUserId, fromUserId),
            eq(promotionRequestsTable.toUserId, targetUserId),
            eq(promotionRequestsTable.room, room),
            eq(promotionRequestsTable.status, "pending"),
          ));
        if (existing) return;
        const fromUser = socket.data.username as string;
        const [request] = await db.insert(promotionRequestsTable)
          .values({
            fromUserId, toUserId: targetUserId, fromUser, toUser: target.username, room, status: "pending",
          }).returning();
        io.to(targetSocketId).emit("promotionRequestReceived", {
          id: request.id, fromUserId, toUserId: targetUserId, fromUser, toUser: target.username, room,
          fromAvatar: socket.data.avatar ?? null, status: "pending",
          createdAt: request.createdAt.toISOString(),
        });
      } catch (err) { logger.error({ err }, "Error creating promotion request"); }
    });

    socket.on("respondToPromotion", async (data: { id: number; accepted: boolean }) => {
      const targetUserId = socket.data.userId as number | undefined;
      if (!targetUserId || typeof data?.id !== "number") return;
      try {
        const [request] = await db.select().from(promotionRequestsTable)
          .where(and(
            eq(promotionRequestsTable.id, data.id),
            eq(promotionRequestsTable.toUserId, targetUserId),
            eq(promotionRequestsTable.status, "pending"),
          ));
        if (!request) return;
        await db.update(promotionRequestsTable)
          .set({ status: data.accepted ? "accepted" : "rejected" })
          .where(eq(promotionRequestsTable.id, request.id));
        socket.emit("promotionRequestRemoved", { id: request.id });
        if (!data.accepted) return;
        const requestRoom = request.room as RoomId;
        const [existingAdmin] = await db.select({ id: roomAdminsTable.id })
          .from(roomAdminsTable)
          .where(and(eq(roomAdminsTable.room, requestRoom), eq(roomAdminsTable.userId, targetUserId)));
        if (!existingAdmin) {
          await db.insert(roomAdminsTable).values({
            room: requestRoom, userId: targetUserId, username: socket.data.username,
          });
        }
        const targetSocketId = Object.entries(onlineUsers)
          .find(([, u]) => u.userId === targetUserId && u.room === requestRoom)?.[0];
        if (targetSocketId) {
          onlineUsers[targetSocketId].role = "admin";
          io.to(targetSocketId).emit("roleUpdated", { role: "admin", room: requestRoom });
        }
        if ((socket.data.room as RoomId | null) === requestRoom) {
          socket.emit("roleUpdated", { role: socket.data.role, room: requestRoom });
        }
        broadcastPresence(io);
      } catch (err) { logger.error({ err }, "Error responding to promotion request"); }
    });

    socket.on("revokeAdmin", async (targetUserId: number) => {
      const room = socket.data.room as RoomId | null;
      if (!room || socket.data.role !== "owner" || !targetUserId) return;
      try {
        await db.delete(roomAdminsTable).where(and(
          eq(roomAdminsTable.room, room), eq(roomAdminsTable.userId, targetUserId),
        ));
        const targetSocketId = Object.entries(onlineUsers)
          .find(([, u]) => u.userId === targetUserId && u.room === room)?.[0];
        if (targetSocketId) {
          onlineUsers[targetSocketId].role = "user";
          io.to(targetSocketId).emit("roleUpdated", { role: "user", room });
        }
        broadcastPresence(io);
      } catch (err) { logger.error({ err }, "Error revoking admin"); }
    });

    socket.on("banUser", async (targetUserId: number) => {
      const room = socket.data.room as RoomId | null;
      const myRole = socket.data.role;
      if (!room || !["owner", "admin"].includes(myRole) || !targetUserId) return;
      const targetUser = getOnlineUser(targetUserId, room);
      const targetRole = targetUser?.role;
      if (!targetUser) return;
      if (targetRole === "owner") return;
      if (myRole === "admin" && targetRole !== "user") return;
      try {
        const [userData] = await db.select().from(usersTable).where(eq(usersTable.id, targetUserId));
        if (!userData) return;
        await db.insert(bannedUsersTable).values({
          userId: targetUserId, username: userData.username,
          bannedByUserId: socket.data.userId, bannedBy: socket.data.username,
          avatar: userData.avatar ?? null,
        }).onConflictDoNothing();
        for (const [targetSocketId, online] of Object.entries(onlineUsers)) {
          if (online.userId === targetUserId) {
            io.to(targetSocketId).emit("kicked", { reason: "banned" });
            delete onlineUsers[targetSocketId];
          }
        }
        broadcastPresence(io);
      } catch (err) { logger.error({ err }, "Error banning user"); }
    });

    socket.on("getBannedList", async () => {
      if (!["owner", "admin"].includes(socket.data.role)) return;
      try {
        const banned = await db.select().from(bannedUsersTable);
        const bannedIds = banned.map(b => b.userId).filter((id): id is number => id !== null);
        const bannedAccounts = bannedIds.length
          ? await db.select({ id: usersTable.id, username: usersTable.username })
              .from(usersTable).where(inArray(usersTable.id, bannedIds))
          : [];
        const nameById = new Map(bannedAccounts.map(user => [user.id, user.username]));
        socket.emit("bannedList", banned.map(b => ({
          userId: b.userId, username: (b.userId && nameById.get(b.userId)) ?? b.username, bannedBy: b.bannedBy,
          bannedAt: b.bannedAt.toISOString(), avatar: b.avatar ?? null,
        })));
      } catch (err) { logger.error({ err }, "Error getting banned list"); }
    });

    socket.on("unbanUser", async (userId: number) => {
      if (!["owner", "admin"].includes(socket.data.role) || !userId) return;
      try {
        await db.delete(bannedUsersTable).where(eq(bannedUsersTable.userId, userId));
        const banned = await db.select().from(bannedUsersTable);
        socket.emit("bannedList", banned.map(b => ({
          userId: b.userId, username: b.username, bannedBy: b.bannedBy,
          bannedAt: b.bannedAt.toISOString(), avatar: b.avatar ?? null,
        })));
      } catch (err) { logger.error({ err }, "Error unbanning user"); }
    });

    socket.on("sendFriendRequest", async ({ toUserId }: { toUserId: number }) => {
      const fromUserId = socket.data.userId as number | undefined;
      if (!fromUserId || !toUserId || fromUserId === toUserId) return;
      try {
        const [existingFriend] = await db.select().from(friendshipsTable)
          .where(or(
            and(eq(friendshipsTable.user1Id, fromUserId), eq(friendshipsTable.user2Id, toUserId)),
            and(eq(friendshipsTable.user1Id, toUserId), eq(friendshipsTable.user2Id, fromUserId)),
          ));
        if (existingFriend) return;
        const [targetUser] = await db.select().from(usersTable).where(eq(usersTable.id, toUserId));
        if (!targetUser) return;
        const [pendingRequest] = await db.select({ id: friendRequestsTable.id })
          .from(friendRequestsTable)
          .where(and(
            eq(friendRequestsTable.fromUserId, fromUserId),
            eq(friendRequestsTable.toUserId, toUserId),
            eq(friendRequestsTable.status, "pending"),
          ));
        if (pendingRequest) return;
        const fromUser = socket.data.username as string;
        const [request] = await db.insert(friendRequestsTable)
          .values({ fromUserId, toUserId, fromUser, toUser: targetUser.username, status: "pending" }).returning();
        const targetSocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === toUserId)?.[0];
        if (targetSocketId) {
          io.to(targetSocketId).emit("friendRequestReceived", {
            id: request.id, fromUserId, toUserId, fromUser, toUser: targetUser.username, status: "pending",
            fromAvatar: socket.data.avatar ?? null, createdAt: request.createdAt.toISOString(),
          });
        }
      } catch (err) { logger.error({ err }, "Error adding friend"); }
    });

    // Force add friend (owner only)
    socket.on("forceAddFriend", async ({ toUserId }: { toUserId: number }) => {
      if (socket.data.role !== "owner") return;
      const fromUserId = socket.data.userId as number | undefined;
      if (!fromUserId || !toUserId || fromUserId === toUserId) return;
      try {
        const [existing] = await db.select().from(friendshipsTable)
          .where(or(
            and(eq(friendshipsTable.user1Id, fromUserId), eq(friendshipsTable.user2Id, toUserId)),
            and(eq(friendshipsTable.user1Id, toUserId), eq(friendshipsTable.user2Id, fromUserId)),
          ));
        const [target] = await db.select().from(usersTable).where(eq(usersTable.id, toUserId));
        if (!target) return;
        const fromUser = socket.data.username as string;
        if (!existing) {
          await db.insert(friendshipsTable).values({
            user1Id: fromUserId, user2Id: toUserId, user1: fromUser, user2: target.username,
          });
        }
        const targetSocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === toUserId)?.[0];
        if (targetSocketId) {
          io.to(targetSocketId).emit("forceAdded", {
            userId: fromUserId, byUser: fromUser, byAvatar: socket.data.avatar ?? null,
          });
        }
      } catch (err) { logger.error({ err }, "Error force adding friend"); }
    });

    socket.on("respondFriendRequest", async ({ requestId, accepted }: { requestId: number; accepted: boolean }) => {
      const toUserId = socket.data.userId as number | undefined;
      if (!toUserId || !requestId) return;
      try {
        const [request] = await db.select().from(friendRequestsTable)
          .where(and(
            eq(friendRequestsTable.id, requestId),
            eq(friendRequestsTable.toUserId, toUserId),
            eq(friendRequestsTable.status, "pending"),
          ));
        if (!request?.fromUserId) return;
        const [fromAccount] = await db.select().from(usersTable).where(eq(usersTable.id, request.fromUserId));
        if (!fromAccount) return;
        const toUser = socket.data.username as string;
        await db.update(friendRequestsTable)
          .set({ status: accepted ? "accepted" : "rejected" })
          .where(eq(friendRequestsTable.id, requestId));
        if (accepted) {
          await db.insert(friendshipsTable).values({
            user1Id: request.fromUserId, user2Id: toUserId,
            user1: fromAccount.username, user2: toUser,
          });
          socket.emit("friendAdded", {
            userId: fromAccount.id, username: fromAccount.username, avatar: fromAccount.avatar ?? null,
          });
          const requesterSocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === fromAccount.id)?.[0];
          if (requesterSocketId) {
            io.to(requesterSocketId).emit("friendAdded", {
              userId: toUserId, username: toUser, avatar: socket.data.avatar ?? null,
            });
          }
        }
      } catch (err) { logger.error({ err }, "Error responding to friend request"); }
    });

    socket.on("sendDM", async ({ toUserId, text }: { toUserId: number; text: string }) => {
      const fromUserId = socket.data.userId as number | undefined;
      if (!fromUserId || !toUserId || typeof text !== "string" || !text.trim()) return;
      if (!checkRate(dmRateLimiter, String(fromUserId), 6, 5000)) return;
      if (typeof text !== "string" || countMessageCharacters(text) > MAX_MSG_LEN) return;
      try {
        const [friendship] = await db.select().from(friendshipsTable)
          .where(or(
            and(eq(friendshipsTable.user1Id, fromUserId), eq(friendshipsTable.user2Id, toUserId)),
            and(eq(friendshipsTable.user1Id, toUserId), eq(friendshipsTable.user2Id, fromUserId)),
          ));
        if (!friendship) return;
        const [fromAccount] = await db.select().from(usersTable).where(eq(usersTable.id, fromUserId));
        const [toAccount] = await db.select().from(usersTable).where(eq(usersTable.id, toUserId));
        if (!fromAccount || !toAccount) return;
        const [dm] = await db.insert(privateMessagesTable)
          .values({
            fromUserId, toUserId, fromUser: fromAccount.username, toUser: toAccount.username,
            text: text.trim(),
          }).returning();
        const payload = {
          id: dm.id, fromUserId, toUserId,
          fromUser: fromAccount.username, toUser: toAccount.username, text: dm.text,
          createdAt: dm.createdAt.toISOString(), readAt: null,
        };
        socket.emit("dm", payload);
        const targetSocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === toUserId)?.[0];
        if (targetSocketId) io.to(targetSocketId).emit("dm", payload);
      } catch (err) { logger.error({ err }, "Error sending DM"); }
    });

    // Clear DM conversation (delete all messages between two users)
    socket.on("clearDMConversation", async ({ withUserId }: { withUserId: number }) => {
      const meId = socket.data.userId as number | undefined;
      if (!meId || !withUserId || meId === withUserId) return;
      try {
        await db.delete(privateMessagesTable).where(
          or(
            and(eq(privateMessagesTable.fromUserId, meId), eq(privateMessagesTable.toUserId, withUserId)),
            and(eq(privateMessagesTable.fromUserId, withUserId), eq(privateMessagesTable.toUserId, meId)),
          )
        );
        socket.emit("dmConversationCleared", { withUserId });
        const otherSocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === withUserId)?.[0];
        if (otherSocketId) io.to(otherSocketId).emit("dmConversationCleared", { withUserId: meId });
      } catch (err) { logger.error({ err }, "Error clearing DM conversation"); }
    });

    // Get user profile (anyone can view)
    socket.on("getProfile", async ({ userId }: { userId: number }) => {
      try {
        const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
        if (!user) return;
        const accountCode = await ensureAccountCode(user.id);
        const friendships = await db.select().from(friendshipsTable)
          .where(or(eq(friendshipsTable.user1Id, user.id), eq(friendshipsTable.user2Id, user.id)));
        const friendIds = friendships.map(f => f.user1Id === user.id ? f.user2Id : f.user1Id)
          .filter((id): id is number => id !== null);
        const friendUsers = friendIds.length > 0
          ? await db.select({ id: usersTable.id, username: usersTable.username, avatar: usersTable.avatar })
              .from(usersTable).where(inArray(usersTable.id, friendIds))
          : [];
        socket.emit("profileData", {
          userId: user.id,
          accountCode,
          username: user.username,
          avatar: user.avatar ?? null,
          coverImage: user.coverImage ?? null,
          role: socket.data.room
            ? await getRoomRole(user.id, socket.data.room as RoomId, user.role)
            : user.role,
          createdAt: user.createdAt.toISOString(),
          friends: friendUsers.map(u => ({ userId: u.id, username: u.username, avatar: u.avatar ?? null })),
        });
      } catch (err) { logger.error({ err }, "Error getting profile"); }
    });

    // Change username (own account only)
    socket.on("changeUsername", async ({ newUsername }: { newUsername: string }) => {
      const meId = socket.data.userId as number | undefined;
      if (!meId) return;
      if (typeof newUsername !== "string") { socket.emit("settingsError", "خطأ"); return; }
      const trimmed = (newUsername ?? "").trim();
      if (!isValidAccountField(trimmed)) { socket.emit("settingsError", "خطأ"); return; }
      try {
        await db.transaction(async tx => {
          await tx.update(usersTable).set({ username: trimmed }).where(eq(usersTable.id, meId));
          await tx.update(messagesTable).set({ user: trimmed }).where(eq(messagesTable.userId, meId));
          await tx.update(friendRequestsTable).set({ fromUser: trimmed }).where(eq(friendRequestsTable.fromUserId, meId));
          await tx.update(friendRequestsTable).set({ toUser: trimmed }).where(eq(friendRequestsTable.toUserId, meId));
          await tx.update(friendshipsTable).set({ user1: trimmed }).where(eq(friendshipsTable.user1Id, meId));
          await tx.update(friendshipsTable).set({ user2: trimmed }).where(eq(friendshipsTable.user2Id, meId));
          await tx.update(promotionRequestsTable).set({ fromUser: trimmed }).where(eq(promotionRequestsTable.fromUserId, meId));
          await tx.update(promotionRequestsTable).set({ toUser: trimmed }).where(eq(promotionRequestsTable.toUserId, meId));
          await tx.update(privateMessagesTable).set({ fromUser: trimmed }).where(eq(privateMessagesTable.fromUserId, meId));
          await tx.update(privateMessagesTable).set({ toUser: trimmed }).where(eq(privateMessagesTable.toUserId, meId));
          await tx.update(roomAdminsTable).set({ username: trimmed }).where(eq(roomAdminsTable.userId, meId));
          await tx.update(bannedUsersTable).set({ username: trimmed }).where(eq(bannedUsersTable.userId, meId));
          await tx.update(bannedUsersTable).set({ bannedBy: trimmed }).where(eq(bannedUsersTable.bannedByUserId, meId));
        });
        socket.data.username = trimmed;
        for (const [onlineSocketId, online] of Object.entries(onlineUsers)) {
          if (online.userId !== meId) continue;
          online.username = trimmed;
          const connectedSocket = io.sockets.sockets.get(onlineSocketId);
          if (connectedSocket) connectedSocket.data.username = trimmed;
        }
        broadcastPresence(io);
        socket.emit("usernameChanged", { username: trimmed });
      } catch (err) { logger.error({ err }, "Error changing username"); }
    });

    // Change password (own account only)
    socket.on("changePassword", async ({ newPassword }: { newPassword: string }) => {
      const meId = socket.data.userId as number | undefined;
       if (!meId || typeof newPassword !== "string" || !isValidAccountField(newPassword)) {
         socket.emit("settingsError", "خطأ"); return;
       }
      try {
        const passwordHash = await bcrypt.hash(newPassword, 10);
        await db.update(usersTable).set({ password: passwordHash }).where(eq(usersTable.id, meId));
        socket.emit("passwordChanged");
      } catch (err) { logger.error({ err }, "Error changing password"); }
    });

    socket.on("removeFriend", async (otherUserId: number) => {
      const meId = socket.data.userId as number | undefined;
      if (!meId || !otherUserId || meId === otherUserId) return;
      try {
        await db.delete(friendshipsTable).where(or(
          and(eq(friendshipsTable.user1Id, meId), eq(friendshipsTable.user2Id, otherUserId)),
          and(eq(friendshipsTable.user1Id, otherUserId), eq(friendshipsTable.user2Id, meId)),
        ));
        socket.emit("friendRemoved", { otherUserId });
        const otherSocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === otherUserId)?.[0];
        if (otherSocketId) io.to(otherSocketId).emit("friendRemoved", { otherUserId: meId });
      } catch (err) { logger.error({ err }, "Error removing friend"); }
    });

    socket.on("sendGameRequest", (toUserId: number) => {
      const fromUserId = socket.data.userId as number | undefined;
      const fromName = socket.data.username as string | undefined;
      if (!fromUserId || !fromName || !toUserId || fromUserId === toUserId) return;
      if (socket.data.role !== "owner") return;
      if (activeGames[String(fromUserId)] || activeGames[String(toUserId)]) return;
      const targetSocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === toUserId)?.[0];
      if (targetSocketId) io.to(targetSocketId).emit("gameRequest", {
        fromUserId, from: fromName, fromAvatar: socket.data.avatar ?? null,
      });
    });

    socket.on("respondGameRequest", ({ fromUserId, accepted }: { fromUserId: number; accepted: boolean }) => {
      const meId = socket.data.userId as number | undefined;
      const meName = socket.data.username as string | undefined;
      if (!meId || !meName || !fromUserId) return;
      const requesterSocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === fromUserId)?.[0];
      if (!accepted) {
        if (requesterSocketId) io.to(requesterSocketId).emit("gameRequestRejected", { by: meName });
        return;
      }
      if (activeGames[String(meId)] || activeGames[String(fromUserId)]) {
        if (requesterSocketId) io.to(requesterSocketId).emit("gameRequestRejected", { by: meName });
        return;
      }
      const requester = getOnlineUser(fromUserId);
      if (!requester) return;
      const game: ActiveGame = {
        p1: fromUserId, p1Name: requester.username, p2: meId, p2Name: meName,
        score1: 0, score2: 0, currentTurn: fromUserId,
      };
      activeGames[String(fromUserId)] = game;
      activeGames[String(meId)] = game;
      const startPayload = {
        p1: fromUserId, p1Name: requester.username, p2: meId, p2Name: meName,
        score1: 0, score2: 0, currentTurn: fromUserId,
      };
      if (requesterSocketId) io.to(requesterSocketId).emit("gameStarted", {
        opponentUserId: meId, opponent: meName, opponentAvatar: socket.data.avatar ?? null, ...startPayload,
      });
      socket.emit("gameStarted", {
        opponentUserId: fromUserId, opponent: requester.username, opponentAvatar: requester.avatar, ...startPayload,
      });
      startTurnTimer(fromUserId);
    });

    socket.on("rollDice", () => {
      const meId = socket.data.userId as number | undefined;
      if (!meId) return;
      const game = activeGames[String(meId)];
      if (!game || game.currentTurn !== meId) return;
      const roll = Math.floor(Math.random() * 6) + 1;
      const isP1 = game.p1 === meId;
      if (isP1) game.score1 += roll; else game.score2 += roll;
      const nextTurn = isP1 ? game.p2 : game.p1;
      game.currentTurn = nextTurn;
      const winner = game.score1 >= 100 ? game.p1 : game.score2 >= 100 ? game.p2 : null;
      const winnerName = winner === game.p1 ? game.p1Name : winner === game.p2 ? game.p2Name : null;
      const p1SocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === game.p1)?.[0];
      const p2SocketId = Object.entries(onlineUsers).find(([, u]) => u.userId === game.p2)?.[0];
      const payload = {
        rollerUserId: meId, roll, score1: game.score1, score2: game.score2,
        p1: game.p1, p1Name: game.p1Name, p2: game.p2, p2Name: game.p2Name,
        nextTurn, winner, winnerName,
      };
      clearTurnTimer(meId);
      if (winner) {
        clearTurnTimer(nextTurn);
        delete activeGames[String(game.p1)]; delete activeGames[String(game.p2)];
      }
      else startTurnTimer(nextTurn);
      if (p1SocketId) io.to(p1SocketId).emit("gameTurn", payload);
      if (p2SocketId) io.to(p2SocketId).emit("gameTurn", payload);
    });

    socket.on("updateAvatar", (avatar: string | null) => {
      if (!socket.data.userId) return;
      socket.data.avatar = avatar;
      if (onlineUsers[socket.id]) onlineUsers[socket.id].avatar = avatar;
      const userId = socket.data.userId as number;
      void db.update(usersTable).set({ avatar }).where(eq(usersTable.id, userId))
        .catch(err => logger.error({ err }, "Error updating avatar"));
      broadcastPresence(io);
    });

    socket.on("updateCoverImage", async (
      coverImage: string,
      acknowledge?: (result: { ok: boolean; coverImage: string | null }) => void,
    ) => {
      const userId = socket.data.userId as number | undefined;
      if (!userId || typeof coverImage !== "string" || !/^\/objects\/uploads\/[0-9a-f-]{36}$/i.test(coverImage)) {
        acknowledge?.({ ok: false, coverImage: null });
        return;
      }

      try {
        const [updated] = await db.update(usersTable)
          .set({ coverImage })
          .where(eq(usersTable.id, userId))
          .returning({ coverImage: usersTable.coverImage });
        if (!updated) {
          acknowledge?.({ ok: false, coverImage: null });
          return;
        }

        const savedCover = updated.coverImage ?? null;
        acknowledge?.({ ok: true, coverImage: savedCover });
        io.emit("profileCoverUpdated", { userId, coverImage: savedCover });
      } catch (err) {
        logger.error({ err, userId }, "Error updating profile cover");
        acknowledge?.({ ok: false, coverImage: null });
      }
    });

    socket.on("logout", () => {
      const user = onlineUsers[socket.id];
      if (!user) return;

      if (activeGames[String(user.userId)]) endGameSilently(user.userId);
      delete onlineUsers[socket.id];

      if (user.role === "owner" && !isOwnerOnline()) {
        onOwnerLeft();
      }

      broadcastPresence(io);
    });

    socket.on("disconnect", () => {
      const user = onlineUsers[socket.id];
      if (user) {
        // End active game silently (no winner)
        if (activeGames[String(user.userId)]) endGameSilently(user.userId);

        delete onlineUsers[socket.id];

        // Check if owner just went offline
        if (user.role === "owner" && !isOwnerOnline()) {
          onOwnerLeft();
        }

        broadcastPresence(io);
      }
      logger.info({ socketId: socket.id }, "Socket disconnected");
    });
  });

  return io;
}
