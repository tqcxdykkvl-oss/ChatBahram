import { sql, eq } from "drizzle-orm";
import { appMigrationsTable, db } from "@workspace/db";

const MIGRATION_KEY = "account-identities-v1";

export async function applyAccountIdentityBackfill(): Promise<void> {
  await db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(783421906);`);
    const [applied] = await tx.select({ key: appMigrationsTable.key })
      .from(appMigrationsTable)
      .where(eq(appMigrationsTable.key, MIGRATION_KEY));
    if (applied) return;

    // Before duplicate names are enabled, each legacy username maps to one account.
    // Keep these text snapshots intact while attaching their stable account IDs.
    await tx.execute(sql`
      UPDATE users
      SET role = 'owner'
      WHERE id = (SELECT MIN(id) FROM users WHERE username = 'بهرم')
    `);
    await tx.execute(sql`
      UPDATE messages m SET user_id = u.id
      FROM users u WHERE m.user_id IS NULL AND m.user = u.username
    `);
    await tx.execute(sql`
      UPDATE friend_requests r SET from_user_id = u.id
      FROM users u WHERE r.from_user_id IS NULL AND r.from_user = u.username
    `);
    await tx.execute(sql`
      UPDATE friend_requests r SET to_user_id = u.id
      FROM users u WHERE r.to_user_id IS NULL AND r.to_user = u.username
    `);
    await tx.execute(sql`
      UPDATE friendships f SET user1_id = u.id
      FROM users u WHERE f.user1_id IS NULL AND f.user1 = u.username
    `);
    await tx.execute(sql`
      UPDATE friendships f SET user2_id = u.id
      FROM users u WHERE f.user2_id IS NULL AND f.user2 = u.username
    `);
    await tx.execute(sql`
      UPDATE promotion_requests r SET from_user_id = u.id
      FROM users u WHERE r.from_user_id IS NULL AND r.from_user = u.username
    `);
    await tx.execute(sql`
      UPDATE promotion_requests r SET to_user_id = u.id
      FROM users u WHERE r.to_user_id IS NULL AND r.to_user = u.username
    `);
    await tx.execute(sql`
      UPDATE private_messages m SET from_user_id = u.id
      FROM users u WHERE m.from_user_id IS NULL AND m.from_user = u.username
    `);
    await tx.execute(sql`
      UPDATE private_messages m SET to_user_id = u.id
      FROM users u WHERE m.to_user_id IS NULL AND m.to_user = u.username
    `);
    await tx.execute(sql`
      UPDATE room_admins a SET user_id = u.id
      FROM users u WHERE a.user_id IS NULL AND a.username = u.username
    `);
    await tx.execute(sql`
      UPDATE banned_users b SET user_id = u.id
      FROM users u WHERE b.user_id IS NULL AND b.username = u.username
    `);
    await tx.execute(sql`
      UPDATE banned_users b SET banned_by_user_id = u.id
      FROM users u WHERE b.banned_by_user_id IS NULL AND b.banned_by = u.username
    `);
    await tx.insert(appMigrationsTable).values({ key: MIGRATION_KEY }).onConflictDoNothing();
  });
}
