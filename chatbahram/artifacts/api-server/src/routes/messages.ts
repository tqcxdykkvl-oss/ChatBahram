import { Router, type IRouter } from "express";
import { db, messagesTable } from "@workspace/db";

const router: IRouter = Router();

router.get("/messages", async (_req, res) => {
  const messages = await db.select().from(messagesTable).orderBy(messagesTable.createdAt);
  res.json(messages.map((m) => ({
    id: m.id,
    user: m.user,
    text: m.text,
    createdAt: m.createdAt.toISOString(),
  })));
});

export default router;
