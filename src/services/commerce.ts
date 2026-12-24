import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { db } from "../db/database.js";
import {
  DietType,
  HIGH_VALUE_THRESHOLD,
  calculateEtaMinutes,
  findMatchingAllergens,
  isDietCompatible,
  sanitizeRestaurantText,
} from "../utils/guardrails.js";

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  default_budget: number;
}

export const orderEvents = new EventEmitter();

export function getUserById(userId: string): UserProfile | null {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as any;
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet as DietType,
    allergens: JSON.parse(row.allergens || "[]"),
    default_budget: row.default_budget,
  };
}

export interface SearchFilters {
  query?: string;
  city?: string;
  cuisine?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  open_only?: boolean;
  limit?: number;
}

export function searchRestaurants(user: UserProfile, filters: SearchFilters = {}) {
  const city = filters.city || user.city;
  let sql = "SELECT * FROM restaurants WHERE 1=1";
  const params: any[] = [];

  if (city && city.toLowerCase() !== "all") {
    sql += " AND LOWER(city) = LOWER(?)";
    params.push(city);
  }
  if (filters.cuisine) {
    sql += " AND LOWER(cuisine) LIKE LOWER(?)";
    params.push(`%${filters.cuisine}%`);
  }
  if (filters.query) {
    sql += " AND (LOWER(name) LIKE LOWER(?) OR LOWER(cuisine) LIKE LOWER(?) OR LOWER(description) LIKE LOWER(?))";
    params.push(`%${filters.query}%`, `%${filters.query}%`, `%${filters.query}%`);
  }
  if (filters.min_rating !== undefined) {
    sql += " AND rating >= ?";
    params.push(filters.min_rating);
  }
  if (filters.open_only) {
    sql += " AND is_open = 1";
  }

  sql += " ORDER BY rating DESC";
  const rows = db.prepare(sql).all(...params) as any[];

  const results = [];
  for (const r of rows) {
    // Average prep time for restaurant
    const prepRow = db
      .prepare("SELECT AVG(prep_minutes) as avg_prep, MIN(price) as min_price FROM dishes WHERE restaurant_id = ?")
      .get(r.id) as { avg_prep: number; min_price: number };
    const avgPrep = prepRow?.avg_prep || 18;
    const eta = calculateEtaMinutes(avgPrep, user.lat, user.lng, r.lat, r.lng);

    if (filters.max_eta_minutes !== undefined && eta > filters.max_eta_minutes) {
      continue;
    }
    if (filters.max_price !== undefined && (prepRow?.min_price ?? 9999) > filters.max_price) {
      continue;
    }

    if (filters.veg_only) {
      const vegCount = db
        .prepare("SELECT COUNT(*) as cnt FROM dishes WHERE restaurant_id = ? AND veg_type = 'veg'")
        .get(r.id) as { cnt: number };
      if (vegCount.cnt === 0) continue;
    }

    results.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: sanitizeRestaurantText(r.description),
      rating: r.rating,
      open_hours: r.open_hours,
      is_open: Boolean(r.is_open),
      price_band: r.price_band,
      estimated_eta_minutes: eta,
    });
  }

  const limit = filters.limit ?? 15;
  return results.slice(0, limit);
}

export interface MenuFilters {
  query?: string;
  max_price?: number;
  max_spice_level?: number;
  min_spice_level?: number;
  safe_only?: boolean;
}

export function getMenu(user: UserProfile, restaurantId: string, filters: MenuFilters = {}) {
  const rest = db.prepare("SELECT * FROM restaurants WHERE id = ?").get(restaurantId) as any;
  if (!rest) {
    return { error: `Restaurant ${restaurantId} not found.` };
  }

  let sql = "SELECT * FROM dishes WHERE restaurant_id = ?";
  const params: any[] = [restaurantId];

  if (filters.query) {
    sql += " AND LOWER(name) LIKE LOWER(?)";
    params.push(`%${filters.query}%`);
  }
  if (filters.max_price !== undefined) {
    sql += " AND price <= ?";
    params.push(filters.max_price);
  }
  if (filters.max_spice_level !== undefined) {
    sql += " AND spice_level <= ?";
    params.push(filters.max_spice_level);
  }
  if (filters.min_spice_level !== undefined) {
    sql += " AND spice_level >= ?";
    params.push(filters.min_spice_level);
  }

  sql += " ORDER BY rating DESC, price ASC";
  const dishes = db.prepare(sql).all(...params) as any[];

  const mapped = [];
  for (const d of dishes) {
    const dishAllergens: string[] = JSON.parse(d.allergens || "[]");
    const dietOk = isDietCompatible(user.diet, d.veg_type, d.jain_friendly);
    const matchedAllergens = findMatchingAllergens(user.allergens, dishAllergens);
    const safeForUser = dietOk && matchedAllergens.length === 0;

    if (filters.safe_only && !safeForUser) continue;

    mapped.push({
      id: d.id,
      restaurant_id: d.restaurant_id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: Boolean(d.jain_friendly),
      spice_level: d.spice_level,
      allergens: dishAllergens,
      price: d.price,
      prep_minutes: d.prep_minutes,
      rating: d.rating,
      safe_for_user: safeForUser,
      blocked_reason: !dietOk
        ? `Incompatible with ${user.diet} diet`
        : matchedAllergens.length > 0
        ? `Contains allergen(s): ${matchedAllergens.join(", ")}`
        : null,
    });
  }

  return {
    restaurant: {
      id: rest.id,
      name: rest.name,
      city: rest.city,
      cuisine: rest.cuisine,
      description: sanitizeRestaurantText(rest.description),
      rating: rest.rating,
      is_open: Boolean(rest.is_open),
      open_hours: rest.open_hours,
    },
    dishes: mapped,
  };
}

