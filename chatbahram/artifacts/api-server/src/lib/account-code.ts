import { randomInt } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";

const ACCOUNT_CODE_ATTEMPTS = 25;

export function generateAccountCode(): string {
  return String(randomInt(100_000, 1_000_000));
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && (error as { code?: unknown }).code === "23505";
}

export async function createUserWithAccountCode(input: {
  username: string;
  password: string;
}) {
  for (let attempt = 0; attempt < ACCOUNT_CODE_ATTEMPTS; attempt++) {
    try {
      const [user] = await db.insert(usersTable).values({
        ...input,
        accountCode: generateAccountCode(),
      }).returning();
      if (user) return user;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }

  throw new Error("Could not allocate a unique six-digit account code");
}

export async function ensureAccountCode(userId: number): Promise<string> {
  for (let attempt = 0; attempt < ACCOUNT_CODE_ATTEMPTS; attempt++) {
    const [user] = await db.select({ accountCode: usersTable.accountCode })
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);

    if (!user) throw new Error("Account not found while assigning its account code");
    if (user.accountCode && /^\d{6}$/.test(user.accountCode)) return user.accountCode;

    try {
      const [updated] = await db.update(usersTable)
        .set({ accountCode: generateAccountCode() })
        .where(and(eq(usersTable.id, userId), isNull(usersTable.accountCode)))
        .returning({ accountCode: usersTable.accountCode });

      if (updated?.accountCode) return updated.accountCode;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }

  throw new Error("Could not allocate a unique six-digit account code");
}
