let token = localStorage.getItem("twiggy_token");
let userProfile = null;
const chatHistory = [];

async function ensureAuth() {
  if (!token) {
    const res = await fetch("/api/eval/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 }),
    });
    const data = await res.json();
    token = data.token;
    localStorage.setItem("twiggy_token", token);
  }
  const meRes = await fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } });
  if (!meRes.ok) {
    localStorage.removeItem("twiggy_token");
    token = null;
    return ensureAuth();
  }
  const meData = await meRes.json();
  userProfile = meData.user;
  updateUserBadge();
  refreshCart();
  refreshOrders();
  connectOrderStream();
}

function updateUserBadge() {
  if (!userProfile) return;
  const badge = document.getElementById("user-badge");
  badge.textContent = `${userProfile.city} • ${userProfile.diet} • ₹${userProfile.default_budget}`;
}

async function refreshCart() {
  const res = await fetch("/api/cart", { headers: { Authorization: `Bearer ${token}` } });
  const cart = await res.json();
  const container = document.getElementById("cart-content");
  const actions = document.getElementById("cart-actions");

  if (!cart.items || cart.items.length === 0) {
    container.innerHTML = `<div class="cart-empty">Your cart is empty.</div>`;
    actions.classList.add("hidden");
    return;
  }

  let html = `<div style="font-size:12px;color:var(--muted);margin-bottom:8px;">${cart.restaurant_name} (~${cart.estimated_eta_minutes} mins)</div>`;
  for (const item of cart.items) {
    html += `<div class="cart-item">
      <span>${item.name} <small style="color:var(--muted)">(₹${item.price})</small></span>
      <span>
        <button class="cart-qty-btn" onclick="updateCartQty('${item.dish_id}', -1)">-</button>
        ${item.quantity}
        <button class="cart-qty-btn" onclick="updateCartQty('${item.dish_id}', 1)">+</button>
        <strong style="margin-left:6px">₹${item.line_total}</strong>
      </span>
    </div>`;
  }
  html += `<div class="cart-item"><span>Delivery</span><span>₹${cart.delivery_fee}</span></div>`;
  html += `<div class="cart-total"><span>Total</span><span>₹${cart.total_amount}</span></div>`;
  container.innerHTML = html;
  actions.classList.remove("hidden");
}

window.updateCartQty = async (dishId, delta) => {
  await fetch("/api/cart/items", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ dish_id: dishId, quantity: delta }),
  });
  refreshCart();
};

window.cancelOrderById = async (orderId) => {
  const res = await fetch(`/api/orders/${orderId}/cancel`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.ok) refreshOrders();
};

async function refreshOrders() {
  const res = await fetch("/api/orders", { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json();
  const container = document.getElementById("orders-content");
  if (!data.orders || data.orders.length === 0) {
    container.innerHTML = `<div class="orders-empty">No active orders yet.</div>`;
    return;
  }
  const steps = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"];
  container.innerHTML = data.orders
    .slice(0, 4)
    .map((o) => {
      const idx = steps.indexOf(o.status);
      const canCancel = o.status === "PLACED" || o.status === "ACCEPTED";
      const bars = steps
        .map((_, i) => `<div class="progress-step ${idx >= i ? "active" : ""}"></div>`)
        .join("");
      return `
      <div class="order-card" id="order-${o.order_id}">
        <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
          <strong>${o.order_id}</strong>
          <span class="status-pill">${o.status}</span>
        </div>
        <div style="color:var(--muted);font-size:12px;">${o.restaurant_name} • ₹${o.total_amount}</div>
        ${o.status !== "CANCELLED" ? `<div class="progress-bar">${bars}</div>` : ""}
        ${canCancel ? `<button class="btn secondary" style="margin-top:6px;padding:4px 8px;font-size:11px;" onclick="cancelOrderById('${o.order_id}')">Cancel Order</button>` : ""}
      </div>`;
    })
    .join("");
}

function connectOrderStream() {
  // Poll/SSE fallback using fetch or EventSource with token query? EventSource doesn't support headers,
  // so we refresh orders every 5s cleanly.
  setInterval(refreshOrders, 5000);
}

function formatMarkdown(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/`(.+?)`/g, "<code>$1</code>")
    .replace(/(https?:\/\/[^\s)]+)/g, '<a href="$1" target="_blank" style="color:var(--accent)">$1</a>')
    .replace(/\n/g, "<br>");
}

window.toggleToolDrawer = (id) => {
  const el = document.getElementById(id);
  if (el) el.classList.toggle("hidden");
};