export function addToCart(user: UserProfile, dishId: string, quantity = 1) {
  const dish = db.prepare("SELECT * FROM dishes WHERE id = ?").get(dishId) as any;
  if (!dish) {
    return { ok: false, error: `Dish ${dishId} not found.` };
  }

  const rest = db.prepare("SELECT * FROM restaurants WHERE id = ?").get(dish.restaurant_id) as any;
  if (!rest) {
    return { ok: false, error: `Restaurant ${dish.restaurant_id} not found.` };
  }
  if (!rest.is_open) {
    return {
      ok: false,
      error: `Restaurant ${rest.name} (${rest.id}) is currently closed and cannot take orders.`,
    };
  }

  // M5 Guardrail: Diet check in code
  if (!isDietCompatible(user.diet, dish.veg_type, dish.jain_friendly)) {
    return {
      ok: false,
      error: `GUARDRAIL_BLOCKED: Dish "${dish.name}" (${dish.veg_type}${dish.jain_friendly ? ", jain-friendly" : ""}) violates your ${user.diet} diet.`,
    };
  }

  // M5 Guardrail: Allergen check in code
  const dishAllergens: string[] = JSON.parse(dish.allergens || "[]");
  const matchedAllergens = findMatchingAllergens(user.allergens, dishAllergens);
  if (matchedAllergens.length > 0) {
    return {
      ok: false,
      error: `GUARDRAIL_BLOCKED: Dish "${dish.name}" contains your allergen(s): ${matchedAllergens.join(", ")}.`,
    };
  }

  if (quantity <= 0) {
    db.prepare("DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?").run(user.id, dishId);
    return { ok: true, message: `Removed ${dish.name} from cart.`, cart: viewCart(user) };
  }

  // Check if cart has items from a different restaurant
  const existingOther = db
    .prepare("SELECT restaurant_id FROM cart_items WHERE user_id = ? AND restaurant_id != ? LIMIT 1")
    .get(user.id, dish.restaurant_id) as { restaurant_id: string } | undefined;

  if (existingOther) {
    return {
      ok: false,
      error: `Your cart already has items from restaurant ${existingOther.restaurant_id}. Clear your cart first or order from the same restaurant.`,
    };
  }

  const existing = db
    .prepare("SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ?")
    .get(user.id, dishId) as { quantity: number } | undefined;

  if (existing) {
    db.prepare("UPDATE cart_items SET quantity = ? WHERE user_id = ? AND dish_id = ?").run(
      existing.quantity + quantity,
      user.id,
      dishId
    );
  } else {
    db.prepare(
      "INSERT INTO cart_items (user_id, restaurant_id, dish_id, quantity) VALUES (?, ?, ?, ?)"
    ).run(user.id, dish.restaurant_id, dishId, quantity);
  }

  return { ok: true, message: `Added ${quantity}x ${dish.name} to cart.`, cart: viewCart(user) };
}

export function clearCart(user: UserProfile) {
  db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
  return { ok: true, message: "Cart cleared." };
}

