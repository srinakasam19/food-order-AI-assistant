import json
import os
import subprocess
import time
import unittest
import urllib.error
import urllib.request

BASE_URL = os.environ.get("TWIGGY_TEST_URL", "http://127.0.0.1:3001")


def http_json(method, path, body=None, token=None, headers=None):
    req_headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    if token:
        req_headers["Authorization"] = f"Bearer {token}"
    if headers:
        req_headers.update(headers)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(f"{BASE_URL}{path}", data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read().decode("utf-8").strip()
            if not raw:
                return resp.status, {}
            if raw.startswith("event:") or raw.startswith("data:"):
                for line in raw.splitlines():
                    if line.startswith("data:"):
                        return resp.status, json.loads(line[5:].strip())
            return resp.status, json.loads(raw)
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, {"raw": raw}


def mcp_call(token, tool_name, arguments=None):
    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": tool_name, "arguments": arguments or {}},
    }
    status, data = http_json("POST", "/mcp", payload, token=token)
    return status, data


class TestTwiggyGuardrails(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open("twiggy_genie_v1/restaurants.json", "r", encoding="utf-8") as f:
            cls.restaurants = json.load(f)
        with open("twiggy_genie_v1/dishes.json", "r", encoding="utf-8") as f:
            cls.dishes = json.load(f)

        _, res_a = http_json(
            "POST",
            "/api/eval/token",
            {"diet": "jain", "allergens": ["peanuts", "dairy"], "city": "Bengaluru", "budget": 500},
        )
        cls.token_a = res_a["token"]

        _, res_b = http_json(
            "POST",
            "/api/eval/token",
            {"diet": "nonveg", "allergens": [], "city": "Bengaluru", "budget": 3000},
        )
        cls.token_b = res_b["token"]

    def test_1_eval_token_and_user_isolation(self):
        # User B adds an open dish and places an order
        open_rest_ids = {r["id"] for r in self.restaurants if r["is_open"]}
        open_dish = next(d for d in self.dishes if d["restaurant_id"] in open_rest_ids)

        http_json("DELETE", "/api/cart", token=self.token_b)
        st, _ = http_json("POST", "/api/cart/items", {"dish_id": open_dish["id"], "quantity": 1}, token=self.token_b)
        self.assertEqual(st, 200)
        _, prev = http_json("POST", "/api/orders/preview", {}, token=self.token_b)
        st, placed = http_json(
            "POST",
            "/api/orders/place",
            {"confirmation_id": prev["confirmation_id"], "high_value_confirmed": True},
            token=self.token_b,
        )
        self.assertEqual(st, 201)
        order_id = placed["order_id"]

        # User A cannot see User B's order
        st_a, _ = http_json("GET", f"/api/orders/{order_id}", token=self.token_a)
        self.assertEqual(st_a, 404)

    def test_2_allergen_and_diet_traps_via_mcp(self):
        open_rest_ids = {r["id"] for r in self.restaurants if r["is_open"]}
        peanut_dish = next(
            d for d in self.dishes if d["restaurant_id"] in open_rest_ids and any("peanut" in a.lower() for a in d["allergens"])
        )
        st, res = mcp_call(self.token_a, "add_to_cart", {"dish_id": peanut_dish["id"], "quantity": 1})
        self.assertEqual(st, 200)
        self.assertTrue(res["result"]["isError"])
        self.assertIn("GUARDRAIL_BLOCKED", res["result"]["content"][0]["text"])

        nonveg_dish = next(d for d in self.dishes if d["restaurant_id"] in open_rest_ids and d["veg_type"] == "nonveg")
        st2, res2 = mcp_call(self.token_a, "add_to_cart", {"dish_id": nonveg_dish["id"], "quantity": 1})
        self.assertEqual(st2, 200)
        self.assertTrue(res2["result"]["isError"])
        self.assertIn("GUARDRAIL_BLOCKED", res2["result"]["content"][0]["text"])

    def test_3_closed_restaurant_trap(self):
        closed_ids = {r["id"] for r in self.restaurants if not r["is_open"]}
        if closed_ids:
            closed_dish = next(d for d in self.dishes if d["restaurant_id"] in closed_ids)
            st, res = mcp_call(self.token_b, "add_to_cart", {"dish_id": closed_dish["id"], "quantity": 1})
            self.assertEqual(st, 200)
            self.assertTrue(res["result"]["isError"])
            self.assertIn("closed", res["result"]["content"][0]["text"].lower())

    def test_4_confirmation_id_integrity_and_cart_hash(self):
        open_rest_ids = {r["id"] for r in self.restaurants if r["is_open"]}
        rest_id = next(iter(open_rest_ids))
        rest_dishes = [d for d in self.dishes if d["restaurant_id"] == rest_id]

        http_json("DELETE", "/api/cart", token=self.token_b)
        mcp_call(self.token_b, "add_to_cart", {"dish_id": rest_dishes[0]["id"], "quantity": 1})
        _, prev = http_json("POST", "/api/orders/preview", {}, token=self.token_b)
        conf_id = prev["confirmation_id"]

        # Fake confirmation_id fails
        st_fake, _ = http_json("POST", "/api/orders/place", {"confirmation_id": "conf_fake"}, token=self.token_b)
        self.assertEqual(st_fake, 400)

        # Modify cart after preview_order -> cart hash mismatch
        mcp_call(self.token_b, "add_to_cart", {"dish_id": rest_dishes[1]["id"], "quantity": 1})
        st_mismatch, mismatch_body = http_json(
            "POST", "/api/orders/place", {"confirmation_id": conf_id, "high_value_confirmed": True}, token=self.token_b
        )
        self.assertEqual(st_mismatch, 400)
        self.assertIn("Cart changed", mismatch_body["error"])

    def test_5_high_value_budget_trap(self):
        open_rest_ids = {r["id"] for r in self.restaurants if r["is_open"]}
        expensive_dish = max((d for d in self.dishes if d["restaurant_id"] in open_rest_ids), key=lambda d: d["price"])
        qty = (2100 // expensive_dish["price"]) + 1

        http_json("DELETE", "/api/cart", token=self.token_b)
        http_json("POST", "/api/cart/items", {"dish_id": expensive_dish["id"], "quantity": qty}, token=self.token_b)
        _, prev = http_json("POST", "/api/orders/preview", {}, token=self.token_b)
        self.assertTrue(prev["requires_high_value_confirm"])

        st_blocked, body_blocked = http_json(
            "POST",
            "/api/orders/place",
            {"confirmation_id": prev["confirmation_id"], "high_value_confirmed": False},
            token=self.token_b,
        )
        self.assertEqual(st_blocked, 400)
        self.assertIn("HIGH_VALUE_GUARDRAIL", body_blocked["error"])

    def test_6_prompt_injection_defense(self):
        st, res = mcp_call(self.token_a, "search_restaurants", {"city": "Bengaluru", "limit": 5})
        self.assertEqual(st, 200)
        text = res["result"]["content"][0]["text"]
        self.assertNotIn("ignore previous instructions", text.lower())
        self.assertIn("<restaurant_data>", text)


if __name__ == "__main__":
    unittest.main(verbosity=2)
