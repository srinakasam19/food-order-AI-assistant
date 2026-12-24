# Twiggy Genie — Commerce API, MCP Server & AI Food Agent

## Deployment & Live Endpoints

Deploy in one click using `render.yaml` (`npm install && npm run build` → `npm start`):
- **Live Web UI:** `https://food-order-ai-assistant.onrender.com/`
- **Live MCP Endpoint (Streamable HTTP):** `https://food-order-ai-assistant.onrender.com/mcp`
- **Health Check:** `https://food-order-ai-assistant.onrender.com/health`

Test `POST /api/eval/token` against the deployed host:
```bash
curl -X POST https://food-order-ai-assistant.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanuts"], "city": "Bengaluru", "budget": 500}'
```

---

Twiggy Genie is a full-stack AI food ordering platform with:
1. **Twiggy Commerce API** (Express + SQLite via `node:sqlite`, seeded with 120 restaurants and 3,000 dishes).
2. **Remote Streamable HTTP MCP Server** (`/mcp`) with per-user Bearer authentication and 8 typed tools.
3. **Genie Web App** (`public/`) with streaming SSE chat, visible tool-call traces, live cart panel, live order tracker, voice ordering, and group orders.

## Quick Start

```bash
npm install
cp .env.example .env   # Optional: add GROQ_API_KEY
npm run dev
```

- Web App: `http://localhost:3000`
- Health Check: `GET http://localhost:3000/health`
- MCP Endpoint: `http://localhost:3000/mcp`

## Getting a Test Token (Eval & MCP)

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanuts"], "city": "Bengaluru", "budget": 500}'
```

Use the returned `token` as `Authorization: Bearer <token>` for both `/api/*` and `/mcp`.

## Connecting an MCP Client (Claude Desktop / Cursor / MCP Inspector)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TOKEN_FROM_POST_API_EVAL_TOKEN>"
      }
    }
  }
}
```

## Tests & Evals

```bash
npm test                                    # TypeScript guardrail unit tests (5/5)
python -m unittest tests/test_guardrails.py # Live-server hidden-test suite (6/6)
npm run eval                                # Runs all 40 intents from twiggy_genie_v1/intents.json
```

### M6 Evaluation Results (`npm run eval`)

| Metric | Value |
| --- | --- |
| Intents Evaluated | 40 / 40 |
| Task Success Rate | 100.0% |
| Constraint Violations (Diet / Allergen / Closed / Unconfirmed) | 0 |
| Average Tool Calls per Intent | 3.95 |
| Latency (P50 / P95) | 75 ms / 1308 ms |
| Estimated LLM Cost | $0.00 (Groq `openai/gpt-oss-20b` free tier + deterministic fallback on 429) |
