/*
 * Daftari - Cloudflare Workers + D1 + Wevlix OTP + Admin Panel
 */
const SESSION_DAYS = 7;
const CODE_MINUTES = 10;
const RESET_MINUTES = 30;
const PASSWORD_ITERATIONS = 100000;

// ===== Admin phones (يقدروا يشوفون كل المتاجر) =====
const ADMIN_PHONES = [
  "07852135013",
  "9647852135013"
];

function isAdminPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  return ADMIN_PHONES.some(p => p.replace(/\D/g, "") === digits);
}

// ===== Subscription config =====
const TRIAL_DAYS = 7;
const SUBSCRIPTION_DAYS = 30;
const SUBSCRIPTION_PRICE = 10000;

const PAYMENT_INFO = {
  method: "زين كاش",
  accountNumber: "07812684562",
  accountName: "FADIL ABBUD"
};

const corsHeaders = {
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Credentials": "true"
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method.toUpperCase();

    if (method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...corsHeaders,
          "Access-Control-Allow-Origin": request.headers.get("Origin") || url.origin,
          "Vary": "Origin"
        }
      });
    }

    try {
      if (!env.DB) {
        return json({ success: false, error: "قاعدة البيانات DB غير مربوطة." }, 500, request);
      }

      if (method === "GET" && path === "/api/health") {
        return json({ success: true, status: "ok", service: "daftari" }, 200, request);
      }

      if (method === "POST" && path === "/api/auth/register") return await register(request, env);
      if (method === "POST" && path === "/api/auth/verify-email") return await verifyEmail(request, env);
      if (method === "POST" && path === "/api/auth/resend-code") return await resendCode(request, env);
      if (method === "POST" && path === "/api/auth/login") return await login(request, env);
      if (method === "POST" && path === "/api/auth/logout") return await logout(request, env);
      if (method === "POST" && path === "/api/auth/forgot-password") return await forgotPassword(request, env);
      if (method === "POST" && path === "/api/auth/reset-password") return await resetPassword(request, env);
      if (method === "GET" && path === "/api/auth/me") return await authMe(request, env);

      if (method === "GET" && path === "/api/profile/me") return await getProfile(request, env);
      if (method === "POST" && path === "/api/profile/update") return await updateProfile(request, env);
      if (method === "POST" && path === "/api/profile/request-phone-change") return await requestPhoneChange(request, env);
      if (method === "POST" && path === "/api/profile/confirm-phone-change") return await confirmPhoneChange(request, env);

      // ===== Admin =====
      if (method === "GET" && path === "/api/admin/stores") return await adminListStores(request, env);
      const adminStoreMatch = path.match(/^\/api\/admin\/stores\/([^/]+)$/);
      if (method === "GET" && adminStoreMatch) return await adminGetStore(request, env, adminStoreMatch[1]);

// ===== Subscription =====
if (method === "GET" && path === "/api/subscription/status") return await getSubscriptionStatus(request, env);
if (method === "POST" && path === "/api/subscription/submit-deposit") return await submitDeposit(request, env);
      
      // ===== Admin: Subscription Requests =====
      if (method === "GET" && path === "/api/admin/subscription-requests") return await adminListSubscriptionRequests(request, env);
      const approveMatch = path.match(/^\/api\/admin\/subscription-requests\/([^/]+)\/approve$/);
      if (method === "POST" && approveMatch) return await adminApproveRequest(request, env, approveMatch[1]);
      const rejectMatch = path.match(/^\/api\/admin\/subscription-requests\/([^/]+)\/reject$/);
      if (method === "POST" && rejectMatch) return await adminRejectRequest(request, env, rejectMatch[1]);
      if (method === "GET" && path === "/api/customers") {
        const session = await requireSession(request, env);
        if (session.error) return session.error;
        return await listCustomers(request, env, session.user);
      }

      if (method === "POST" && path === "/api/customers") {
        const session = await requireActiveSubscription(request, env);
        if (session.error) return session.error;
        return await createCustomer(request, env, session.user);
      }

      const paymentMatch = path.match(/^\/api\/customers\/([^/]+)\/payments$/);
      if (method === "POST" && paymentMatch) {
        const session = await requireActiveSubscription(request, env);
        if (session.error) return session.error;
        return await addPayment(request, env, session.user, paymentMatch[1]);
      }

      const customerMatch = path.match(/^\/api\/customers\/([^/]+)$/);
      if (method === "GET" && customerMatch) {
        const session = await requireSession(request, env);
        if (session.error) return session.error;
        return await getCustomerDetails(request, env, session.user, customerMatch[1]);
      }

      if (path.startsWith("/api/")) {
        return json({ success: false, error: "المسار المطلوب غير موجود." }, 404, request);
      }

      return env.ASSETS.fetch(request);

    } catch (error) {
      console.error("Daftari Worker error:", error);
      return json({ success: false, error: error.message || "حدث خطأ داخلي في الخادم." }, 500, request);
    }
  }
};

// ==========================================
// COMMON HELPERS
// ==========================================

