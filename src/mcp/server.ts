import { Router, Request, Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { verifyBearerToken } from "../routes/auth.js";
import {
  addToCart,
  cancelOrder,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  UserProfile,
  viewCart,
} from "../services/commerce.js";

function createMcpServerForUser(user: UserProfile): McpServer {
  const server = new McpServer({
    name: "twiggy-mcp",
    version: "1.0.0",
  });

  server.tool(
    "search_restaurants",
    "Search restaurants by city, cuisine, query, rating, veg availability, or max delivery ETA.",
    {
      query: z.string().optional().describe("Search term for restaurant name or cuisine"),
      city: z.string().optional().describe("City name (e.g. Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune)"),
      cuisine: z.string().optional().describe("Cuisine type"),
      veg_only: z.boolean().optional().describe("Filter for restaurants with vegetarian dishes"),
      max_price: z.number().optional().describe("Maximum dish price in INR"),
      min_rating: z.number().optional().describe("Minimum restaurant rating"),
      max_eta_minutes: z.number().optional().describe("Maximum delivery ETA in minutes"),
      open_only: z.boolean().optional().describe("Only return currently open restaurants"),
      limit: z.number().optional().describe("Max results to return (default 15)"),
    },
    async (args) => {
      const results = searchRestaurants(user, args);
      return {
        content: [{ type: "text", text: JSON.stringify({ restaurants: results }, null, 2) }],
      };
    }
  );

  server.tool(
    "get_menu",
    "Get a restaurant's menu, filtered optionally by price, spice level, or safety for the user's diet/allergens.",
    {
      restaurant_id: z.string().describe("Restaurant ID (e.g. R001)"),
      query: z.string().optional().describe("Dish name search"),
      max_price: z.number().optional().describe("Maximum dish price in INR"),
      max_spice_level: z.number().optional().describe("Maximum spice level (1-5)"),
      min_spice_level: z.number().optional().describe("Minimum spice level (1-5)"),
      safe_only: z.boolean().optional().describe("If true, only return dishes matching user's diet and free of allergens"),
    },
    async (args) => {
      const result = getMenu(user, args.restaurant_id, args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "add_to_cart",
    "Add a dish to the user's cart. Enforces diet, allergen, and closed-restaurant guardrails.",
    {
      dish_id: z.string().describe("Dish ID (e.g. D0001)"),
      quantity: z.number().int().optional().describe("Quantity to add (default 1; 0 or negative removes)"),
    },
    async (args) => {
      const result = addToCart(user, args.dish_id, args.quantity ?? 1);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        isError: !result.ok,
      };
    }
  );

  server.tool(
    "view_cart",
    "View the current user's cart, subtotal, delivery fee, total, and estimated ETA.",
    {},
    async () => {
      const cart = viewCart(user);
      return {
        content: [{ type: "text", text: JSON.stringify(cart, null, 2) }],
      };
    }
  );

  server.tool(
    "preview_order",
    "Preview the current cart and generate a confirmation_id required by place_order.",
    {},
    async () => {
      const preview = previewOrder(user);
      return {
        content: [{ type: "text", text: JSON.stringify(preview, null, 2) }],
        isError: !preview.ok,
      };
    }
  );

  server.tool(
    "place_order",
    "Place an order using a valid, unexpired confirmation_id from preview_order.",
    {
      confirmation_id: z.string().describe("Confirmation ID returned by preview_order"),
      high_value_confirmed: z
        .boolean()
        .optional()
        .describe("Must be true if order total exceeds ₹2,000"),
    },
    async (args) => {
      const result = placeOrder(user, args.confirmation_id, args.high_value_confirmed ?? false);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        isError: !result.ok,
      };
    }
  );

  server.tool(
    "track_order",
    "Track the live status of an order.",
    {
      order_id: z.string().describe("Order ID (e.g. ORD-1234ABCD)"),
    },
    async (args) => {
      const result = trackOrder(user, args.order_id);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        isError: !result.ok,
      };
    }
  );

  server.tool(
    "cancel_order",
    "Cancel an order if it has not yet gone out for delivery.",
    {
      order_id: z.string().describe("Order ID to cancel"),
    },
    async (args) => {
      const result = cancelOrder(user, args.order_id);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        isError: !result.ok,
      };
    }
  );

  return server;
}

export const mcpRouter = Router();

mcpRouter.all("/mcp", async (req: Request, res: Response) => {
  const user = verifyBearerToken(req.headers.authorization);
  if (!user) {
    res.status(401).json({
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized: Bearer token required." },
      id: null,
    });
    return;
  }

  const server = createMcpServerForUser(user);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless per-request for maximum compatibility
  });

  res.on("close", () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});