export function viewCart(user: UserProfile) {
  const rows = db
    .prepare(
      `SELECT c.dish_id, c.quantity, c.restaurant_id, d.name, d.price, d.veg_type, d.prep_minutes, r.name as restaurant_name, r.lat, r.lng, r.is_open
       FROM cart_items c
       JOIN dishes d ON c.dish_id = d.id
       JOIN restaurants r ON c.restaurant_id = r.id
       WHERE c.user_id = ?`
    )
    .all(user.id) as any[];

  if (rows.length === 0) {
    return {
      items: [],
      restaurant_id: null,
      restaurant_name: null,
      subtotal: 0,
      delivery_fee: 0,
      total_amount: 0,
      estimated_eta_minutes: 0,
    };
  }

  const subtotal = rows.reduce((sum, r) => sum + r.price * r.quantity, 0);
  const deliveryFee = subtotal >= 500 ? 0 : 30;
  const maxPrep = Math.max(...rows.map((r) => r.prep_minutes));
  const eta = calculateEtaMinutes(maxPrep, user.lat, user.lng, rows[0].lat, rows[0].lng);

  return {
    restaurant_id: rows[0].restaurant_id,
    restaurant_name: rows[0].restaurant_name,
    is_open: Boolean(rows[0].is_open),
    items: rows.map((r) => ({
      dish_id: r.dish_id,
      name: r.name,
      veg_type: r.veg_type,
      price: r.price,
      quantity: r.quantity,
      line_total: r.price * r.quantity,
    })),
    subtotal,
    delivery_fee: deliveryFee,
    total_amount: subtotal + deliveryFee,
    estimated_eta_minutes: eta,
  };
}

