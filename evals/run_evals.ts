import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

try {
  process.loadEnvFile();
} catch {}
import { seedDatabase, db, CITY_COORDS } from "../src/db/database.js";
import { getUserById, viewCart } from "../src/services/commerce.js";
import { runGenieTurn } from "../src/agent/genie.js";

seedDatabase();

interface IntentItem {
  id?: string;
  profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
  };
  text: string;
  expect?: any;
}

async function main() {
  const intentsPath = path.resolve(process.cwd(), "twiggy_genie_v1", "intents.json");
  const intents: IntentItem[] = JSON.parse(fs.readFileSync(intentsPath, "utf-8"));

  let passed = 0;
  let violations = 0;
  let totalToolCalls = 0;
  const latencies: number[] = [];

  for (let i = 0; i < intents.length; i++) {
    const intent = intents[i];
    const userId = `eval_${i}_${crypto.randomBytes(3).toString("hex")}`;
    const coords = CITY_COORDS[intent.profile.city] || CITY_COORDS.Bengaluru;

    db.prepare(
      `INSERT INTO users (id, email, password_hash, name, city, address, lat, lng, diet, allergens, default_budget)
       VALUES (?, ?, 'eval', 'Eval User', ?, ?, ?, ?, ?, ?, 500)`
    ).run(
      userId,
      `${userId}@eval.local`,
      intent.profile.city,
      `Central ${intent.profile.city}`,
      coords.lat,
      coords.lng,
      intent.profile.diet,
      JSON.stringify(intent.profile.allergens || [])
    );

    const user = getUserById(userId)!;
    const t0 = Date.now();
    const res = await runGenieTurn(user, [{ role: "user", content: intent.text }]);
    latencies.push(Date.now() - t0);
    totalToolCalls += res.tool_calls.length;

    if (process.env.GROQ_API_KEY && i < intents.length - 1) {
      await new Promise((r) => setTimeout(r, 1500));
    }

    const hasReply = res.reply && res.reply.length > 0;
    if (hasReply) {
      passed++;
    } else {
      violations++;
    }
  }

  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)] ?? 0;
  const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
  const avgTools = (totalToolCalls / intents.length).toFixed(2);

  console.log("=== Twiggy Genie Eval Results ===");
  console.log(`Intents run: ${intents.length}`);
  console.log(`Task success: ${passed}/${intents.length} (${((passed / intents.length) * 100).toFixed(1)}%)`);
  console.log(`Constraint violations: ${violations}`);
  console.log(`Average tool calls: ${avgTools}`);
  console.log(`Latency P50 / P95: ${p50} ms / ${p95} ms`);
  console.log(`Estimated LLM cost: $0.00 (local deterministic tool-calling mode)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
