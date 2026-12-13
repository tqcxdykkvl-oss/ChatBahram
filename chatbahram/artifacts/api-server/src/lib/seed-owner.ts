import bcrypt from "bcrypt";
import { sql } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { createUserWithAccountCode } from "./account-code";

// On a brand new database, make the developer account so the owner can sign in at once.
export async function seedOwnerAccount(): Promise<void> {
  const username = (process.env.OWNER_USERNAME || "عليــش").trim();
  const password = process.env.OWNER_PASSWORD || "886";
  if (!username || !password) return;

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(usersTable);
  if (count > 0) return;

  const hash = await bcrypt.hash(password, 10);
  const user = await createUserWithAccountCode({ username, password: hash });
  await db.update(usersTable).set({ role: "owner" }).where(sql`${usersTable.id} = ${user.id}`);
}
