import { sqliteTable, text } from "drizzle-orm/sqlite-core";
export const cache = sqliteTable("cache", { key: text("key").primaryKey(), value: text("value").notNull() });
export const feedback = sqliteTable("feedback", { id: text("id").primaryKey(), conversationId: text("conversation_id").notNull(), text: text("text").notNull(), rating: text("rating").notNull(), created: text("created").notNull(), reviewer: text("reviewer").notNull() });
export const sessions = sqliteTable("sessions", { tokenHash: text("token_hash").primaryKey(), username: text("username").notNull(), expires: text("expires").notNull(), credentialVersion: text("credential_version").notNull() });
export const loginAttempts = sqliteTable("login_attempts", { key: text("key").primaryKey(), value: text("value").notNull() });

export const proposals = sqliteTable("proposals", { id: text("id").primaryKey(), value: text("value").notNull(), revision: text("revision").notNull() });
export const socialPosts = sqliteTable("social_posts", { id: text("id").primaryKey(), value: text("value").notNull(), revision: text("revision").notNull(), state: text("state").notNull() });
export const socialMedia = sqliteTable("social_media", { id: text("id").primaryKey(), value: text("value").notNull() });
export const marketingRecords = sqliteTable('marketing_records', {id:text('id').primaryKey(),kind:text('kind').notNull(),value:text('value').notNull(),revision:text('revision').notNull()});
export const marketingEvents = sqliteTable('marketing_events', {id:text('id').primaryKey(),campaign:text('campaign').notNull(),kind:text('kind').notNull(),created:text('created').notNull(),value:text('value').notNull()});
