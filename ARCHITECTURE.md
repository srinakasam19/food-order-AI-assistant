# Architecture

## 1. Why `confirmation_id` and `cart_hash` Live in Server-Side DB State
An LLM or external MCP client must never be trusted to self-authorize a purchase. `preview_order` persists an `order_confirmations` row in SQLite tied to `user_id`, with a SHA-256 `cart_hash`, `total_amount`, `requires_high_value_confirm` (for orders > ₹2,000), a 5-minute `expires_at`, and `used = 0`. `place_order` verifies all of these inside a single database transaction—preventing skipped previews, replay attacks, cross-user access, and post-preview cart tampering.

## 2. How Genie Decides to Ask vs. Act
- **Ask (1 clarifying question):** Triggered when the request is short/ambiguous (e.g. `"I'm hungry"`, `"order something"`), optionally recalling past orders (`"your usual from ...?"`).
- **Act immediately:** When constraints (dish/cuisine, budget, spice, ETA) are present, Genie searches open restaurants, filters menus with `safe_only: true`, adds the best match to the cart, calls `preview_order`, and waits for explicit `"yes"` before calling `place_order`.

## 3. Eval Failure & Fix
During testing, a user with a ₹600 profile budget asked for `"something spicy under ₹300"` in Hyderabad, and the deterministic fallback only checked the top 3 restaurants, failing to find a match and repeating the fallback message on `"increase it"`. Expanding the search window to 10 restaurants and adding explicit `"increase it"` budget-bump handling in `src/agent/genie.ts` resolved the issue and brought eval success to 40/40 (100%).
