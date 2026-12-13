import { customType, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

// Image bytes live in the database so uploads survive restarts and redeploys.
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

export const uploadedFilesTable = pgTable("uploaded_files", {
  id: uuid("id").primaryKey(),
  contentType: text("content_type").notNull(),
  size: integer("size").notNull(),
  data: bytea("data").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export type UploadedFile = typeof uploadedFilesTable.$inferSelect;
