import { pgTable, varchar, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Verified PSTU students.
 *
 * PRIVACY CONTRACT: the raw roll number is NEVER persisted. We store only a
 * salted SHA-256 digest, enough to prove eligibility and de-duplicate logins.
 * No chat message, no alias and no room is ever written to disk.
 */
export const verifiedStudents = pgTable("verified_students", {
  rollHash: varchar("roll_hash", { length: 64 }).primaryKey(),
  faculty: varchar("faculty", { length: 2 }).notNull(),
  session: varchar("session", { length: 2 }).notNull(),
  programme: varchar("programme", { length: 8 }),
  firstSeen: timestamp("first_seen", { withTimezone: true }).defaultNow().notNull(),
  lastSeen: timestamp("last_seen", { withTimezone: true }).defaultNow().notNull(),
});

/** Abuse reports. Reporter + reported are hash references, never identities. */
export const reports = pgTable("reports", {
  id: varchar("id", { length: 40 }).primaryKey(),
  reporterHash: varchar("reporter_hash", { length: 64 }).notNull(),
  reportedHash: varchar("reported_hash", { length: 64 }),
  room: varchar("room", { length: 32 }),
  reason: text("reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
