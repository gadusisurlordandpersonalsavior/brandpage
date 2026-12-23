/**
 * LocalDB — Supabase-backed store helper with local session & cart state.
 * Replace SUPABASE_URL and SUPABASE_ANON_KEY with your Supabase project values.
 */
const SUPABASE_URL = "https://laydanxsahnwvtetdlnw.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_XrvOHYH3oC5TpFeTPUA1eA_vfx0OOZp";

const LocalDB = (() => {
  const USERS_KEY = "ss_store_users_v1";
  const SESSION_KEY = "ss_store_session_v1";
  const CART_KEY = "ss_store_cart_v1";
  const CURRENCY_KEY = "ss_store_currency_v1";
  const RATE_KEY = "ss_store_usd_ngn_rate_v1";

  const DEFAULT_USD_TO_NGN_RATE = 1500;
  const TAX_AND_FEE_RATE = 0.10; // 10% combined tax + transfer fees

  const DEFAULT_PRODUCTS = [
    {
      id: "prod-1",
      name: "SwiftSwag 'Shadow & Steel' Heritage Tracksuit",
      category: "Tracksuit",
      price: 99.99,
      inStock: true,
      stock: 19,
      image: "9ob9ob.png",
      description:
        "The SwiftSwag 'Shadow & Steel' Heritage Tracksuit is an oversized, luxury streetwear two-piece crafted from heavy-gauge cotton-blend fleece with a soft brushed interior and a matte, water-repellent exterior. It features a slouchy, wide-cut jacket with a heavy-duty matte-black zip, paired with baggy, open-hem flared trousers designed to drape loosely over sneakers without ankle cuffs.",
      sizes: ["S", "M", "L", "XL"],
    },
  ];

  let supabaseClient = null;
  let cachedProducts = [];
  let cachedOrders = [];
  let cachedRate = DEFAULT_USD_TO_NGN_RATE;

  function getClient() {
    if (supabaseClient) return supabaseClient;
    if (!window.supabase || typeof window.supabase.createClient !== "function") {
      throw new Error("Supabase SDK not loaded. Include the Supabase v2 script before db.js.");
    }
    supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    return supabaseClient;
  }

  async function hashPassword(password) {
    const encoder = new TextEncoder();
    const data = encoder.encode(password);

    if (window.crypto && window.crypto.subtle) {
      const hashBuffer = await crypto.subtle.digest("SHA-256", data);
      return Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }

    let hash = 2166136261;
    for (const byte of data) {
      hash ^= byte;
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function sanitizeUser(user) {
    const { passwordHash, ...safe } = user;
    return safe;
  }

  function normalizeProduct(p) {
    const stock = Number.isFinite(Number(p.stock))
      ? Math.max(0, Math.floor(Number(p.stock)))
      : 10;
    const inStock = typeof p.inStock === "boolean" ? p.inStock : stock > 0;
    return {
      id: p.id,
      name: p.name,
      category: p.category,
      price: Number(p.price) || 0,
      inStock,
      stock,
      image: p.image,
      description: p.description,
      sizes: Array.isArray(p.sizes) && p.sizes.length ? p.sizes : ["S", "M", "L", "XL"],
    };
  }

  function toDbProduct(p) {
    return {
      id: p.id,
      name: p.name,
      category: p.category,
      price: Number(p.price) || 0,
      in_stock: Boolean(p.inStock),
      stock: Math.max(0, Math.floor(Number(p.stock) || 0)),
      image: p.image,
      description: p.description,
      sizes: Array.isArray(p.sizes) ? p.sizes : ["S", "M", "L", "XL"],
    };
  }

  function fromDbProduct(row) {
    return normalizeProduct({
      id: row.id,
      name: row.name,
      category: row.category,
      price: row.price,
      inStock: row.in_stock,
      stock: row.stock,
      image: row.image,
      description: row.description,
      sizes: row.sizes,
    });
  }

  function toDbOrder(order) {
    return {
      id: order.id,
      user_id: order.userId,
      user_name: order.userName,
      user_email: order.userEmail,
      items: order.items,
      subtotal: order.subtotal,
      tax_and_fees: order.taxAndFees,
      total: order.total,
      currency: order.currency,
      payment_method: order.paymentMethod,
      payment_reference: order.paymentReference,
      status: order.status,
      created_at: order.createdAt,
    };
  }

  function fromDbOrder(row) {
    return {
      id: row.id,
      userId: row.user_id,
      userName: row.user_name,
      userEmail: row.user_email,
      items: Array.isArray(row.items) ? row.items : [],
      subtotal: Number(row.subtotal) || 0,
      taxAndFees: Number(row.tax_and_fees) || 0,
      total: Number(row.total) || 0,
      currency: row.currency || "NGN",
      paymentMethod: row.payment_method || "Bank Transfer",
      paymentReference: row.payment_reference || "",
      status: row.status || "Awaiting Confirmation",
      createdAt: row.created_at,
    };
  }

  function getCurrency() {
    const saved = localStorage.getItem(CURRENCY_KEY);
    return saved === "NGN" ? "NGN" : "USD";
  }

  function setCurrency(currency) {
    const clean = currency === "NGN" ? "NGN" : "USD";
    localStorage.setItem(CURRENCY_KEY, clean);
    return clean;
  }

  function getUsdToNgnRate() {
    if (Number.isFinite(cachedRate) && cachedRate > 0) return cachedRate;
    const raw = Number(localStorage.getItem(RATE_KEY));
    return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_USD_TO_NGN_RATE;
  }

  async function setUsdToNgnRate(rate) {
    const num = Number(rate);
    if (!Number.isFinite(num) || num <= 0) return false;

    const sb = getClient();
    const { error } = await sb
      .from("settings")
      .upsert({ key: "usd_ngn_rate", value: String(num) }, { onConflict: "key" });

    if (error) {
      console.error("Failed to update exchange rate:", error);
      return false;
    }

    cachedRate = num;
    localStorage.setItem(RATE_KEY, String(num));
    return true;
  }

  function getTaxAndFeeRate() {
    return TAX_AND_FEE_RATE;
  }

  function convertFromUsd(usdAmount, targetCurrency = getCurrency()) {
    const amount = Number(usdAmount) || 0;
    if (targetCurrency === "NGN") {
      return Number((amount * getUsdToNgnRate()).toFixed(2));
    }
    return Number(amount.toFixed(2));
  }

  function formatMoney(usdAmount, targetCurrency = getCurrency()) {
    const converted = convertFromUsd(usdAmount, targetCurrency);
    if (targetCurrency === "NGN") {
      return `₦${converted.toLocaleString("en-NG", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}`;
    }
    return `$${converted.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  async function refreshProducts() {
    const sb = getClient();
    const { data, error } = await sb.from("products").select("*");
    if (error) {
      console.error("Failed to load products:", error);
      return cachedProducts;
    }

    if (!data || data.length === 0) {
      const seedRows = DEFAULT_PRODUCTS.map(toDbProduct);
      const { error: seedErr } = await sb
        .from("products")
        .upsert(seedRows, { onConflict: "id" });
      if (!seedErr) {
        cachedProducts = DEFAULT_PRODUCTS.map(normalizeProduct);
        return cachedProducts;
      }
    }

    cachedProducts = (data || []).map(fromDbProduct);
    return cachedProducts;
  }

  async function refreshRate() {
    const sb = getClient();
    const { data, error } = await sb
      .from("settings")
      .select("value")
      .eq("key", "usd_ngn_rate")
      .maybeSingle();

    if (!error && data && Number(data.value) > 0) {
      cachedRate = Number(data.value);
      localStorage.setItem(RATE_KEY, String(cachedRate));
    }
  }

  async function refreshOrders() {
    const sb = getClient();
    const { data, error } = await sb
      .from("orders")
      .select("*")
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Failed to load orders:", error);
      return cachedOrders;
    }

    cachedOrders = (data || []).map(fromDbOrder);
    return cachedOrders;
  }

  async function init() {
    const users = readJSON(USERS_KEY, []);
    if (!users.some((u) => u.email === "admin@swagstore.local")) {
      const adminHash = await hashPassword("admin123");
      users.push({
        id: "admin-001",
        fullName: "Store Admin",
        email: "admin@swagstore.local",
        phone: "+234 800 000 0001",
        role: "admin",
        address: "1 Atelier Way, Lagos",
        payment: { cardHolder: "Store Admin", cardNumber: "", expiry: "" },
        passwordHash: adminHash,
        createdAt: new Date().toISOString(),
      });
      writeJSON(USERS_KEY, users);
    }

    await Promise.all([refreshRate(), refreshProducts(), refreshOrders()]);
  }

  async function signup({ fullName, email, phone, password }) {
    const users = readJSON(USERS_KEY, []);
    const cleanEmail = email.trim().toLowerCase();
    const cleanPhone = phone.trim();

    if (users.some((u) => u.email === cleanEmail)) {
      return { ok: false, error: "An account with this email already exists." };
    }
    if (users.some((u) => u.phone === cleanPhone)) {
      return { ok: false, error: "An account with this phone number already exists." };
    }

    const passwordHash = await hashPassword(password);
    const newUser = {
      id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
      fullName: fullName.trim(),
      email: cleanEmail,
      phone: cleanPhone,
      role: "customer",
      address: "",
      payment: { cardHolder: "", cardNumber: "", expiry: "" },
      passwordHash,
      createdAt: new Date().toISOString(),
    };

    users.push(newUser);
    writeJSON(USERS_KEY, users);
    return { ok: true, user: sanitizeUser(newUser) };
  }

  async function login({ email, password }) {
    const users = readJSON(USERS_KEY, []);
    const cleanEmail = email.trim().toLowerCase();
    const user = users.find((u) => u.email === cleanEmail);

    if (!user) return { ok: false, error: "No account found with that email." };

    const passwordHash = await hashPassword(password);
    if (user.passwordHash !== passwordHash) {
      return { ok: false, error: "Incorrect password." };
    }

    const safeUser = sanitizeUser(user);
    writeJSON(SESSION_KEY, safeUser);
    return { ok: true, user: safeUser };
  }

  function getCurrentUser() {
    return readJSON(SESSION_KEY, null);
  }

  function logout() {
    localStorage.removeItem(SESSION_KEY);
  }

  function updateProfile(userId, { fullName, phone, address, payment }) {
    const users = readJSON(USERS_KEY, []);
    const idx = users.findIndex((u) => u.id === userId);
    if (idx === -1) return { ok: false, error: "User not found." };

    users[idx] = {
      ...users[idx],
      fullName: fullName.trim(),
      phone: phone.trim(),
      address: address.trim(),
      payment: {
        cardHolder: (payment?.cardHolder || "").trim(),
        cardNumber: (payment?.cardNumber || "").trim(),
        expiry: (payment?.expiry || "").trim(),
      },
    };

    writeJSON(USERS_KEY, users);
    const safeUser = sanitizeUser(users[idx]);
    writeJSON(SESSION_KEY, safeUser);
    return { ok: true, user: safeUser };
  }

  function getProducts() {
    return cachedProducts.map(normalizeProduct);
  }

  function getProductById(id) {
    return getProducts().find((p) => p.id === id) || null;
  }

  function requireAdmin() {
    const current = getCurrentUser();
    return current && current.role === "admin";
  }

  async function addProduct({ name, category, price, image, description, sizes, inStock, stock }) {
    if (!requireAdmin()) return { ok: false, error: "Admin access required." };

    const cleanStock = Math.max(0, Math.floor(Number(stock) || 0));
    const newItem = normalizeProduct({
      id: "prod-" + Date.now(),
      name: name.trim(),
      category: category.trim(),
      price: Number(price),
      inStock: typeof inStock === "boolean" ? inStock : cleanStock > 0,
      stock: cleanStock,
      image: image.trim(),
      description: description.trim(),
      sizes: Array.isArray(sizes)
        ? sizes
        : sizes.split(",").map((s) => s.trim()).filter(Boolean),
    });

    const sb = getClient();
    const { error } = await sb.from("products").insert(toDbProduct(newItem));
    if (error) return { ok: false, error: error.message };

    await refreshProducts();
    return { ok: true, product: newItem };
  }

  async function updateProduct(id, updates) {
    if (!requireAdmin()) return { ok: false, error: "Admin access required." };

    const existing = getProductById(id);
    if (!existing) return { ok: false, error: "Listing not found." };

    const cleanStock =
      updates.stock !== undefined
        ? Math.max(0, Math.floor(Number(updates.stock) || 0))
        : existing.stock;
    const cleanInStock =
      typeof updates.inStock === "boolean" ? updates.inStock : existing.inStock;

    const updatedItem = normalizeProduct({
      ...existing,
      name: updates.name !== undefined ? updates.name.trim() : existing.name,
      category: updates.category !== undefined ? updates.category.trim() : existing.category,
      price: updates.price !== undefined ? Math.max(0, Number(updates.price)) : existing.price,
      inStock: cleanInStock,
      stock: cleanStock,
      image: updates.image !== undefined ? updates.image.trim() : existing.image,
      description:
        updates.description !== undefined ? updates.description.trim() : existing.description,
      sizes:
        updates.sizes !== undefined
          ? Array.isArray(updates.sizes)
            ? updates.sizes
            : updates.sizes.split(",").map((s) => s.trim()).filter(Boolean)
          : existing.sizes,
    });

    const sb = getClient();
    const { error } = await sb
      .from("products")
      .update(toDbProduct(updatedItem))
      .eq("id", id);

    if (error) return { ok: false, error: error.message };

    await refreshProducts();
    return { ok: true, product: updatedItem };
  }

  async function quickUpdateProduct(id, { price, inStock, stock }) {
    if (!requireAdmin()) return { ok: false, error: "Admin access required." };
    const cleanPrice = Number(price);
    if (!Number.isFinite(cleanPrice) || cleanPrice < 0) {
      return { ok: false, error: "Price must be a valid non-negative number." };
    }
    const cleanStock = Math.max(0, Math.floor(Number(stock) || 0));
    return updateProduct(id, {
      price: cleanPrice,
      inStock: Boolean(inStock),
      stock: cleanStock,
    });
  }

  async function deleteProduct(id) {
    if (!requireAdmin()) return { ok: false, error: "Admin access required." };

    const sb = getClient();
    const { error } = await sb.from("products").delete().eq("id", id);
    if (error) return { ok: false, error: error.message };

    await refreshProducts();
    return { ok: true };
  }

  function getCart() {
    return readJSON(CART_KEY, []);
  }

  function addToCart(product, size, qty = 1) {
    const liveProduct = getProductById(product.id);
    if (!liveProduct || !liveProduct.inStock || liveProduct.stock <= 0) {
      return { ok: false, error: "This item is currently out of stock." };
    }

    const cart = getCart();
    const existingQtyForProduct = cart
      .filter((item) => item.productId === liveProduct.id)
      .reduce((sum, item) => sum + item.qty, 0);

    if (existingQtyForProduct + qty > liveProduct.stock) {
      return {
        ok: false,
        error: `Only ${liveProduct.stock} unit(s) of "${liveProduct.name}" available.`,
      };
    }

    const existing = cart.find(
      (item) => item.productId === liveProduct.id && item.size === size
    );

    if (existing) {
      existing.qty += qty;
    } else {
      cart.push({
        productId: liveProduct.id,
        name: liveProduct.name,
        category: liveProduct.category,
        price: liveProduct.price,
        image: liveProduct.image,
        size,
        qty,
      });
    }

    writeJSON(CART_KEY, cart);
    return { ok: true, cart };
  }

  function updateCartQty(productId, size, delta) {
    const cart = getCart();
    const idx = cart.findIndex(
      (item) => item.productId === productId && item.size === size
    );
    if (idx === -1) return { ok: false, error: "Item not found in cart.", cart };

    if (delta > 0) {
      const liveProduct = getProductById(productId);
      if (!liveProduct || !liveProduct.inStock) {
        return { ok: false, error: "This item is currently unavailable.", cart };
      }
      const totalInCart = cart
        .filter((item) => item.productId === productId)
        .reduce((sum, item) => sum + item.qty, 0);
      if (totalInCart + delta > liveProduct.stock) {
        return {
          ok: false,
          error: `Only ${liveProduct.stock} unit(s) in stock.`,
          cart,
        };
      }
    }

    cart[idx].qty += delta;
    if (cart[idx].qty <= 0) {
      cart.splice(idx, 1);
    }

    writeJSON(CART_KEY, cart);
    return { ok: true, cart };
  }

  function removeFromCart(productId, size) {
    const cart = getCart().filter(
      (item) => !(item.productId === productId && item.size === size)
    );
    writeJSON(CART_KEY, cart);
    return cart;
  }

  function clearCart() {
    localStorage.removeItem(CART_KEY);
    return [];
  }

  function getCartCount() {
    return getCart().reduce((sum, item) => sum + item.qty, 0);
  }

  async function createOrder(user, cartItems, paymentMeta = {}) {
    if (!user) return { ok: false, error: "Please log in to place an order." };
    if (!cartItems || cartItems.length === 0) {
      return { ok: false, error: "Your cart is empty." };
    }

    await refreshProducts();
    const products = getProducts();
    const neededById = {};
    for (const item of cartItems) {
      neededById[item.productId] = (neededById[item.productId] || 0) + item.qty;
    }

    for (const [prodId, neededQty] of Object.entries(neededById)) {
      const prod = products.find((p) => p.id === prodId);
      if (!prod || !prod.inStock || prod.stock < neededQty) {
        return {
          ok: false,
          error: `Not enough stock for "${prod ? prod.name : prodId}". Available: ${prod ? prod.stock : 0}.`,
        };
      }
    }

    const sb = getClient();

    for (const [prodId, neededQty] of Object.entries(neededById)) {
      const prod = products.find((p) => p.id === prodId);
      const newStock = Math.max(0, prod.stock - neededQty);
      const newInStock = newStock > 0 ? prod.inStock : false;
      const { error: stockErr } = await sb
        .from("products")
        .update({ stock: newStock, in_stock: newInStock })
        .eq("id", prodId);
      if (stockErr) {
        return { ok: false, error: stockErr.message };
      }
    }

    const subtotalUsd = Number(
      cartItems.reduce((sum, item) => sum + item.price * item.qty, 0).toFixed(2)
    );
    const taxAndFeesUsd = Number((subtotalUsd * TAX_AND_FEE_RATE).toFixed(2));
    const totalUsd = Number((subtotalUsd + taxAndFeesUsd).toFixed(2));

    const currency = paymentMeta.currency || getCurrency();
    const totalConverted = convertFromUsd(totalUsd, currency);

    const newOrder = {
      id: "ORD-" + Date.now().toString().slice(-6),
      userId: user.id,
      userName: user.fullName,
      userEmail: user.email,
      items: cartItems.map((item) => ({ ...item })),
      subtotal: subtotalUsd,
      taxAndFees: taxAndFeesUsd,
      taxAndFeeRate: TAX_AND_FEE_RATE,
      total: totalUsd,
      currency,
      totalConverted,
      paymentMethod: paymentMeta.paymentMethod || "Demo",
      paymentReference: paymentMeta.paymentReference || "",
      status: paymentMeta.status || "Awaiting Confirmation",
      createdAt: new Date().toISOString(),
    };

    const { error: orderErr } = await sb.from("orders").insert(toDbOrder(newOrder));
    if (orderErr) {
      return { ok: false, error: orderErr.message };
    }

    clearCart();
    await Promise.all([refreshProducts(), refreshOrders()]);
    return { ok: true, order: newOrder };
  }

  async function getOrdersByUser(userId) {
    const sb = getClient();
    const { data, error } = await sb
      .from("orders")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (!error && Array.isArray(data)) {
      return data.map(fromDbOrder);
    }
    return cachedOrders.filter((order) => order.userId === userId);
  }

  async function getAllOrders() {
    if (!requireAdmin()) return [];
    await refreshOrders();
    return cachedOrders;
  }

  async function updateOrderStatus(orderId, status) {
    if (!requireAdmin()) return { ok: false, error: "Admin access required." };

    const sb = getClient();
    const { error } = await sb
      .from("orders")
      .update({ status })
      .eq("id", orderId);

    if (error) return { ok: false, error: error.message };

    await refreshOrders();
    const updated = cachedOrders.find((o) => o.id === orderId) || { id: orderId, status };
    return { ok: true, order: updated };
  }

  return {
    init,
    refreshProducts,
    refreshOrders,
    getCurrency,
    setCurrency,
    getUsdToNgnRate,
    setUsdToNgnRate,
    getTaxAndFeeRate,
    convertFromUsd,
    formatMoney,
    signup,
    login,
    getCurrentUser,
    logout,
    updateProfile,
    getProducts,
    getProductById,
    addProduct,
    updateProduct,
    quickUpdateProduct,
    deleteProduct,
    getCart,
    addToCart,
    updateCartQty,
    removeFromCart,
    clearCart,
    getCartCount,
    createOrder,
    getOrdersByUser,
    getAllOrders,
    updateOrderStatus,
  };
})();