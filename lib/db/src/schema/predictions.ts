import {
  pgTable,
  serial,
  text,
  integer,
  boolean,
  timestamp,
  bigint,
} from "drizzle-orm/pg-core";

export const predictionsTable = pgTable("predictions", {
  id: serial("id").primaryKey(),
  telegramUserId: bigint("telegram_user_id", { mode: "number" }).notNull(),
  telegramUsername: text("telegram_username"),
  period: text("period"),
  pred1Color: text("pred1_color").notNull(),
  pred1Number: integer("pred1_number").notNull(),
  pred2Color: text("pred2_color").notNull(),
  pred2Number: integer("pred2_number").notNull(),
  pred3Color: text("pred3_color").notNull(),
  pred3Number: integer("pred3_number").notNull(),
  actualNumber: integer("actual_number"),
  actualColor: text("actual_color"),
  actualSize: text("actual_size"),
  wonLevel1: boolean("won_level1"),
  wonLevel2: boolean("won_level2"),
  wonLevel3: boolean("won_level3"),
  anyWon: boolean("any_won"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const wingoResultsCache = pgTable("wingo_results_cache", {
  id: serial("id").primaryKey(),
  period: text("period").notNull().unique(),
  number: integer("number").notNull(),
  color: text("color").notNull(),
  size: text("size").notNull(),
  fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
});

export type Prediction = typeof predictionsTable.$inferSelect;
export type InsertPrediction = typeof predictionsTable.$inferInsert;
export type WingoResult = typeof wingoResultsCache.$inferSelect;
export type InsertWingoResult = typeof wingoResultsCache.$inferInsert;