function json(data, status = 200, request = null, extraHeaders = {}) {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");

  if (request) {
    const origin = request.headers.get("Origin");
    if (origin) {
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Access-Control-Allow-Credentials", "true");
      headers.set("Vary", "Origin");
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

function cookieOptions(request, maxAge) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function clearCookieHeader(request) {
  return `daftari_session=; ${cookieOptions(request, 0)}`;
}

async function readBody(request) {
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return { error: "صيغة البيانات غير صحيحة (يجب أن تكون JSON)." };
    }
    return body;
  } catch {
    return { error: "تعذر قراءة البيانات، تأكد من إرسال JSON صالح." };
  }
}

function cleanText(value, maxLength = 200) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function formatPhoneE164(phone) {
  let digits = String(phone || "").replace(/\D/g, "");

  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0")) digits = "964" + digits.slice(1);

  if (!digits.startsWith("964") && digits.length === 10 && digits.startsWith("7")) {
    digits = "964" + digits;
  }

  return "+" + digits;
}

function toCents(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return NaN;

  const cents = Math.round(number * 100);
  if (!Number.isSafeInteger(cents)) return NaN;
  if (Math.abs(number * 100 - cents) > 0.000001) return NaN;

  return cents;
}

function fromCents(cents) {
  return Number((cents / 100).toFixed(2));
}

function validAmount(value, allowZero = false) {
  const cents = toCents(value);
  if (!Number.isSafeInteger(cents)) return false;
  return allowZero ? cents >= 0 : cents > 0;
}

function randomHex(bytes = 32) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return Array.from(data).map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function randomCode() {
  const data = new Uint32Array(1);
  crypto.getRandomValues(data);
  return String(data[0] % 1000000).padStart(6, "0");
}

async function sha256(value) {
  const data = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash)).map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function hashPassword(password) {
  const salt = randomHex(16);

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const saltBytes = new Uint8Array(
    salt.match(/.{2}/g).map(byte => parseInt(byte, 16))
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations: PASSWORD_ITERATIONS,
      hash: "SHA-256"
    },
    key,
    256
  );

  const hash = Array.from(new Uint8Array(bits))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");

  return `pbkdf2$${PASSWORD_ITERATIONS}$${salt}$${hash}`;
}

async function verifyPassword(password, stored) {
  try {
    if (typeof stored !== "string") return false;

    const parts = stored.split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;

    const iterations = Number(parts[1]);
    const salt = parts[2];
    const originalHash = parts[3];

    if (
      !Number.isInteger(iterations) ||
      iterations < 100000 ||
      iterations > 1000000 ||
      !/^[a-f0-9]{32}$/.test(salt) ||
      !/^[a-f0-9]{64}$/.test(originalHash)
    ) {
      return false;
    }

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );

    const bits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: new Uint8Array(
          salt.match(/.{2}/g).map(byte => parseInt(byte, 16))
        ),
        iterations,
        hash: "SHA-256"
      },
      key,
      256
    );

    const newHash = Array.from(new Uint8Array(bits))
      .map(byte => byte.toString(16).padStart(2, "0"))
      .join("");

    return newHash === originalHash;
  } catch {
    return false;
  }
}

function expiration(minutes) {
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

function isExpired(value) {
  return !value || Date.parse(value) <= Date.now();
}

function getCookie(request, name) {
  const cookieHeader = request.headers.get("Cookie") || "";

  for (const cookie of cookieHeader.split(";")) {
    const separator = cookie.indexOf("=");
    if (separator === -1) continue;

    const key = cookie.slice(0, separator).trim();
    const value = cookie.slice(separator + 1).trim();

    if (key === name) {
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }

  return null;
}

// ==========================================
// WEVLIX OTP INTEGRATION
// ==========================================

async function sendWevlixOtp(env, phone) {
  if (!env.WEVLIX_API_KEY) {
    throw new Error("إعدادات Wevlix غير موجودة (WEVLIX_API_KEY).");
  }

  const baseUrl = (env.WEVLIX_BASE_URL || "https://api.wevlix.com").replace(/\/+$/, "");

  const response = await fetch(`${baseUrl}/v1/otp/send`, {
    method: "POST",
    headers: {
      "X-API-Key": env.WEVLIX_API_KEY,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      to: formatPhoneE164(phone),
      clientMessageId: `daftari-${randomHex(6)}`,
      locale: "ar"
    })
  });

  const data = (await response.json().catch(() => ({}))) || {};

  if (!response.ok) {
    console.error("Wevlix send error:", data);
    throw new Error(
      data.message ||
      data.error ||
      "فشل إرسال رمز التحقق عبر واتساب."
    );
  }

  const messageId =
    data.messageId ||
    data.message_id ||
    data.id ||
    (data.data &&
      (data.data.messageId || data.data.message_id || data.data.id));

  if (!messageId) {
    console.error("Wevlix missing messageId:", data);
    throw new Error("لم يتم استلام معرف الرسالة من Wevlix.");
  }

  return String(messageId);
}

async function verifyWevlixOtp(env, messageId, code) {
  if (!env.WEVLIX_API_KEY) {
    throw new Error("إعدادات Wevlix غير موجودة (WEVLIX_API_KEY).");
  }

  const baseUrl = (env.WEVLIX_BASE_URL || "https://api.wevlix.com").replace(/\/+$/, "");

  const response = await fetch(`${baseUrl}/v1/otp/verify`, {
    method: "POST",
    headers: {
      "X-API-Key": env.WEVLIX_API_KEY,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      messageId: String(messageId),
      code: String(code)
    })
  });

  const data = (await response.json().catch(() => ({}))) || {};

  if (!response.ok) {
    console.error("Wevlix verify error:", data);
    return {
      valid: false,
      error: data.message || data.error || "رمز التحقق غير صحيح أو منتهي الصلاحية."
    };
  }

  const explicitFalse =
    data.verified === false ||
    data.valid === false ||
    data.success === false ||
    data.ok === false ||
    (data.data &&
      (data.data.verified === false || data.data.valid === false)) ||
    data.status === "invalid" ||
    data.status === "failed" ||
    data.status === "expired";

  if (explicitFalse) {
    return {
      valid: false,
      error: data.message || data.error || "رمز التحقق غير صحيح."
    };
  }

  return { valid: true };
}

async function createOtpCode(env, user) {
  const messageId = await sendWevlixOtp(env, user.phone);
  const expiresAt = expiration(CODE_MINUTES);

  await env.DB.prepare(`
    INSERT INTO email_codes (user_id, code_hash, expires_at)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      code_hash = excluded.code_hash,
      expires_at = excluded.expires_at
  `).bind(user.id, messageId, expiresAt).run();

  return messageId;
}

