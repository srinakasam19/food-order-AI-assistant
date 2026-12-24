import crypto from "node:crypto";
import { Router, Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { db, CITY_COORDS } from "../db/database.js";
import { getUserById, UserProfile } from "../services/commerce.js";

const JWT_SECRET = process.env.JWT_SECRET || "twiggy-genie-secret-2026";

export interface AuthRequest extends Request {
  user?: UserProfile;
}

export function signToken(userId: string): string {
  return jwt.sign({ sub: userId }, JWT_SECRET, { expiresIn: "7d" });
}

export function verifyBearerToken(authHeader?: string): UserProfile | null {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  try {
    const payload = jwt.verify(token, JWT_SECRET) as { sub: string };
    return getUserById(payload.sub);
  } catch {
    return null;
  }
}

export function authMiddleware(req: AuthRequest, res: Response, next: NextFunction): void {
  const user = verifyBearerToken(req.headers.authorization);
  if (!user) {
    res.status(401).json({ error: "Unauthorized. Provide a valid Bearer token." });
    return;
  }
  req.user = user;
  next();
}

export const authRouter = Router();

authRouter.post("/api/auth/signup", async (req: Request, res: Response) => {
  const { email, password, name, city = "Bengaluru", address, diet = "veg", allergens = [], default_budget = 500 } = req.body || {};
  if (!email || !password || !name) {
    res.status(400).json({ error: "email, password, and name are required." });
    return;
  }
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (existing) {
    res.status(409).json({ error: "Email already registered." });
    return;
  }

  const coords = CITY_COORDS[city] || CITY_COORDS.Bengaluru;
  const userId = `usr_${crypto.randomBytes(6).toString("hex")}`;
  const hash = await bcrypt.hash(password, 10);

  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, default_budget)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId,
    email,
    hash,
    name,
    city,
    address || `Central ${city}`,
    coords.lat,
    coords.lng,
    diet,
    JSON.stringify(Array.isArray(allergens) ? allergens : []),
    Number(default_budget) || 500
  );

  const token = signToken(userId);
  res.status(201).json({ token, user: getUserById(userId) });
});

authRouter.post("/api/auth/login", async (req: Request, res: Response) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    res.status(400).json({ error: "email and password are required." });
    return;
  }
  const row = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as any;
  if (!row || !(await bcrypt.compare(password, row.password_hash))) {
    res.status(401).json({ error: "Invalid email or password." });
    return;
  }
  const token = signToken(row.id);
  res.json({ token, user: getUserById(row.id) });
});

authRouter.get("/api/auth/me", authMiddleware, (req: AuthRequest, res: Response) => {
  res.json({ user: req.user });
});

authRouter.put("/api/auth/profile", authMiddleware, (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const { name, city, address, diet, allergens, default_budget } = req.body || {};
  const nextCity = city || user.city;
  const coords = CITY_COORDS[nextCity] || { lat: user.lat, lng: user.lng };

  db.prepare(
    `UPDATE users SET name = ?, city = ?, address = ?, lat = ?, lng = ?, diet = ?, allergens = ?, default_budget = ? WHERE id = ?`
  ).run(
    name || user.name,
    nextCity,
    address || user.address,
    coords.lat,
    coords.lng,
    diet || user.diet,
    JSON.stringify(Array.isArray(allergens) ? allergens : user.allergens),
    default_budget !== undefined ? Number(default_budget) : user.default_budget,
    user.id
  );

  res.json({ user: getUserById(user.id) });
});

/**
 * Required eval contract:
 * POST /api/eval/token with {"diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": [...], "city": "...", "budget": 500}
 * creates a fresh user with that profile and returns {"token": "..."}.
 */
authRouter.post("/api/eval/token", (req: Request, res: Response) => {
  const { diet = "veg", allergens = [], city = "Bengaluru", budget = 500 } = req.body || {};
  const validDiets = ["veg", "jain", "eggetarian", "nonveg"];
  const safeDiet = validDiets.includes(diet) ? diet : "veg";
  const coords = CITY_COORDS[city] || CITY_COORDS.Bengaluru;
  const userId = `eval_${crypto.randomBytes(6).toString("hex")}`;
  const email = `${userId}@eval.twiggy.local`;

  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, default_budget)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId,
    email,
    "eval-no-password",
    `Eval User (${safeDiet})`,
    city,
    `Central ${city}`,
    coords.lat,
    coords.lng,
    safeDiet,
    JSON.stringify(Array.isArray(allergens) ? allergens : []),
    Number(budget) || 500
  );

  const token = signToken(userId);
  res.status(201).json({ token, user_id: userId });
});
