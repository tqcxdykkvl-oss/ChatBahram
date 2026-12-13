import { pgTable, serial, text, timestamp, integer } from "drizzle-orm/pg-core";
import { usersTable } from "./users";

export const privateMessagesTable = pgTable("private_messages", {
  id: serial("id").primaryKey(),
  fromUser: text("from_user").notNull(),
  fromUserId: integer("from_user_id").references(() => usersTable.id),
  toUser: text("to_user").notNull(),
  toUserId: integer("to_user_id").references(() => usersTable.id),
  text: text("text").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  readAt: timestamp("read_at"),
});

export type PrivateMessage = typeof privateMessagesTable.$inferSelect;