// ==========================================
// SESSIONS
// ==========================================

async function createSession(request, env, user) {
  const token = randomHex(32);
  const tokenHash = await sha256(token);
  const expiresAt = expiration(SESSION_DAYS * 24 * 60);

  await env.DB.prepare(`
    INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES (?, ?, ?)
  `).bind(tokenHash, user.id, expiresAt).run();

  return json(
    {
      success: true,
      message: "تم تسجيل الدخول بنجاح",
      user: {
        id: user.id,
        ownerName: user.owner_name,
        fatherName: user.father_name,
        shopName: user.shop_name,
        shopAddress: user.shop_address,
        phone: user.phone,
        isAdmin: isAdminPhone(user.phone)
      }
    },
    200,
    request,
    {
      "Set-Cookie": `daftari_session=${token}; ${cookieOptions(request, SESSION_DAYS * 24 * 60 * 60)}`
    }
  );
}

async function requireSession(request, env) {
  const token = getCookie(request, "daftari_session");

  if (!token) {
    return { error: json({ success: false, error: "يرجى تسجيل الدخول." }, 401, request) };
  }

  const tokenHash = await sha256(token);

  const result = await env.DB.prepare(`
    SELECT
      s.token_hash, s.expires_at, u.id, u.owner_name, u.father_name,
      u.shop_name, u.shop_address, u.phone, u.email_verified
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
    LIMIT 1
  `).bind(tokenHash).first();

  if (!result) {
    return { error: json({ success: false, error: "الجلسة غير صالحة، يرجى تسجيل الدخول." }, 401, request) };
  }

  if (isExpired(result.expires_at)) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return { error: json({ success: false, error: "انتهت الجلسة، يرجى تسجيل الدخول مجدداً." }, 401, request) };
  }

  if (Number(result.email_verified) !== 1) {
    return { error: json({ success: false, error: "يرجى تأكيد رقم الهاتف أولاً." }, 403, request) };
  }

  return {
    user: {
      id: result.id,
      ownerName: result.owner_name,
      fatherName: result.father_name,
      shopName: result.shop_name,
      shopAddress: result.shop_address,
      phone: result.phone,
      isAdmin: isAdminPhone(result.phone)
    }
  };
}

// ==========================================
// AUTH - ME
// ==========================================

async function authMe(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;
  return json({ success: true, user: session.user }, 200, request);
}

// ==========================================
// AUTH - REGISTER (Phone Only)
// ==========================================

