import { pgTable, serial, text, timestamp, integer, uniqueIndex } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const bannedUsersTable = pgTable("banned_users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull(),
  userId: integer("user_id").references(() => usersTable.id),
  bannedBy: text("banned_by").notNull(),
  bannedByUserId: integer("banned_by_user_id").references(() => usersTable.id),
  avatar: text("avatar"),
  bannedAt: timestamp("banned_at").defaultNow().notNull(),
}, table => [uniqueIndex("banned_users_user_id_unique").on(table.userId)]);

export type BannedUser = typeof bannedUsersTable.$inferSelect;
