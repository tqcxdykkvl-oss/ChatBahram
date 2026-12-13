import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const appMigrationsTable = pgTable("app_migrations", {
  key: text("key").primaryKey(),
  appliedAt: timestamp("applied_at").defaultNow().notNull(),
});