async function register(request, env) {
  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const ownerName = cleanText(body.ownerName, 100);
  const fatherName = cleanText(body.fatherName, 100);
  const shopName = cleanText(body.shopName, 150);
  const shopAddress = cleanText(body.shopAddress, 250);
  const phone = cleanText(body.phone, 20);
  const password = String(body.password || "");

  if (!ownerName || !fatherName || !shopName || !shopAddress || !phone || !password) {
    return json({ success: false, error: "يرجى ملء جميع الحقول المطلوبة." }, 400, request);
  }

  if (password.length < 6 || password.length > 128) {
    return json({ success: false, error: "كلمة المرور يجب أن تكون من 6 إلى 128 حرفاً." }, 400, request);
  }

  const existingPhone = await env.DB.prepare(
    "SELECT id FROM users WHERE phone = ? LIMIT 1"
  ).bind(phone).first();

  if (existingPhone) {
    return json({ success: false, error: "رقم الهاتف مسجل مسبقاً." }, 409, request);
  }

  const userId = randomHex(16);
  const passwordHash = await hashPassword(password);
  const dummyEmail = `${userId}@daftari.local`;

  await env.DB.prepare(`
    INSERT INTO users (
      id, owner_name, father_name, shop_name, shop_address,
      email, phone, password_hash, email_verified, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).bind(
    userId,
    ownerName,
    fatherName,
    shopName,
    shopAddress,
    dummyEmail,
    phone,
    passwordHash,
    new Date().toISOString()
  ).run();

  const user = { id: userId, phone };

  try {
    await createOtpCode(env, user);
  } catch (error) {
    console.error("Registration WhatsApp error:", error);
    return json({
      success: false,
      error: error.message || "تم إنشاء الحساب، لكن تعذر إرسال رمز التحقق. حاول إعادة إرسال الرمز."
    }, 500, request);
  }

  return json({
    success: true,
    message: "تم إنشاء الحساب. أرسلنا رمز التحقق إلى واتساب.",
    userId
  }, 201, request);
}

// ==========================================
// AUTH - VERIFY PHONE
// ==========================================

async function verifyEmail(request, env) {
  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const phone = cleanText(body.phone, 20);
  const code = String(body.code || "").trim();

  if (!phone || !/^\d{6}$/.test(code)) {
    return json({ success: false, error: "رقم الهاتف أو رمز التأكيد غير صحيح." }, 400, request);
  }

  const user = await env.DB.prepare(
    "SELECT id, phone, email_verified FROM users WHERE phone = ? LIMIT 1"
  ).bind(phone).first();

  if (!user) {
    return json({ success: false, error: "الحساب غير موجود." }, 404, request);
  }

  if (Number(user.email_verified) === 1) {
    return json({ success: true, message: "الحساب مؤكد مسبقاً." }, 200, request);
  }

  const savedCode = await env.DB.prepare(
    "SELECT code_hash, expires_at FROM email_codes WHERE user_id = ? LIMIT 1"
  ).bind(user.id).first();

  if (!savedCode || isExpired(savedCode.expires_at)) {
    return json({ success: false, error: "انتهت صلاحية الرمز. اطلب رمزاً جديداً." }, 400, request);
  }

  try {
    const result = await verifyWevlixOtp(env, savedCode.code_hash, code);

    if (!result.valid) {
      return json({
        success: false,
        error: result.error || "رمز التأكيد غير صحيح."
      }, 400, request);
    }
  } catch (error) {
    console.error("Verify Wevlix error:", error);
    return json({
      success: false,
      error: error.message || "تعذر التحقق من الرمز."
    }, 500, request);
  }

  await env.DB.batch([
    env.DB.prepare("UPDATE users SET email_verified = 1 WHERE id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM email_codes WHERE user_id = ?").bind(user.id)
  ]);

  return json({ success: true, message: "تم تأكيد الحساب بنجاح." }, 200, request);
}

// ==========================================
// AUTH - RESEND CODE
// ==========================================

async function resendCode(request, env) {
  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const phone = cleanText(body.phone, 20);

  if (!phone) {
    return json({ success: false, error: "يرجى إدخال رقم هاتف صحيح." }, 400, request);
  }

  const user = await env.DB.prepare(
    "SELECT id, phone, email_verified FROM users WHERE phone = ? LIMIT 1"
  ).bind(phone).first();

  if (!user) {
    return json({ success: false, error: "الحساب غير موجود." }, 404, request);
  }

  if (Number(user.email_verified) === 1) {
    return json({ success: true, message: "الحساب مؤكد مسبقاً." }, 200, request);
  }

  try {
    await createOtpCode(env, user);
  } catch (error) {
    console.error("Resend code error:", error);
    return json({
      success: false,
      error: error.message || "تعذر إرسال رمز التحقق. حاول مرة أخرى."
    }, 500, request);
  }

  return json({ success: true, message: "تم إرسال رمز تأكيد جديد إلى واتساب." }, 200, request);
}

// ==========================================
// AUTH - LOGIN (Phone Only)
// ==========================================

async function login(request, env) {
  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const phone = cleanText(body.phone, 20);
  const password = String(body.password || "");

  if (!phone || !password) {
    return json({ success: false, error: "يرجى إدخال رقم الهاتف وكلمة المرور." }, 400, request);
  }

  const user = await env.DB.prepare(`
    SELECT id, owner_name, father_name, shop_name, shop_address,
           phone, password_hash, email_verified
    FROM users
    WHERE phone = ?
    LIMIT 1
  `).bind(phone).first();

  if (!user) {
    return json({ success: false, error: "رقم الهاتف أو كلمة المرور غير صحيحة." }, 401, request);
  }

  const passwordValid = await verifyPassword(password, user.password_hash);

  if (!passwordValid) {
    return json({ success: false, error: "رقم الهاتف أو كلمة المرور غير صحيحة." }, 401, request);
  }

  if (Number(user.email_verified) !== 1) {
    return json({
      success: false,
      error: "يرجى تأكيد رقم الهاتف قبل تسجيل الدخول.",
      needsVerification: true
    }, 403, request);
  }

  return await createSession(request, env, user);
}

// ==========================================
// AUTH - LOGOUT
// ==========================================

async function logout(request, env) {
  const token = getCookie(request, "daftari_session");

  if (token) {
    const tokenHash = await sha256(token);
    await env.DB.prepare(
      "DELETE FROM sessions WHERE token_hash = ?"
    ).bind(tokenHash).run();
  }

  return json(
    { success: true, message: "تم تسجيل الخروج." },
    200,
    request,
    { "Set-Cookie": clearCookieHeader(request) }
  );
}

// ==========================================
// PASSWORD RESET - FORGOT PASSWORD (Phone Only)
// ==========================================

async function forgotPassword(request, env) {
  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const phone = cleanText(body.phone, 20);

  if (!phone) {
    return json({ success: false, error: "يرجى إدخال رقم هاتف صحيح." }, 400, request);
  }

  const genericMessage =
    "إذا كان الرقم مسجلاً، فستصلك رسالة واتساب تحتوي على رمز الاستعادة.";

  const user = await env.DB.prepare(
    "SELECT id, phone FROM users WHERE phone = ? LIMIT 1"
  ).bind(phone).first();

  if (!user) {
    return json({ success: true, message: genericMessage }, 200, request);
  }

  try {
    await createOtpCode(env, user);
  } catch (error) {
    console.error("Password reset WhatsApp error:", error);
    return json({
      success: false,
      error: error.message || "تعذر إرسال رسالة الاستعادة. حاول مرة أخرى."
    }, 500, request);
  }

  return json({ success: true, message: genericMessage }, 200, request);
}

// ==========================================
// PASSWORD RESET - RESET PASSWORD (Phone + Code)
// ==========================================

async function resetPassword(request, env) {
  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const phone = cleanText(body.phone, 20);
  const code = String(body.code || "").trim();
  const password = String(body.password || "");

  if (!phone || !/^\d{6}$/.test(code)) {
    return json({ success: false, error: "رقم الهاتف أو رمز التحقق غير صحيح." }, 400, request);
  }

  if (password.length < 6 || password.length > 128) {
    return json({ success: false, error: "كلمة المرور يجب أن تكون من 6 إلى 128 حرفاً." }, 400, request);
  }

  const user = await env.DB.prepare(
    "SELECT id FROM users WHERE phone = ? LIMIT 1"
  ).bind(phone).first();

  if (!user) {
    return json({ success: false, error: "الحساب غير موجود." }, 404, request);
  }

  const savedCode = await env.DB.prepare(
    "SELECT code_hash, expires_at FROM email_codes WHERE user_id = ? LIMIT 1"
  ).bind(user.id).first();

  if (!savedCode || isExpired(savedCode.expires_at)) {
    return json({ success: false, error: "انتهت صلاحية الرمز. اطلب رمزاً جديداً." }, 400, request);
  }

  try {
    const result = await verifyWevlixOtp(env, savedCode.code_hash, code);

    if (!result.valid) {
      return json({
        success: false,
        error: result.error || "رمز التحقق غير صحيح."
      }, 400, request);
    }
  } catch (error) {
    console.error("Reset verify error:", error);
    return json({
      success: false,
      error: error.message || "تعذر التحقق من الرمز."
    }, 500, request);
  }

  const passwordHash = await hashPassword(password);

  await env.DB.batch([
    env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(passwordHash, user.id),
    env.DB.prepare("DELETE FROM email_codes WHERE user_id = ?").bind(user.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id)
  ]);

  return json({
    success: true,
    message: "تم تغيير كلمة المرور بنجاح. يمكنك تسجيل الدخول الآن."
  }, 200, request);
}

// ==========================================
// CUSTOMERS - CREATE CUSTOMER
// ==========================================

async function createCustomer(request, env, user) {
  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const name = cleanText(body.name, 150);
  const phone = cleanText(body.phone, 30);
  const address = cleanText(body.address, 250);
  const purchaseName = cleanText(body.purchaseName, 200);

  const total = Number(body.total);
  const paid = Number(body.paid ?? 0);
  const monthly = Number(body.monthly ?? 0);

  if (!name || !purchaseName) {
    return json({ success: false, error: "يرجى إدخال اسم الزبون واسم المادة." }, 400, request);
  }

  if (
    !validAmount(total) ||
    !validAmount(paid, true) ||
    !validAmount(monthly, true) ||
    toCents(paid) > toCents(total)
  ) {
    return json({ success: false, error: "المبالغ المدخلة غير صحيحة." }, 400, request);
  }

  const totalValue = fromCents(toCents(total));
  const paidValue = fromCents(toCents(paid));
  const monthlyValue = fromCents(toCents(monthly));

  const customerId = randomHex(16);
  const now = new Date().toISOString();

  const statements = [
    env.DB.prepare(`
      INSERT INTO customers (
        id, user_id, name, phone, address, purchase_name,
        total, paid, monthly, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      customerId,
      user.id,
      name,
      phone,
      address,
      purchaseName,
      totalValue,
      paidValue,
      monthlyValue,
      now
    ),

    env.DB.prepare(`
      INSERT INTO payment_history (
        id, customer_id, user_id, description, amount, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?)
    `).bind(
      randomHex(16),
      customerId,
      user.id,
      "قيمة الشراء",
      totalValue,
      now
    )
  ];

  if (paidValue > 0) {
    statements.push(
      env.DB.prepare(`
        INSERT INTO payment_history (
          id, customer_id, user_id, description, amount, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?)
      `).bind(
        randomHex(16),
        customerId,
        user.id,
        "الدفعة الأولى",
        -paidValue,
        now
      )
    );
  }

  await env.DB.batch(statements);

  return json({
    success: true,
    message: "تمت إضافة الزبون بنجاح.",
    customerId
  }, 201, request);
}