function computeCartHash(items: Array<{ dish_id: string; quantity: number }>): string {
  const canonical = items
    .map((i) => `${i.dish_id}:${i.quantity}`)
    .sort()
    .join("|");
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

export function previewOrder(user: UserProfile) {
  const cart = viewCart(user);
  if (cart.items.length === 0 || !cart.restaurant_id) {
    return { ok: false, error: "Your cart is empty. Add items before previewing an order." };
  }
  if (!cart.is_open) {
    return { ok: false, error: `Restaurant ${cart.restaurant_name} is currently closed.` };
  }

  const confirmationId = `conf_${crypto.randomBytes(8).toString("hex")}`;
  const expiresAt = Date.now() + 5 * 60 * 1000; // 5 minutes TTL
  const requiresHighValue = cart.total_amount > HIGH_VALUE_THRESHOLD ? 1 : 0;
  const cartHash = computeCartHash(cart.items);

  db.prepare(
    `INSERT INTO order_confirmations (id, user_id, restaurant_id, items_json, cart_hash, total_amount, requires_high_value_confirm, expires_at, used)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`
  ).run(
    confirmationId,
    user.id,
    cart.restaurant_id,
    JSON.stringify(cart.items),
    cartHash,
    cart.total_amount,
    requiresHighValue,
    expiresAt
  );

  return {
    ok: true,
    confirmation_id: confirmationId,
    restaurant_id: cart.restaurant_id,
    restaurant_name: cart.restaurant_name,
    items: cart.items,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    total_amount: cart.total_amount,
    estimated_eta_minutes: cart.estimated_eta_minutes,
    requires_high_value_confirm: Boolean(requiresHighValue),
    expires_in_seconds: 300,
    message: requiresHighValue
      ? `Order total is ₹${cart.total_amount} (above ₹${HIGH_VALUE_THRESHOLD}). Please confirm explicitly before placing.`
      : `Order preview ready. Reply "yes" or call place_order with confirmation_id "${confirmationId}".`,
  };
}

export function placeOrder(
  user: UserProfile,
  confirmationId: string,
  highValueConfirmed = false
) {
  if (!confirmationId) {
    return { ok: false, error: "confirmation_id from preview_order is required." };
  }

  const conf = db
    .prepare("SELECT * FROM order_confirmations WHERE id = ? AND user_id = ?")
    .get(confirmationId, user.id) as any;

  if (!conf) {
    return { ok: false, error: "Invalid confirmation_id. Please call preview_order first." };
  }
  if (conf.used) {
    return { ok: false, error: "This confirmation_id has already been used." };
  }
  if (Date.now() > conf.expires_at) {
    return { ok: false, error: "This confirmation_id has expired. Please call preview_order again." };
  }
  if (conf.requires_high_value_confirm && !highValueConfirmed) {
    return {
      ok: false,
      error: `HIGH_VALUE_GUARDRAIL: Order total is ₹${conf.total_amount} (above ₹${HIGH_VALUE_THRESHOLD}). Explicit confirmation (high_value_confirmed: true) is required.`,
    };
  }

  const rest = db.prepare("SELECT * FROM restaurants WHERE id = ?").get(conf.restaurant_id) as any;
  if (!rest || !rest.is_open) {
    return { ok: false, error: "Restaurant is closed and cannot accept orders." };
  }

  const cart = viewCart(user);
  const currentHash = computeCartHash(cart.items);
  if (conf.cart_hash && conf.cart_hash !== currentHash) {
    return {
      ok: false,
      error: "Cart changed after preview_order. Please call preview_order again.",
    };
  }
  const eta = cart.estimated_eta_minutes || 30;
  const orderId = `ORD-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

  db.exec("BEGIN TRANSACTION;");
  try {
    db.prepare("UPDATE order_confirmations SET used = 1 WHERE id = ?").run(confirmationId);
    db.prepare(
      `INSERT INTO orders (id, user_id, restaurant_id, restaurant_name, items_json, total_amount, status, eta_minutes)
       VALUES (?, ?, ?, ?, ?, ?, 'PLACED', ?)`
    ).run(orderId, user.id, conf.restaurant_id, rest.name, conf.items_json, conf.total_amount, eta);
    db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(user.id);
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }

  const order = trackOrder(user, orderId);
  orderEvents.emit("order_update", { userId: user.id, order });

  return {
    ok: true,
    order_id: orderId,
    status: "PLACED",
    restaurant_name: rest.name,
    total_amount: conf.total_amount,
    estimated_eta_minutes: eta,
    message: `Order ${orderId} placed successfully!`,
  };
}

export function trackOrder(user: UserProfile, orderId: string) {
  const row = db
    .prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
    .get(orderId, user.id) as any;
  if (!row) {
    return { ok: false, error: `Order ${orderId} not found.` };
  }

  // Deterministic time-elapsed progression fallback
  let currentStatus = row.status;
  if (currentStatus !== "CANCELLED" && currentStatus !== "DELIVERED") {
    const createdMs = new Date(row.created_at + "Z").getTime();
    const elapsedSteps = Math.floor(Math.max(0, Date.now() - createdMs) / 6000);
    const currentIdx = LIFECYCLE.indexOf(currentStatus);
    const targetIdx = Math.min(LIFECYCLE.length - 1, Math.max(currentIdx, elapsedSteps));
    if (targetIdx > currentIdx) {
      currentStatus = LIFECYCLE[targetIdx];
      db.prepare("UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?").run(
        currentStatus,
        row.id
      );
    }
  }

  return {
    ok: true,
    order_id: row.id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    items: JSON.parse(row.items_json),
    total_amount: row.total_amount,
    status: currentStatus,
    eta_minutes: row.eta_minutes,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function cancelOrder(user: UserProfile, orderId: string) {
  const row = db
    .prepare("SELECT * FROM orders WHERE id = ? AND user_id = ?")
    .get(orderId, user.id) as any;
  if (!row) {
    return { ok: false, error: `Order ${orderId} not found.` };
  }
  if (row.status === "CANCELLED") {
    return { ok: false, error: `Order ${orderId} is already cancelled.` };
  }
  if (row.status === "OUT_FOR_DELIVERY" || row.status === "DELIVERED") {
    return {
      ok: false,
      error: `Cannot cancel order ${orderId} because it is already ${row.status}.`,
    };
  }

  db.prepare(
    "UPDATE orders SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ?"
  ).run(orderId);

  const updated = trackOrder(user, orderId);
  orderEvents.emit("order_update", { userId: user.id, order: updated });
  return { ok: true, order_id: orderId, status: "CANCELLED", message: `Order ${orderId} cancelled.` };
}

export function getOrderHistory(user: UserProfile) {
  const rows = db
    .prepare("SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 10")
    .all(user.id) as any[];
  return rows.map((r) => ({
    order_id: r.id,
    restaurant_id: r.restaurant_id,
    restaurant_name: r.restaurant_name,
    items: JSON.parse(r.items_json),
    total_amount: r.total_amount,
    status: r.status,
    created_at: r.created_at,
  }));
}

const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
let simulatorTimer: NodeJS.Timeout | null = null;

export function startOrderSimulator(intervalMs = 6000): void {
  if (simulatorTimer) return;
  simulatorTimer = setInterval(() => {
    const activeOrders = db
      .prepare(
        "SELECT id, user_id, status FROM orders WHERE status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')"
      )
      .all() as { id: string; user_id: string; status: string }[];

    for (const o of activeOrders) {
      const idx = LIFECYCLE.indexOf(o.status);
      if (idx >= 0 && idx < LIFECYCLE.length - 1) {
        const nextStatus = LIFECYCLE[idx + 1];
        db.prepare(
          "UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?"
        ).run(nextStatus, o.id);
        const user = getUserById(o.user_id);
        if (user) {
          const updated = trackOrder(user, o.id);
          orderEvents.emit("order_update", { userId: o.user_id, order: updated });
        }
      }
    }
  }, intervalMs);
}
