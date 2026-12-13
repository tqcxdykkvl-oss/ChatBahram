import { pgTable, serial, text, timestamp, integer } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const friendRequestsTable = pgTable("friend_requests", {
  id: serial("id").primaryKey(),
  fromUser: text("from_user").notNull(),
  fromUserId: integer("from_user_id").references(() => usersTable.id),
  toUser: text("to_user").notNull(),
  toUserId: integer("to_user_id").references(() => usersTable.id),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const friendshipsTable = pgTable("friendships", {
  id: serial("id").primaryKey(),
  user1: text("user1").notNull(),
  user1Id: integer("user1_id").references(() => usersTable.id),
  user2: text("user2").notNull(),
  user2Id: integer("user2_id").references(() => usersTable.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const promotionRequestsTable = pgTable("promotion_requests", {
  id: serial("id").primaryKey(),
  fromUser: text("from_user").notNull(),
  fromUserId: integer("from_user_id").references(() => usersTable.id),
  toUser: text("to_user").notNull(),
  toUserId: integer("to_user_id").references(() => usersTable.id),
  room: text("room").notNull().default("iraq-1"),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const roomAdminsTable = pgTable("room_admins", {
  id: serial("id").primaryKey(),
  room: text("room").notNull(),
  username: text("username").notNull(),
  userId: integer("user_id").references(() => usersTable.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type FriendRequest = typeof friendRequestsTable.$inferSelect;
export type Friendship = typeof friendshipsTable.$inferSelect;
export type PromotionRequest = typeof promotionRequestsTable.$inferSelect;
export type RoomAdmin = typeof roomAdminsTable.$inferSelect;