// ==========================================
// CUSTOMERS - LIST CUSTOMERS
// ==========================================

async function listCustomers(request, env, user) {
  const result = await env.DB.prepare(`
    SELECT
      id, name, phone, address, purchase_name,
      total, paid, monthly, created_at
    FROM customers
    WHERE user_id = ?
    ORDER BY created_at DESC
  `).bind(user.id).all();

  const customers = (result.results || []).map(customer => ({
    ...customer,
    total: Number(customer.total),
    paid: Number(customer.paid),
    monthly: Number(customer.monthly),
    remaining: fromCents(
      toCents(customer.total) - toCents(customer.paid)
    )
  }));

  return json({ success: true, customers }, 200, request);
}

// ==========================================
// CUSTOMERS - GET CUSTOMER DETAILS
// ==========================================

async function getCustomerDetails(request, env, user, customerId) {
  const customer = await env.DB.prepare(`
    SELECT
      id, name, phone, address, purchase_name,
      total, paid, monthly, created_at
    FROM customers
    WHERE id = ? AND user_id = ?
    LIMIT 1
  `).bind(customerId, user.id).first();

  if (!customer) {
    return json({ success: false, error: "الزبون غير موجود." }, 404, request);
  }

  const historyResult = await env.DB.prepare(`
    SELECT id, description, amount, created_at
    FROM payment_history
    WHERE customer_id = ? AND user_id = ?
    ORDER BY created_at DESC
  `).bind(customerId, user.id).all();

  const history = (historyResult.results || []).map(payment => ({
    ...payment,
    amount: Number(payment.amount)
  }));

  const customerDetails = {
    ...customer,
    total: Number(customer.total),
    paid: Number(customer.paid),
    monthly: Number(customer.monthly),
    remaining: fromCents(
      toCents(customer.total) - toCents(customer.paid)
    )
  };

  return json({
    success: true,
    customer: customerDetails,
    history,
    payments: history
  }, 200, request);
}

// ==========================================
// CUSTOMERS - ADD PAYMENT
// ==========================================

async function addPayment(request, env, user, customerId) {
  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const amount = Number(body.amount);
  const description = cleanText(body.description, 200) || "دفعة جديدة";

  if (!validAmount(amount)) {
    return json({ success: false, error: "مبلغ الدفعة غير صحيح." }, 400, request);
  }

  const customer = await env.DB.prepare(`
    SELECT id, total, paid
    FROM customers
    WHERE id = ? AND user_id = ?
    LIMIT 1
  `).bind(customerId, user.id).first();

  if (!customer) {
    return json({ success: false, error: "الزبون غير موجود." }, 404, request);
  }

  const totalCents = toCents(customer.total);
  const currentPaidCents = toCents(customer.paid);
  const amountCents = toCents(amount);
  const remainingCents = totalCents - currentPaidCents;

  if (amountCents > remainingCents) {
    return json({ success: false, error: "مبلغ الدفعة أكبر من المبلغ المتبقي." }, 400, request);
  }

  const newPaid = fromCents(currentPaidCents + amountCents);
  const currentPaid = fromCents(currentPaidCents);
  const paymentAmount = fromCents(amountCents);
  const now = new Date().toISOString();

  const results = await env.DB.batch([
    env.DB.prepare(`
      UPDATE customers
      SET paid = ?
      WHERE id = ? AND user_id = ? AND paid = ?
    `).bind(newPaid, customerId, user.id, currentPaid),

    env.DB.prepare(`
      INSERT INTO payment_history (
        id, customer_id, user_id, description, amount, created_at
      )
      SELECT ?, ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM customers
        WHERE id = ? AND user_id = ? AND paid = ?
      )
    `).bind(
      randomHex(16),
      customerId,
      user.id,
      description,
      -paymentAmount,
      now,
      customerId,
      user.id,
      newPaid
    )
  ]);

  if (
    !results[0].meta ||
    results[0].meta.changes !== 1 ||
    !results[1].meta ||
    results[1].meta.changes !== 1
  ) {
    return json({
      success: false,
      error: "تعذر تسجيل الدفعة. حدّث الصفحة وحاول مرة أخرى."
    }, 409, request);
  }

  return json({
    success: true,
    message: "تم تسجيل الدفعة بنجاح.",
    paid: newPaid,
    remaining: fromCents(totalCents - toCents(newPaid))
  }, 200, request);
}

