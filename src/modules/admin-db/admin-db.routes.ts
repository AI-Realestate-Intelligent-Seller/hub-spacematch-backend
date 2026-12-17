// /api/v1/admin-db (admins only): Kohda's database tool (admin-db.service.ts). Off (503) without ADMIN_DB_URL.
//   GET  /admin-db/tables                      → { tables: [{ name, columns: [{ name, type, nullable }] }] }
//   POST /admin-db/query   { sql }             → { rows, truncated }   one read, up to 200 rows
//   POST /admin-db/preview { sql }             → { rows, sample }      one INSERT/UPDATE/DELETE, then undone
//   POST /admin-db/execute { sql, expectedRows } → { rows }            committed only with that row count
import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole } from "../../middlewares/auth.js";
import * as service from "./admin-db.service.js";

const sqlBody = z.object({ sql: z.string().trim().min(1, "The SQL is empty.").max(20_000) });
const executeBody = sqlBody.extend({ expectedRows: z.number().int().min(0) });

export const adminDbRoutes = Router();
adminDbRoutes.use(requireAuth, requireRole("admin"));
adminDbRoutes.get("/tables", async (_req, res) => void res.json(await service.tables()));
adminDbRoutes.post("/query", async (req, res) => void res.json(await service.query(sqlBody.parse(req.body).sql)));
adminDbRoutes.post("/preview", async (req, res) => void res.json(await service.preview(sqlBody.parse(req.body).sql)));
adminDbRoutes.post("/execute", async (req, res) => {
  const body = executeBody.parse(req.body);
  res.json(await service.execute(body.sql, body.expectedRows, req.user!));
});
