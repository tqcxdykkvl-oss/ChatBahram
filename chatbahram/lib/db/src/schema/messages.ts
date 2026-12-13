import { pgTable, serial, text, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { usersTable } from "./users";

export const messagesTable = pgTable("messages", {
  id: serial("id").primaryKey(),
  user: text("user").notNull(),
  userId: integer("user_id").references(() => usersTable.id),
  text: text("text").notNull(),
  room: text("room").notNull().default("iraq-1"),
  userRole: text("user_role").notNull().default("user"),
  userAvatar: text("user_avatar"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const insertMessageSchema = createInsertSchema(messagesTable).omit({ id: true, createdAt: true });
export type InsertMessage = z.infer<typeof insertMessageSchema>;
export type Message = typeof messagesTable.$inferSelect;