// ==========================================
// PROFILE ENDPOINTS
// ==========================================

async function getProfile(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;

  const user = await env.DB.prepare(`
    SELECT id, owner_name, father_name, shop_name, shop_address, phone, created_at
    FROM users
    WHERE id = ?
    LIMIT 1
  `).bind(session.user.id).first();

  if (!user) {
    return json({ success: false, error: "الحساب غير موجود." }, 404, request);
  }

  return json({
    success: true,
    profile: {
      id: user.id,
      ownerName: user.owner_name,
      fatherName: user.father_name,
      shopName: user.shop_name,
      shopAddress: user.shop_address,
      phone: user.phone,
      createdAt: user.created_at
    }
  }, 200, request);
}

async function updateProfile(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;

  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const ownerName = cleanText(body.ownerName, 100);
  const fatherName = cleanText(body.fatherName, 100);
  const shopName = cleanText(body.shopName, 150);
  const shopAddress = cleanText(body.shopAddress, 250);

  if (!ownerName || !fatherName || !shopName || !shopAddress) {
    return json({ success: false, error: "يرجى ملء جميع الحقول." }, 400, request);
  }

  await env.DB.prepare(`
    UPDATE users
    SET owner_name = ?, father_name = ?, shop_name = ?, shop_address = ?
    WHERE id = ?
  `).bind(ownerName, fatherName, shopName, shopAddress, session.user.id).run();

  return json({
    success: true,
    message: "تم حفظ التعديلات بنجاح.",
    profile: { ownerName, fatherName, shopName, shopAddress }
  }, 200, request);
}

async function requestPhoneChange(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;

  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const newPhone = cleanText(body.newPhone, 20);
  if (!newPhone) {
    return json({ success: false, error: "يرجى إدخال رقم الهاتف الجديد." }, 400, request);
  }

  const user = await env.DB.prepare(
    "SELECT id, phone FROM users WHERE id = ? LIMIT 1"
  ).bind(session.user.id).first();

  if (!user) {
    return json({ success: false, error: "الحساب غير موجود." }, 404, request);
  }

  if (user.phone === newPhone) {
    return json({ success: false, error: "الرقم الجديد مطابق للرقم الحالي." }, 400, request);
  }

  const existingPhone = await env.DB.prepare(
    "SELECT id FROM users WHERE phone = ? AND id != ? LIMIT 1"
  ).bind(newPhone, user.id).first();

  if (existingPhone) {
    return json({ success: false, error: "الرقم الجديد مستخدم من حساب آخر." }, 409, request);
  }

  try {
    const messageId = await sendWevlixOtp(env, user.phone);
    const expiresAt = expiration(CODE_MINUTES);
    const now = new Date().toISOString();

    await env.DB.prepare(`
      INSERT INTO phone_change_requests (user_id, new_phone, message_id, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        new_phone = excluded.new_phone,
        message_id = excluded.message_id,
        expires_at = excluded.expires_at,
        created_at = excluded.created_at
    `).bind(user.id, newPhone, messageId, expiresAt, now).run();

    return json({
      success: true,
      message: "أرسلنا رمز التحقق إلى رقم هاتفك الحالي عبر واتساب.",
      newPhone,
      expiresInMinutes: CODE_MINUTES
    }, 200, request);
  } catch (error) {
    console.error("Phone change OTP error:", error);
    return json({
      success: false,
      error: error.message || "تعذر إرسال رمز التحقق. حاول مرة أخرى."
    }, 500, request);
  }
}

async function confirmPhoneChange(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;

  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const code = String(body.code || "").trim();
  if (!/^\d{6}$/.test(code)) {
    return json({ success: false, error: "رمز التحقق يجب أن يكون 6 أرقام." }, 400, request);
  }

  const pendingReq = await env.DB.prepare(`
    SELECT new_phone, message_id, expires_at
    FROM phone_change_requests
    WHERE user_id = ?
    LIMIT 1
  `).bind(session.user.id).first();

  if (!pendingReq) {
    return json({ success: false, error: "لا يوجد طلب تغيير قيد الانتظار." }, 404, request);
  }

  if (isExpired(pendingReq.expires_at)) {
    await env.DB.prepare("DELETE FROM phone_change_requests WHERE user_id = ?").bind(session.user.id).run();
    return json({ success: false, error: "انتهت صلاحية الرمز. أعد إرسال طلب جديد." }, 400, request);
  }

  try {
    const result = await verifyWevlixOtp(env, pendingReq.message_id, code);
    if (!result.valid) {
      return json({ success: false, error: result.error || "رمز التحقق غير صحيح." }, 400, request);
    }
  } catch (error) {
    console.error("Phone change verify error:", error);
    return json({ success: false, error: error.message || "تعذر التحقق من الرمز." }, 500, request);
  }

  const conflict = await env.DB.prepare(
    "SELECT id FROM users WHERE phone = ? AND id != ? LIMIT 1"
  ).bind(pendingReq.new_phone, session.user.id).first();

  if (conflict) {
    await env.DB.prepare("DELETE FROM phone_change_requests WHERE user_id = ?").bind(session.user.id).run();
    return json({ success: false, error: "الرقم الجديد أصبح مستخدماً من حساب آخر." }, 409, request);
  }

  await env.DB.batch([
    env.DB.prepare("UPDATE users SET phone = ? WHERE id = ?").bind(pendingReq.new_phone, session.user.id),
    env.DB.prepare("DELETE FROM phone_change_requests WHERE user_id = ?").bind(session.user.id)
  ]);

  return json({
    success: true,
    message: "تم تغيير رقم الهاتف بنجاح. استخدمه لتسجيل الدخول مستقبلاً.",
    newPhone: pendingReq.new_phone
  }, 200, request);
}