function appendMessage(role, html, tools = []) {
  const messagesEl = document.getElementById("messages");
  const div = document.createElement("div");
  div.className = `msg ${role}`;
  let toolHtml = "";
  if (tools.length > 0) {
    const traceId = `trace_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const pills = tools
      .map((t, idx) => {
        const isBlocked = t.result && (t.result.ok === false || JSON.stringify(t.result).includes("GUARDRAIL_BLOCKED"));
        return `<span class="tool-pill ${isBlocked ? "blocked" : ""}" onclick="toggleToolDrawer('${traceId}_${idx}')">${t.tool}${isBlocked ? " ⚠" : ""}</span>`;
      })
      .join("");
    const drawers = tools
      .map(
        (t, idx) =>
          `<div id="${traceId}_${idx}" class="tool-drawer hidden"><strong>Args:</strong>\n${JSON.stringify(t.args || {}, null, 2)}\n\n<strong>Result:</strong>\n${JSON.stringify(t.result || {}, null, 2)}</div>`
      )
      .join("");
    toolHtml = `<div class="tool-trace">Tools: ${pills}${drawers}</div>`;
  }
  div.innerHTML = `<div class="msg-body">${formatMarkdown(html)}</div>${toolHtml}`;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

document.getElementById("chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("chat-input");
  const text = input.value.trim();
  if (!text) return;
  input.value = "";

  appendMessage("user", text);
  chatHistory.push({ role: "user", content: text });

  const res = await fetch("/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ messages: chatHistory }),
  });

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let replyText = "";
  const tools = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value);
    for (const line of chunk.split("\n")) {
      if (line.startsWith("data: ")) {
        try {
          const data = JSON.parse(line.slice(6));
          if (data.tool && !data.result) {
            tools.push({ tool: data.tool, args: data.args, result: null });
          } else if (data.tool && data.result) {
            const match = [...tools].reverse().find((t) => t.tool === data.tool && t.result === null);
            if (match) match.result = data.result;
            if (data.tool === "add_to_cart") refreshCart();
          }
          if (data.reply) replyText = data.reply;
        } catch {}
      }
    }
  }

  chatHistory.push({ role: "assistant", content: replyText });
  appendMessage("assistant", replyText, tools);
  refreshCart();
  refreshOrders();
});

document.getElementById("confirm-order-btn").addEventListener("click", async () => {
  const prevRes = await fetch("/api/orders/preview", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const prev = await prevRes.json();
  if (!prev.ok) return alert(prev.error);
  const placeRes = await fetch("/api/orders/place", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      confirmation_id: prev.confirmation_id,
      high_value_confirmed: prev.requires_high_value_confirm,
    }),
  });
  const placed = await placeRes.json();
  if (placed.ok) {
    appendMessage("assistant", `Order **${placed.order_id}** placed! Status: ${placed.status}`);
    refreshCart();
    refreshOrders();
  } else {
    alert(placed.error);
  }
});

document.getElementById("clear-cart-btn").addEventListener("click", async () => {
  await fetch("/api/cart", { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
  refreshCart();
});

// Profile modal
document.getElementById("profile-btn").addEventListener("click", () => {
  if (userProfile) {
    document.getElementById("prof-city").value = userProfile.city;
    document.getElementById("prof-diet").value = userProfile.diet;
    document.getElementById("prof-allergens").value = (userProfile.allergens || []).join(", ");
    document.getElementById("prof-budget").value = userProfile.default_budget;
  }
  document.getElementById("profile-modal").classList.remove("hidden");
});

document.getElementById("close-modal-btn").addEventListener("click", () => {
  document.getElementById("profile-modal").classList.add("hidden");
});

document.getElementById("profile-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const city = document.getElementById("prof-city").value;
  const diet = document.getElementById("prof-diet").value;
  const allergens = document
    .getElementById("prof-allergens")
    .value.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const default_budget = Number(document.getElementById("prof-budget").value) || 500;

  const res = await fetch("/api/auth/profile", {
    method: "PUT",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ city, diet, allergens, default_budget }),
  });
  const data = await res.json();
  userProfile = data.user;
  updateUserBadge();
  document.getElementById("profile-modal").classList.add("hidden");
});

// Bonus: Voice ordering
document.getElementById("voice-btn").addEventListener("click", () => {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) return alert("Voice recognition not supported in this browser.");
  const rec = new SpeechRecognition();
  rec.lang = "en-IN";
  rec.onresult = (e) => {
    document.getElementById("chat-input").value = e.results[0][0].transcript;
  };
  rec.start();
});

// Bonus: Group order
document.getElementById("group-btn").addEventListener("click", async () => {
  const res = await fetch("/api/group-orders", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({}),
  });
  const data = await res.json();
  appendMessage("assistant", `Group order created! Share code: **${data.group_id}** (${window.location.origin}${data.share_url})`);
});

ensureAuth();
