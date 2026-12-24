import express, { Response } from "express";
import cors from "cors";
import path from "node:path";

try {
  process.loadEnvFile();
} catch {
  // .env is optional
}
import { seedDatabase } from "./db/database.js";
import { startOrderSimulator } from "./services/commerce.js";
import { authMiddleware, authRouter, AuthRequest } from "./routes/auth.js";
import { commerceRouter } from "./routes/commerce.js";
import { mcpRouter } from "./mcp/server.js";
import { runGenieTurn } from "./agent/genie.js";

seedDatabase();
startOrderSimulator(5000);

export const app = express();
app.use(cors());
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "twiggy-genie" });
});

app.use(authRouter);
app.use(commerceRouter);
app.use(mcpRouter);

// Genie streaming chat endpoint (SSE)
app.post("/api/chat", authMiddleware, async (req: AuthRequest, res: Response) => {
  const { messages = [] } = req.body || {};
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();

  try {
    await runGenieTurn(req.user!, messages, (event) => {
      res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
    });
  } catch (err: any) {
    res.write(`event: error\ndata: ${JSON.stringify({ error: err.message || "Agent error" })}\n\n`);
  } finally {
    res.end();
  }
});

// Serve Genie web app
app.use(express.static(path.resolve(process.cwd(), "public")));

const PORT = Number(process.env.PORT) || 3000;
if (process.env.NODE_ENV !== "test") {
  app.listen(PORT, () => {
    console.log(`Twiggy Genie server running at http://localhost:${PORT}`);
    console.log(`MCP Streamable HTTP endpoint at http://localhost:${PORT}/mcp`);
  });
}