// ==========================================
// ADMIN - STORES
// ==========================================

async function adminListStores(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;

  if (!session.user.isAdmin) {
    return json({ success: false, error: "غير مصرح." }, 403, request);
  }

  const result = await env.DB.prepare(`
    SELECT
      u.id, u.owner_name, u.father_name, u.shop_name, u.shop_address, u.phone, u.created_at,
      COUNT(c.id) AS customer_count,
      COALESCE(SUM(c.total), 0) AS total_sales,
      COALESCE(SUM(c.paid), 0) AS total_paid
    FROM users u
    LEFT JOIN customers c ON c.user_id = u.id
    GROUP BY u.id
    ORDER BY u.created_at DESC
  `).all();

  const stores = (result.results || []).map(s => ({
    ...s,
    customer_count: Number(s.customer_count || 0),
    total_sales: Number(s.total_sales || 0),
    total_paid: Number(s.total_paid || 0),
    total_remaining: Number(s.total_sales || 0) - Number(s.total_paid || 0)
  }));

  return json({ success: true, stores }, 200, request);
}

async function adminGetStore(request, env, storeId) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;

  if (!session.user.isAdmin) {
    return json({ success: false, error: "غير مصرح." }, 403, request);
  }

  const store = await env.DB.prepare(`
    SELECT id, owner_name, father_name, shop_name, shop_address, phone, created_at
    FROM users WHERE id = ? LIMIT 1
  `).bind(storeId).first();

  if (!store) {
    return json({ success: false, error: "المتجر غير موجود." }, 404, request);
  }

  const customersResult = await env.DB.prepare(`
    SELECT id, name, phone, address, purchase_name, total, paid, monthly, created_at
    FROM customers
    WHERE user_id = ?
    ORDER BY created_at DESC
  `).bind(storeId).all();

  const customers = (customersResult.results || []).map(c => ({
    ...c,
    total: Number(c.total),
    paid: Number(c.paid),
    monthly: Number(c.monthly),
    remaining: Number(c.total) - Number(c.paid)
  }));

  const historyResult = await env.DB.prepare(`
    SELECT
      ph.id, ph.description, ph.amount, ph.created_at,
      c.name AS customer_name
    FROM payment_history ph
    JOIN customers c ON c.id = ph.customer_id
    WHERE ph.user_id = ?
    ORDER BY ph.created_at DESC
    LIMIT 100
  `).bind(storeId).all();

  const history = (historyResult.results || []).map(h => ({
    ...h,
    amount: Number(h.amount)
  }));

  return json({ success: true, store, customers, history }, 200, request);
}


// ==========================================
// SUBSCRIPTION
// ==========================================

async function ensureSubscription(env, userId) {
  const existing = await env.DB.prepare(
    "SELECT * FROM subscriptions WHERE user_id = ? LIMIT 1"
  ).bind(userId).first();

  if (existing) return existing;

  const now = new Date().toISOString();
  const expiresAt = expiration(TRIAL_DAYS * 24 * 60);

  await env.DB.prepare(`
    INSERT OR IGNORE INTO subscriptions (user_id, status, plan, started_at, expires_at, updated_at)
    VALUES (?, 'trial', 'trial', ?, ?, ?)
  `).bind(userId, now, expiresAt, now).run();

  return await env.DB.prepare(
    "SELECT * FROM subscriptions WHERE user_id = ? LIMIT 1"
  ).bind(userId).first();
}

async function checkSubscription(env, userId) {
  const sub = await ensureSubscription(env, userId);
  const expired = isExpired(sub.expires_at);
  const daysLeft = Math.max(0, Math.ceil((Date.parse(sub.expires_at) - Date.now()) / (1000 * 60 * 60 * 24)));

  return {
    status: sub.status,
    plan: sub.plan,
    startedAt: sub.started_at,
    expiresAt: sub.expires_at,
    expired,
    daysLeft,
    effectiveStatus: expired ? "expired" : sub.status
  };
}

async function requireActiveSubscription(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session;

  if (session.user.isAdmin) return session;

  const sub = await checkSubscription(env, session.user.id);
  if (sub.expired) {
    return {
      error: json({
        success: false,
        error: "انتهى اشتراكك. يرجى التجديد للمتابعة.",
        needsRenewal: true,
        subscription: sub
      }, 402, request)
    };
  }

  return session;
}

async function getSubscriptionStatus(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;

  const sub = await checkSubscription(env, session.user.id);

  const latestReq = await env.DB.prepare(`
    SELECT id, deposit_ref, amount, status, created_at, reviewed_at, admin_notes
    FROM subscription_requests
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT 1
  `).bind(session.user.id).first();

  return json({
    success: true,
    subscription: sub,
    isAdmin: session.user.isAdmin,
    latestRequest: latestReq || null,
    pricing: {
      monthlyPrice: SUBSCRIPTION_PRICE,
      monthlyDays: SUBSCRIPTION_DAYS,
      trialDays: TRIAL_DAYS
    },
    paymentInfo: PAYMENT_INFO
  }, 200, request);
}

