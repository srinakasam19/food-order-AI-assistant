import crypto from "node:crypto";
import { Router, Response } from "express";
import { authMiddleware, AuthRequest } from "./auth.js";
import {
  addToCart,
  cancelOrder,
  clearCart,
  getMenu,
  getOrderHistory,
  orderEvents,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from "../services/commerce.js";
import { db } from "../db/database.js";

export const commerceRouter = Router();

commerceRouter.get("/api/restaurants", authMiddleware, (req: AuthRequest, res: Response) => {
  const q = req.query;
  const results = searchRestaurants(req.user!, {
    query: q.query as string,
    city: q.city as string,
    cuisine: q.cuisine as string,
    veg_only: q.veg_only === "true",
    max_price: q.max_price ? Number(q.max_price) : undefined,
    min_rating: q.min_rating ? Number(q.min_rating) : undefined,
    max_eta_minutes: q.max_eta_minutes ? Number(q.max_eta_minutes) : undefined,
    open_only: q.open_only === "true",
    limit: q.limit ? Number(q.limit) : 20,
  });
  res.json({ restaurants: results });
});

commerceRouter.get("/api/restaurants/:id/menu", authMiddleware, (req: AuthRequest, res: Response) => {
  const q = req.query;
  const result = getMenu(req.user!, String(req.params.id), {
    query: q.query as string,
    max_price: q.max_price ? Number(q.max_price) : undefined,
    max_spice_level: q.max_spice_level ? Number(q.max_spice_level) : undefined,
    safe_only: q.safe_only === "true",
  });
  if ("error" in result) {
    res.status(404).json(result);
    return;
  }
  res.json(result);
});

commerceRouter.get("/api/cart", authMiddleware, (req: AuthRequest, res: Response) => {
  res.json(viewCart(req.user!));
});

commerceRouter.post("/api/cart/items", authMiddleware, (req: AuthRequest, res: Response) => {
  const { dish_id, quantity = 1 } = req.body || {};
  if (!dish_id) {
    res.status(400).json({ ok: false, error: "dish_id is required." });
    return;
  }
  const result = addToCart(req.user!, dish_id, Number(quantity));
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

commerceRouter.delete("/api/cart", authMiddleware, (req: AuthRequest, res: Response) => {
  res.json(clearCart(req.user!));
});

commerceRouter.post("/api/orders/preview", authMiddleware, (req: AuthRequest, res: Response) => {
  const result = previewOrder(req.user!);
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

commerceRouter.post("/api/orders/place", authMiddleware, (req: AuthRequest, res: Response) => {
  const { confirmation_id, high_value_confirmed = false } = req.body || {};
  const result = placeOrder(req.user!, confirmation_id, Boolean(high_value_confirmed));
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.status(201).json(result);
});

commerceRouter.get("/api/orders", authMiddleware, (req: AuthRequest, res: Response) => {
  res.json({ orders: getOrderHistory(req.user!) });
});

// G3: Live order tracking SSE
commerceRouter.get("/api/orders/stream", authMiddleware, (req: AuthRequest, res: Response) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  const userId = req.user!.id;
  const listener = (payload: { userId: string; order: any }) => {
    if (payload.userId === userId) {
      res.write(`data: ${JSON.stringify(payload.order)}\n\n`);
    }
  };
  orderEvents.on("order_update", listener);

  req.on("close", () => {
    orderEvents.off("order_update", listener);
  });
});

commerceRouter.get("/api/orders/:id", authMiddleware, (req: AuthRequest, res: Response) => {
  const result = trackOrder(req.user!, String(req.params.id));
  if (!result.ok) {
    res.status(404).json(result);
    return;
  }
  res.json(result);
});

commerceRouter.post("/api/orders/:id/cancel", authMiddleware, (req: AuthRequest, res: Response) => {
  const result = cancelOrder(req.user!, String(req.params.id));
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

// Bonus: Group orders
commerceRouter.post("/api/group-orders", authMiddleware, (req: AuthRequest, res: Response) => {
  const id = `GRP-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const { restaurant_id = null } = req.body || {};
  db.prepare("INSERT INTO group_orders (id, host_user_id, restaurant_id, items_json) VALUES (?, ?, ?, '[]')").run(
    id,
    req.user!.id,
    restaurant_id
  );
  res.status(201).json({ group_id: id, share_url: `/?group=${id}` });
});

commerceRouter.get("/api/group-orders/:id", (req, res: Response) => {
  const row = db.prepare("SELECT * FROM group_orders WHERE id = ?").get(String(req.params.id)) as any;
  if (!row) {
    res.status(404).json({ error: "Group order not found." });
    return;
  }
  res.json({
    group_id: row.id,
    restaurant_id: row.restaurant_id,
    items: JSON.parse(row.items_json || "[]"),
  });
});

commerceRouter.post("/api/group-orders/:id/items", (req, res: Response) => {
  const row = db.prepare("SELECT * FROM group_orders WHERE id = ?").get(String(req.params.id)) as any;
  if (!row) {
    res.status(404).json({ error: "Group order not found." });
    return;
  }
  const { added_by = "Friend", dish_id, quantity = 1 } = req.body || {};
  const dish = db.prepare("SELECT * FROM dishes WHERE id = ?").get(dish_id) as any;
  if (!dish) {
    res.status(404).json({ error: "Dish not found." });
    return;
  }
  const items = JSON.parse(row.items_json || "[]");
  items.push({ added_by, dish_id: dish.id, dish_name: dish.name, price: dish.price, quantity });
  db.prepare("UPDATE group_orders SET items_json = ?, restaurant_id = COALESCE(restaurant_id, ?) WHERE id = ?").run(
    JSON.stringify(items),
    dish.restaurant_id,
    row.id
  );
  res.json({ group_id: row.id, items });
});
