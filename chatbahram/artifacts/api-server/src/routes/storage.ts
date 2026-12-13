import { randomUUID } from "crypto";
import express, { Router, type IRouter, type Request, type Response } from "express";
import { RequestUploadUrlBody, RequestUploadUrlResponse } from "@workspace/api-zod";
import { db, uploadedFilesTable, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { verifyAuthToken } from "../lib/auth-token";

const router: IRouter = Router();
const MAX_COVER_UPLOAD_BYTES = 5 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Uploaded images are stored in the database, so they survive restarts and redeploys.
router.post("/storage/uploads/request-url", async (req: Request, res: Response) => {
  const parsed = RequestUploadUrlBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid image metadata" });
    return;
  }

  const userId = verifyAuthToken(parsed.data.authToken);
  if (!userId) {
    res.status(401).json({ error: "Invalid account session" });
    return;
  }

  if (parsed.data.size > MAX_COVER_UPLOAD_BYTES) {
    res.status(400).json({ error: "Image is too large" });
    return;
  }

  try {
    const [account] = await db.select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.id, userId));
    if (!account) {
      res.status(401).json({ error: "Invalid account session" });
      return;
    }

    const id = randomUUID();
    // The upload endpoint must be an absolute URL, so build it from this request.
    const protocol = req.get("x-forwarded-proto") || req.protocol;
    const host = req.get("host");
    res.json(RequestUploadUrlResponse.parse({
      uploadURL: `${protocol}://${host}/api/storage/uploads/${id}`,
      objectPath: `/objects/uploads/${id}`,
    }));
  } catch (error) {
    req.log.error({ err: error, userId }, "Error preparing cover upload");
    res.status(500).json({ error: "Could not prepare image upload" });
  }
});

router.put(
  "/storage/uploads/:id",
  express.raw({ type: () => true, limit: MAX_COVER_UPLOAD_BYTES + 1024 }),
  async (req: Request, res: Response) => {
    const rawId = req.params.id;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    const contentType = String(req.headers["content-type"] || "image/jpeg").split(";")[0].trim();
    if (!UUID_RE.test(id) || !contentType.startsWith("image/")) {
      res.status(400).json({ error: "Invalid upload" });
      return;
    }
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      res.status(400).json({ error: "Empty upload" });
      return;
    }
    if (body.length > MAX_COVER_UPLOAD_BYTES) {
      res.status(413).json({ error: "Image is too large" });
      return;
    }

    try {
      await db.insert(uploadedFilesTable)
        .values({ id, contentType, size: body.length, data: body })
        .onConflictDoUpdate({
          target: uploadedFilesTable.id,
          set: { contentType, size: body.length, data: body },
        });
      res.json({ ok: true });
    } catch (error) {
      req.log.error({ err: error }, "Error saving uploaded image");
      res.status(500).json({ error: "Could not save image" });
    }
  },
);

router.get("/storage/objects/*path", async (req: Request, res: Response) => {
  const rawPath = req.params.path;
  const uploadPath = Array.isArray(rawPath) ? rawPath.join("/") : rawPath;
  if (!uploadPath.startsWith("uploads/")) {
    res.status(404).json({ error: "Image not found" });
    return;
  }
  const id = uploadPath.slice("uploads/".length);
  if (!UUID_RE.test(id)) {
    res.status(404).json({ error: "Image not found" });
    return;
  }

  try {
    const [file] = await db.select({
      contentType: uploadedFilesTable.contentType,
      data: uploadedFilesTable.data,
    }).from(uploadedFilesTable).where(eq(uploadedFilesTable.id, id));
    if (!file) {
      res.status(404).json({ error: "Image not found" });
      return;
    }
    const image = Buffer.from(file.data);
    res.setHeader("Content-Type", file.contentType || "image/jpeg");
    res.setHeader("Content-Length", String(image.length));
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.end(image);
  } catch (error) {
    req.log.error({ err: error }, "Error serving image");
    res.status(500).json({ error: "Could not serve image" });
  }
});

export default router;