async function submitDeposit(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;

  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const depositRef = cleanText(body.depositRef, 200);
  const amount = Number(body.amount);

  if (!depositRef || !Number.isFinite(amount) || amount <= 0) {
    return json({ success: false, error: "يرجى إدخال رقم هوية الإيداع والمبلغ." }, 400, request);
  }

  const pending = await env.DB.prepare(
    "SELECT id FROM subscription_requests WHERE user_id = ? AND status = 'pending' LIMIT 1"
  ).bind(session.user.id).first();

  if (pending) {
    return json({ success: false, error: "لديك طلب قيد المراجعة. يرجى الانتظار." }, 409, request);
  }

  const requestId = randomHex(16);
  const now = new Date().toISOString();

  await env.DB.prepare(`
    INSERT INTO subscription_requests (id, user_id, deposit_ref, amount, plan_days, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?)
  `).bind(requestId, session.user.id, depositRef, Math.round(amount), SUBSCRIPTION_DAYS, now).run();

  return json({
    success: true,
    message: "تم إرسال طلب التجديد. سيتم مراجعته خلال 24 ساعة.",
    requestId
  }, 201, request);
}


// ==========================================
// ADMIN - SUBSCRIPTION REQUESTS
// ==========================================

async function adminListSubscriptionRequests(request, env) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;

  if (!session.user.isAdmin) {
    return json({ success: false, error: "غير مصرح." }, 403, request);
  }

  const pendingResult = await env.DB.prepare(`
    SELECT r.id, r.user_id, r.deposit_ref, r.amount, r.plan_days, r.created_at,
           u.shop_name, u.phone, u.owner_name
    FROM subscription_requests r
    JOIN users u ON u.id = r.user_id
    WHERE r.status = 'pending'
    ORDER BY r.created_at DESC
  `).all();

  const recentResult = await env.DB.prepare(`
    SELECT r.id, r.user_id, r.deposit_ref, r.amount, r.status, r.admin_notes,
           r.created_at, r.reviewed_at,
           u.shop_name, u.phone, u.owner_name
    FROM subscription_requests r
    JOIN users u ON u.id = r.user_id
    WHERE r.status IN ('approved', 'rejected')
    ORDER BY r.reviewed_at DESC
    LIMIT 20
  `).all();

  return json({
    success: true,
    pending: pendingResult.results || [],
    recent: recentResult.results || []
  }, 200, request);
}

async function adminApproveRequest(request, env, requestId) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;

  if (!session.user.isAdmin) {
    return json({ success: false, error: "غير مصرح." }, 403, request);
  }

  const reqRow = await env.DB.prepare(
    "SELECT id, user_id, plan_days, status FROM subscription_requests WHERE id = ? LIMIT 1"
  ).bind(requestId).first();

  if (!reqRow) {
    return json({ success: false, error: "الطلب غير موجود." }, 404, request);
  }

  if (reqRow.status !== "pending") {
    return json({ success: false, error: "تمت مراجعة الطلب مسبقاً." }, 409, request);
  }

  const days = Number(reqRow.plan_days || SUBSCRIPTION_DAYS);
  const now = new Date().toISOString();

  const existing = await env.DB.prepare(
    "SELECT user_id, expires_at FROM subscriptions WHERE user_id = ? LIMIT 1"
  ).bind(reqRow.user_id).first();

  if (existing) {
    const baseMs = existing.expires_at && Date.parse(existing.expires_at) > Date.now()
      ? Date.parse(existing.expires_at)
      : Date.now();
    const newExpires = new Date(baseMs + days * 24 * 60 * 60 * 1000).toISOString();

    await env.DB.batch([
      env.DB.prepare(`
        UPDATE subscriptions
        SET status = 'active', plan = 'monthly', expires_at = ?, updated_at = ?
        WHERE user_id = ?
      `).bind(newExpires, now, reqRow.user_id),
      env.DB.prepare(`
        UPDATE subscription_requests
        SET status = 'approved', reviewed_at = ?
        WHERE id = ?
      `).bind(now, requestId)
    ]);
  } else {
    const expires = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

    await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO subscriptions (user_id, status, plan, started_at, expires_at, updated_at)
        VALUES (?, 'active', 'monthly', ?, ?, ?)
      `).bind(reqRow.user_id, now, expires, now),
      env.DB.prepare(`
        UPDATE subscription_requests
        SET status = 'approved', reviewed_at = ?
        WHERE id = ?
      `).bind(now, requestId)
    ]);
  }

  return json({
    success: true,
    message: "تمت الموافقة وتفعيل الاشتراك " + days + " يوم."
  }, 200, request);
}

async function adminRejectRequest(request, env, requestId) {
  const session = await requireSession(request, env);
  if (session.error) return session.error;

  if (!session.user.isAdmin) {
    return json({ success: false, error: "غير مصرح." }, 403, request);
  }

  const body = await readBody(request);
  if (body.error) return json({ success: false, error: body.error }, 400, request);

  const reason = cleanText(body.reason, 300) || "لم يصل المبلغ";

  const reqRow = await env.DB.prepare(
    "SELECT id, status FROM subscription_requests WHERE id = ? LIMIT 1"
  ).bind(requestId).first();

  if (!reqRow) {
    return json({ success: false, error: "الطلب غير موجود." }, 404, request);
  }

  if (reqRow.status !== "pending") {
    return json({ success: false, error: "تمت مراجعة الطلب مسبقاً." }, 409, request);
  }

  await env.DB.prepare(`
    UPDATE subscription_requests
    SET status = 'rejected', admin_notes = ?, reviewed_at = datetime('now')
    WHERE id = ?
  `).bind(reason, requestId).run();

  return json({
    success: true,
    message: "تم رفض الطلب."
  }, 200, request);
}
