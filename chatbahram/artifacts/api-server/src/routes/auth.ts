import { Router, type IRouter } from "express";
import bcrypt from "bcrypt";
import { db, usersTable, bannedUsersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { createAuthToken, verifyAuthToken } from "../lib/auth-token";
import { createUserWithAccountCode, ensureAccountCode } from "../lib/account-code";

const router: IRouter = Router();

const ACCOUNT_FIELD_MAX = 20;
const ACCOUNT_SPECIAL_CHARACTERS = new Set(["ـ", "-", "†", "؟"]);
const ARABIC_SCRIPT_CHARACTER = /\p{Script=Arabic}/u;
const LETTER_CHARACTER = /\p{L}/u;

function isValidAccountField(value: string): boolean {
  let count = 0;
  for (const character of value) {
    if (character === " ") continue;
    const isLatinLetter = /^[A-Za-z]$/.test(character);
    const isArabicLetter = ARABIC_SCRIPT_CHARACTER.test(character) && LETTER_CHARACTER.test(character);
    const isNumber = /^[0-9\u0660-\u0669]$/.test(character);
    if (!isLatinLetter && !isArabicLetter && !isNumber && !ACCOUNT_SPECIAL_CHARACTERS.has(character)) return false;
    if (++count > ACCOUNT_FIELD_MAX) return false;
  }
  return count > 0;
}

router.post("/auth/register", async (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string };
  if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
    res.json({ ok: false }); return;
  }

  const trimmed = username.trim();
  if (!isValidAccountField(trimmed)) { res.json({ ok: false, reason: "invalid_username" }); return; }
  if (!isValidAccountField(password)) { res.json({ ok: false, reason: "invalid_password" }); return; }
  try {
    const hash = await bcrypt.hash(password, 10);
    const newUser = await createUserWithAccountCode({ username: trimmed, password: hash });
    res.json({
      ok: true, userId: newUser.id, username: newUser.username, role: newUser.role,
      avatar: newUser.avatar ?? null, authToken: createAuthToken(newUser.id),
    });
  } catch {
    res.json({ ok: false });
  }
});

router.post("/auth/login", async (req, res) => {
  const { username, password } = req.body as { username?: string; password?: string };
  if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
    res.json({ ok: false, reason: !username ? "invalid_username" : "invalid_password" }); return;
  }

  const trimmed = username.trim();
  if (!isValidAccountField(trimmed)) { res.json({ ok: false, reason: "invalid_username" }); return; }
  if (!isValidAccountField(password)) { res.json({ ok: false, reason: "invalid_password" }); return; }

  try {
    const namedUsers = await db.select().from(usersTable).where(eq(usersTable.username, trimmed));
    if (namedUsers.length === 0) { res.json({ ok: false, reason: "invalid_username" }); return; }
    let user: typeof namedUsers[number] | undefined;
    for (const candidate of namedUsers) {
      if (await bcrypt.compare(password, candidate.password)) { user = candidate; break; }
    }
    if (!user) { res.json({ ok: false, reason: "invalid_password" }); return; }

    const [ban] = await db.select().from(bannedUsersTable).where(eq(bannedUsersTable.userId, user.id));
    if (ban) { res.json({ ok: false, banned: true }); return; }

    await ensureAccountCode(user.id);
    res.json({
      ok: true, userId: user.id, username: user.username, role: user.role,
      avatar: user.avatar ?? null, authToken: createAuthToken(user.id),
    });
  } catch (err) {
    req.log.error({ err }, "Login error");
    res.json({ ok: false });
  }
});

router.patch("/auth/profile", async (req, res) => {
  const { userId, avatar, authToken } = req.body as { userId?: number; avatar?: string; authToken?: string };
  if (!Number.isSafeInteger(userId) || !userId || verifyAuthToken(authToken ?? "") !== userId) {
    res.json({ ok: false }); return;
  }

  try {
    const [updated] = await db.update(usersTable)
      .set({ avatar: avatar ?? null })
      .where(eq(usersTable.id, userId))
      .returning();
    if (!updated) { res.json({ ok: false }); return; }
    res.json({
      ok: true, userId: updated.id, username: updated.username, role: updated.role,
      avatar: updated.avatar ?? null,
    });
  } catch (err) {
    req.log.error({ err }, "Profile update error");
    res.json({ ok: false });
  }
});

export default router;
