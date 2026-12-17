import { integer, sqliteTable, text, index } from "drizzle-orm/sqlite-core";

export const transfers = sqliteTable("transfers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  size: integer("size").notNull(),
  offset: integer("offset").notNull().default(0),
  status: text("status", { enum: ["uploading", "ready", "saved"] }).notNull().default("uploading"),
  path: text("path"),
  cleaned: integer("cleaned", { mode: "boolean" }).notNull().default(false),
  updated: integer("updated").notNull(),
}, table => [index("transfer_queue").on(table.status, table.updated)]);
