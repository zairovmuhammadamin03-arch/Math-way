require("dotenv").config();

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const db = require("./lib/db");
const payme = require("./lib/payme");

const app = express();

const JWT_SECRET =
    process.env.JWT_SECRET || "mathway_dev_fallback_secret_change_in_env";
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || "messi").trim();
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || "2014");

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());

function sanitizeUser(u) {
    if (!u) return null;
    return {
        id: u.id,
        username: u.username,
        coins: u.coins,
        streak: u.streak,
        lastDay: u.lastDay,
        lastBonusDate: u.lastBonusDate,
        lastCompletedTime: u.lastCompletedTime,
        completed: u.completed,
        completedDayTimes: u.completedDayTimes,
        inventory: u.inventory,
        isPremium: Boolean(u.isPremium),
        premiumPlan: u.premiumPlan || "",
        premiumActivatedAt: u.premiumActivatedAt || null,
        createdAt: u.createdAt || null
    };
}

function cookieOptions() {
    return {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        maxAge: 30 * 24 * 60 * 60 * 1000
    };
}

function getAuthToken(req, cookieName) {
    if (req.cookies && req.cookies[cookieName]) {
        return req.cookies[cookieName];
    }
    const auth = req.headers.authorization;
    if (auth && auth.startsWith("Bearer ")) {
        return auth.slice(7);
    }
    return null;
}

async function requireUser(req, res, next) {
    try {
        const token = getAuthToken(req, "mw_token");
        if (!token) {
            return res.status(401).json({ error: "Avval tizimga kiring." });
        }
        const payload = jwt.verify(token, JWT_SECRET);
        if (!payload || payload.role !== "student" || !payload.username) {
            return res.status(401).json({ error: "Sessiya yaroqsiz." });
        }
        const user = await db.getUserByUsername(payload.username);
        if (!user) {
            return res.status(401).json({ error: "Foydalanuvchi topilmadi." });
        }
        req.user = user;
        next();
    } catch (err) {
        return res.status(401).json({ error: "Sessiya muddati tugagan. Qayta kiring." });
    }
}

function requireAdmin(req, res, next) {
    try {
        const token = getAuthToken(req, "mw_admin_token");
        if (!token) {
            return res.status(401).json({ error: "Admin ruxsati talab qilinadi." });
        }
        const payload = jwt.verify(token, JWT_SECRET);
        if (!payload || payload.role !== "admin") {
            return res.status(403).json({ error: "Admin huquqi yo'q." });
        }
        req.admin = payload;
        next();
    } catch (err) {
        return res.status(401).json({ error: "Admin sessiyasi tugagan." });
    }
}

// ============================================================
// SOG'LIK VA SOZLAMALAR
// ============================================================

app.get("/api/health", (req, res) => {
    const paymeCfg = payme.getPaymeConfig();
    res.json({
        ok: true,
        database: db.getDatabaseMode(),
        payme: {
            mode: paymeCfg.mode,
            configured: paymeCfg.configured
        },
        timestamp: new Date().toISOString()
    });
});

app.get("/api/settings", async (req, res) => {
    try {
        const settings = await db.getSettings();
        res.json({ settings });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// FOYDALANUVCHI AUTH (REGISTER / LOGIN / LOGOUT / ME)
// ============================================================

app.post("/api/auth/register", async (req, res) => {
    try {
        const username = String(req.body?.username || "").trim();
        const password = String(req.body?.password || "");

        if (username.length < 3 || password.length < 4) {
            return res.status(400).json({
                error: "Login kamida 3, parol kamida 4 belgidan iborat bo‘lsin."
            });
        }

        const existing = await db.getUserByUsername(username);
        if (existing) {
            return res.status(409).json({
                error: "Bu login band. Boshqa login tanlang."
            });
        }

        const settings = await db.getSettings();
        const passwordHash = await bcrypt.hash(password, 10);

        const created = await db.createUser({
            username,
            passwordHash,
            coins: settings.initialCoins || 15
        });

        const token = jwt.sign(
            { role: "student", username: created.username, uid: created.id },
            JWT_SECRET,
            { expiresIn: "30d" }
        );
        res.cookie("mw_token", token, cookieOptions());
        res.status(201).json({ user: sanitizeUser(created) });
    } catch (err) {
        if (err.code === "23505") {
            return res.status(409).json({ error: "Bu login band. Boshqa login tanlang." });
        }
        res.status(500).json({ error: "Ro'yxatdan o'tishda xatolik: " + err.message });
    }
});

app.post("/api/auth/login", async (req, res) => {
    try {
        const username = String(req.body?.username || "").trim();
        const password = String(req.body?.password || "");

        if (!username || !password) {
            return res.status(400).json({ error: "Login va parolni kiriting." });
        }

        const user = await db.getUserByUsername(username);
        if (!user) {
            return res.status(401).json({ error: "Login yoki parol noto‘g‘ri." });
        }

        const valid = await bcrypt.compare(password, user.passwordHash);
        if (!valid) {
            return res.status(401).json({ error: "Login yoki parol noto‘g‘ri." });
        }

        const token = jwt.sign(
            { role: "student", username: user.username, uid: user.id },
            JWT_SECRET,
            { expiresIn: "30d" }
        );
        res.cookie("mw_token", token, cookieOptions());
        res.json({ user: sanitizeUser(user) });
    } catch (err) {
        res.status(500).json({ error: "Kirishda xatolik: " + err.message });
    }
});

app.post("/api/auth/logout", (req, res) => {
    res.clearCookie("mw_token");
    res.json({ ok: true });
});

app.get("/api/auth/me", requireUser, (req, res) => {
    res.json({ user: sanitizeUser(req.user) });
});

app.put("/api/user/progress", requireUser, async (req, res) => {
    try {
        const body = req.body || {};
        const updated = await db.updateUserProgress(req.user.username, {
            coins: body.coins,
            streak: body.streak,
            lastDay: body.lastDay,
            lastBonusDate: body.lastBonusDate,
            lastCompletedTime: body.lastCompletedTime,
            completed: body.completed,
            completedDayTimes: body.completedDayTimes,
            inventory: body.inventory
        });
        res.json({ user: sanitizeUser(updated) });
    } catch (err) {
        res.status(500).json({ error: "Progressni saqlashda xatolik: " + err.message });
    }
});

// ============================================================
// LOCALSTORAGE -> BAZA MIGRATSIYASI (MA'LUMOT O'CHIRILMAYDI!)
// ============================================================

app.post("/api/migrate/localstorage", async (req, res) => {
    try {
        const accounts = req.body?.accounts && typeof req.body.accounts === "object"
            ? req.body.accounts
            : {};
        const progressByUser = req.body?.progressByUser && typeof req.body.progressByUser === "object"
            ? req.body.progressByUser
            : {};
        const incomingSettings = req.body?.siteSettings && typeof req.body.siteSettings === "object"
            ? req.body.siteSettings
            : null;
        const includeSettings = Boolean(req.body?.includeSettings);

        const migratedUsers = [];
        const skippedUsers = [];

        for (const [usernameRaw, rawPassword] of Object.entries(accounts)) {
            const username = String(usernameRaw || "").trim();
            if (username.length < 3 || typeof rawPassword !== "string" || rawPassword.length < 1) {
                continue;
            }

            const existing = await db.getUserByUsername(username);
            const p = progressByUser[username] || {};

            if (!existing) {
                const passwordHash = await bcrypt.hash(rawPassword, 10);
                await db.createUser({
                    username,
                    passwordHash,
                    coins: typeof p.coins === "number" ? p.coins : 15,
                    streak: typeof p.streak === "number" ? p.streak : 0,
                    lastDay: typeof p.lastDay === "string" ? p.lastDay : "",
                    lastBonusDate: typeof p.lastBonusDate === "string" ? p.lastBonusDate : "",
                    lastCompletedTime: Number(p.lastCompletedTime) || 0,
                    completed: Array.isArray(p.completed) ? p.completed : [],
                    completedDayTimes: p.completedDayTimes && typeof p.completedDayTimes === "object" ? p.completedDayTimes : {},
                    inventory: p.inventory && typeof p.inventory === "object" ? p.inventory : {},
                    isPremium: Boolean(p.isPremium)
                });
                migratedUsers.push(username);
            } else {
                skippedUsers.push(username);
            }
        }

        let settingsMigrated = false;
        if (includeSettings && incomingSettings) {
            await db.updateSettings({
                maintenance: Boolean(incomingSettings.maintenance),
                maintenanceMsg: incomingSettings.maintenanceMsg,
                cooldownEnabled:
                    typeof incomingSettings.cooldownEnabled === "boolean"
                        ? incomingSettings.cooldownEnabled
                        : true,
                announcement: incomingSettings.announcement || "",
                initialCoins: Number(incomingSettings.initialCoins) || 15,
                doubleBonus: Boolean(incomingSettings.doubleBonus)
            });
            settingsMigrated = true;
        }

        res.json({
            ok: true,
            migratedUsers,
            skippedUsers,
            settingsMigrated
        });
    } catch (err) {
        res.status(500).json({ error: "Migratsiya xatoligi: " + err.message });
    }
});

// ============================================================
// PAYME EMBEDDED CHECKOUT (SUBSCRIBE API & MERCHANT API)
// ============================================================

app.get("/api/payme/config", async (req, res) => {
    try {
        const cfg = payme.getPaymeConfig();
        const settings = await db.getSettings();
        res.json({
            mode: cfg.mode,
            configured: cfg.configured,
            premiumPriceUzs: settings.premiumPriceUzs || 49000
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 1-qadam: Kartani Payme serverida tokenizatsiya qilish (cards.create)
// Karta raqami va amal qilish muddati bazaga saqlanmaydi va logga yozilmaydi!
app.post("/api/payme/cards/create", requireUser, async (req, res) => {
    try {
        const number = String(req.body?.number || "").replace(/\D/g, "");
        const expire = String(req.body?.expire || "").replace(/\D/g, "");

        if (number.length !== 16 || expire.length !== 4) {
            return res.status(400).json({
                error: "Karta raqami 16 ta raqam va amal qilish muddati MM/YY (4 ta raqam) bo‘lishi kerak."
            });
        }

        const result = await payme.callPaymeSubscribeApi(
            "cards.create",
            {
                card: { number, expire },
                save: false
            },
            { requireSecret: false }
        );

        const card = result?.card;
        if (!card || !card.token) {
            return res.status(400).json({ error: "Payme karta tokenini qaytarmadi." });
        }

        res.json({
            token: card.token,
            maskedNumber: card.number,
            expire: card.expire,
            verify: Boolean(card.verify)
        });
    } catch (err) {
        res.status(err.statusCode || 400).json({
            error: err.message,
            code: err.code || err.paymeCode || "PAYME_CARD_ERROR"
        });
    }
});

// 2-qadam: SMS tasdiqlash kodini so'rash (cards.get_verify_code)
app.post("/api/payme/cards/get-verify-code", requireUser, async (req, res) => {
    try {
        const token = String(req.body?.token || "").trim();
        if (!token) {
            return res.status(400).json({ error: "Karta tokeni topilmadi." });
        }

        const result = await payme.callPaymeSubscribeApi(
            "cards.get_verify_code",
            { token },
            { requireSecret: false }
        );

        res.json({
            sent: Boolean(result?.sent),
            phone: result?.phone || "",
            wait: Number(result?.wait || 60000)
        });
    } catch (err) {
        res.status(err.statusCode || 400).json({
            error: err.message,
            code: err.code || err.paymeCode || "PAYME_SMS_ERROR"
        });
    }
});

// 3-qadam: SMS kodni tasdiqlash (cards.verify)
app.post("/api/payme/cards/verify", requireUser, async (req, res) => {
    try {
        const token = String(req.body?.token || "").trim();
        const code = String(req.body?.code || "").replace(/\s+/g, "");
        if (!token || !code) {
            return res.status(400).json({ error: "Token va SMS kodni kiriting." });
        }

        const result = await payme.callPaymeSubscribeApi(
            "cards.verify",
            { token, code },
            { requireSecret: false }
        );

        const card = result?.card;
        if (!card || !card.verify) {
            return res.status(400).json({ error: "Karta SMS orqali tasdiqlanmadi." });
        }

        res.json({
            verified: true,
            token: card.token || token,
            maskedNumber: card.number || ""
        });
    } catch (err) {
        res.status(err.statusCode || 400).json({
            error: err.message,
            code: err.code || err.paymeCode || "PAYME_VERIFY_ERROR"
        });
    }
});

// 4-qadam: Chek yaratish va to'lash (receipts.create + receipts.pay + receipts.check)
// Faqat Payme state === 4 ("Чек оплачен") tasdiqlanganda Premium ochiladi!
app.post("/api/payme/checkout/pay", requireUser, async (req, res) => {
    const token = String(req.body?.token || "").trim();
    const cardMasked = String(req.body?.maskedNumber || "").trim();

    if (!token) {
        return res.status(400).json({ error: "Tasdiqlangan karta tokeni topilmadi." });
    }

    const cfg = payme.getPaymeConfig();
    const settings = await db.getSettings();
    const priceUzs = Number(settings.premiumPriceUzs) || 49000;
    const amountTiyin = priceUzs * 100;
    const orderId = `MW-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;

    try {
        await db.createPayment({
            userId: req.user.id,
            username: req.user.username,
            orderId,
            mode: cfg.mode,
            amountTiyin,
            cardMasked,
            status: "pending"
        });

        // 1) Chek yaratish (receipts.create)
        const createRes = await payme.callPaymeSubscribeApi(
            "receipts.create",
            {
                amount: amountTiyin,
                account: {
                    order_id: orderId,
                    username: req.user.username
                },
                description: `MathWay Premium darslar (${req.user.username})`
            },
            { requireSecret: true }
        );

        const receiptId = createRes?.receipt?._id;
        if (!receiptId) {
            await db.updatePaymentByOrderId(orderId, {
                status: "failed",
                raw_response: createRes || null
            });
            return res.status(400).json({ error: "Payme chek yaratishda xatolik yuz berdi." });
        }

        // 2) Chekni to'lash (receipts.pay)
        const payRes = await payme.callPaymeSubscribeApi(
            "receipts.pay",
            {
                id: receiptId,
                token,
                payer: {
                    id: String(req.user.id || req.user.username),
                    name: req.user.username,
                    ip: req.ip || ""
                }
            },
            { requireSecret: true }
        );

        // 3) Chek holatini qayta tekshirish (receipts.check)
        const checkRes = await payme.callPaymeSubscribeApi(
            "receipts.check",
            { id: receiptId },
            { requireSecret: true }
        );

        const receiptState = checkRes?.state ?? payRes?.receipt?.state ?? -1;

        if (receiptState !== 4) {
            await db.updatePaymentByOrderId(orderId, {
                payme_receipt_id: receiptId,
                payme_state: receiptState,
                status: "failed",
                raw_response: { payRes, checkRes }
            });
            return res.status(402).json({
                error: `To‘lov Payme tomonidan tasdiqlanmadi (holat: ${receiptState}). Premium ochilmadi.`,
                paid: false
            });
        }

        // To'lov muvaffaqiyatli (state === 4) -> bazada Premiumni yoqamiz!
        await db.updatePaymentByOrderId(orderId, {
            payme_receipt_id: receiptId,
            payme_state: 4,
            status: "paid",
            paid_at: new Date().toISOString(),
            raw_response: { receipt: payRes?.receipt || checkRes }
        });

        const updatedUser = await db.setUserPremium(req.user.username, {
            isPremium: true,
            plan: "mathway_premium"
        });

        return res.json({
            ok: true,
            paid: true,
            orderId,
            receiptId,
            user: sanitizeUser(updatedUser)
        });
    } catch (err) {
        await db
            .updatePaymentByOrderId(orderId, {
                status: "failed",
                raw_response: { error: err.message, code: err.paymeCode || err.code || null }
            })
            .catch(() => {});

        return res.status(err.statusCode || 400).json({
            error: err.message || "To‘lov amalga oshmadi. Premium ochilmadi.",
            paid: false
        });
    }
});

// Ixtiyoriy: Payme Merchant API JSON-RPC 2.0 Callback endpoint
// Payme Business kabinetida Endpoint URL sifatida: https://SIZNING_SAYT/api/payme/merchant
app.post("/api/payme/merchant", async (req, res) => {
    const rpcId = req.body?.id ?? null;
    if (!payme.verifyMerchantBasicAuth(req.headers.authorization)) {
        return res.json({
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32504, message: "Insufficient privilege to perform this method." }
        });
    }

    const method = req.body?.method;
    const params = req.body?.params || {};

    try {
        if (method === "CheckPerformTransaction") {
            const orderId = params.account?.order_id;
            const order = orderId ? await db.getPaymentByOrderId(orderId) : null;
            if (!order) {
                return res.json({
                    jsonrpc: "2.0",
                    id: rpcId,
                    error: {
                        code: -31050,
                        message: { uz: "Buyurtma topilmadi", ru: "Заказ не найден", en: "Order not found" }
                    }
                });
            }
            if (Number(params.amount) !== Number(order.amount_tiyin)) {
                return res.json({
                    jsonrpc: "2.0",
                    id: rpcId,
                    error: {
                        code: -31001,
                        message: { uz: "Noto'g'ri summa", ru: "Неверная сумма", en: "Invalid amount" }
                    }
                });
            }
            return res.json({ jsonrpc: "2.0", id: rpcId, result: { allow: true } });
        }

        if (method === "CreateTransaction") {
            const txId = params.id;
            const orderId = params.account?.order_id;
            const existingTx = await db.getPaymentByPaymeTxId(txId);
            if (existingTx) {
                return res.json({
                    jsonrpc: "2.0",
                    id: rpcId,
                    result: {
                        create_time: new Date(existingTx.created_at).getTime(),
                        transaction: existingTx.order_id,
                        state: existingTx.status === "paid" ? 2 : 1
                    }
                });
            }
            const order = orderId ? await db.getPaymentByOrderId(orderId) : null;
            if (!order) {
                return res.json({
                    jsonrpc: "2.0",
                    id: rpcId,
                    error: { code: -31050, message: "Order not found" }
                });
            }
            await db.updatePaymentByOrderId(orderId, { payme_transaction_id: txId, payme_state: 1 });
            return res.json({
                jsonrpc: "2.0",
                id: rpcId,
                result: {
                    create_time: Date.now(),
                    transaction: order.order_id,
                    state: 1
                }
            });
        }

        if (method === "PerformTransaction") {
            const tx = await db.getPaymentByPaymeTxId(params.id);
            if (!tx) {
                return res.json({
                    jsonrpc: "2.0",
                    id: rpcId,
                    error: { code: -31003, message: "Transaction not found" }
                });
            }
            const paidAt = tx.paid_at || new Date().toISOString();
            await db.updatePaymentByOrderId(tx.order_id, {
                status: "paid",
                payme_state: 2,
                paid_at: paidAt
            });
            await db.setUserPremium(tx.username, { isPremium: true, plan: "mathway_premium" });
            return res.json({
                jsonrpc: "2.0",
                id: rpcId,
                result: {
                    transaction: tx.order_id,
                    perform_time: new Date(paidAt).getTime(),
                    state: 2
                }
            });
        }

        if (method === "CancelTransaction") {
            const tx = await db.getPaymentByPaymeTxId(params.id);
            if (!tx) {
                return res.json({
                    jsonrpc: "2.0",
                    id: rpcId,
                    error: { code: -31003, message: "Transaction not found" }
                });
            }
            await db.updatePaymentByOrderId(tx.order_id, {
                status: "cancelled",
                payme_state: -1
            });
            await db.setUserPremium(tx.username, { isPremium: false, plan: "" });
            return res.json({
                jsonrpc: "2.0",
                id: rpcId,
                result: {
                    transaction: tx.order_id,
                    cancel_time: Date.now(),
                    state: -1
                }
            });
        }

        if (method === "CheckTransaction") {
            const tx = await db.getPaymentByPaymeTxId(params.id);
            if (!tx) {
                return res.json({
                    jsonrpc: "2.0",
                    id: rpcId,
                    error: { code: -31003, message: "Transaction not found" }
                });
            }
            return res.json({
                jsonrpc: "2.0",
                id: rpcId,
                result: {
                    create_time: new Date(tx.created_at).getTime(),
                    perform_time: tx.paid_at ? new Date(tx.paid_at).getTime() : 0,
                    cancel_time: 0,
                    transaction: tx.order_id,
                    state: tx.status === "paid" ? 2 : tx.status === "cancelled" ? -1 : 1,
                    reason: null
                }
            });
        }

        if (method === "GetStatement") {
            const list = await db.listPayments(100);
            return res.json({
                jsonrpc: "2.0",
                id: rpcId,
                result: {
                    transactions: list
                        .filter(p => p.payme_transaction_id)
                        .map(p => ({
                            id: p.payme_transaction_id,
                            time: new Date(p.created_at).getTime(),
                            amount: p.amount_tiyin,
                            account: { order_id: p.order_id },
                            create_time: new Date(p.created_at).getTime(),
                            perform_time: p.paid_at ? new Date(p.paid_at).getTime() : 0,
                            cancel_time: 0,
                            transaction: p.order_id,
                            state: p.status === "paid" ? 2 : 1,
                            reason: null
                        }))
                }
            });
        }

        return res.json({
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32601, message: "Method not found" }
        });
    } catch (err) {
        return res.json({
            jsonrpc: "2.0",
            id: rpcId,
            error: { code: -32400, message: err.message }
        });
    }
});

// ============================================================
// ADMIN PANEL ENDPOINTLARI
// ============================================================

app.post("/api/admin/login", (req, res) => {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "").trim();

    if (
        username.toLowerCase() === ADMIN_USERNAME.toLowerCase() &&
        password === ADMIN_PASSWORD
    ) {
        const token = jwt.sign(
            { role: "admin", username: ADMIN_USERNAME },
            JWT_SECRET,
            { expiresIn: "12h" }
        );
        res.cookie("mw_admin_token", token, cookieOptions());
        return res.json({ ok: true });
    }

    return res.status(401).json({
        error: "Login yoki parol noto‘g‘ri! Faqat administrator uchun."
    });
});

app.post("/api/admin/logout", (req, res) => {
    res.clearCookie("mw_admin_token");
    res.json({ ok: true });
});

app.get("/api/admin/overview", requireAdmin, async (req, res) => {
    try {
        const [users, settings, payments] = await Promise.all([
            db.listUsers(),
            db.getSettings(),
            db.listPayments(30)
        ]);
        const safeUsers = users.map(sanitizeUser);
        const totalCoins = safeUsers.reduce((sum, u) => sum + (u.coins || 0), 0);
        const totalDaysDone = safeUsers.reduce(
            (sum, u) => sum + Math.floor((u.completed || []).length / 3),
            0
        );
        const premiumUsers = safeUsers.filter(u => u.isPremium).length;

        res.json({
            stats: {
                totalUsers: safeUsers.length,
                totalCoins,
                totalDaysDone,
                premiumUsers
            },
            users: safeUsers,
            settings,
            payments,
            databaseMode: db.getDatabaseMode(),
            payme: {
                mode: payme.getPaymeConfig().mode,
                configured: payme.getPaymeConfig().configured
            }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post("/api/admin/users/:username/coins", requireAdmin, async (req, res) => {
    try {
        const username = req.params.username;
        const amount = Number(req.body?.amount) || 0;
        const user = await db.getUserByUsername(username);
        if (!user) return res.status(404).json({ error: "Foydalanuvchi topilmadi." });

        const updated = await db.updateUserProgress(username, {
            ...user,
            coins: Math.max(0, (user.coins || 0) + amount)
        });
        res.json({ user: sanitizeUser(updated) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post("/api/admin/users/gift-all", requireAdmin, async (req, res) => {
    try {
        const amount = Number(req.body?.amount) || 50;
        const users = await db.listUsers();
        for (const u of users) {
            await db.updateUserProgress(u.username, {
                ...u,
                coins: Math.max(0, (u.coins || 0) + amount)
            });
        }
        res.json({ ok: true, count: users.length });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post("/api/admin/users/:username/unlock-days", requireAdmin, async (req, res) => {
    try {
        const username = req.params.username;
        const daysCount = Number(req.body?.daysCount) || 5;
        const user = await db.getUserByUsername(username);
        if (!user) return res.status(404).json({ error: "Foydalanuvchi topilmadi." });

        const completed = Array.isArray(user.completed) ? [...user.completed] : [];
        const completedDayTimes = { ...(user.completedDayTimes || {}) };
        const currentDays = Math.floor(completed.length / 3);
        const targetDays = Math.min(180, currentDays + daysCount);

        const now = Date.now();
        for (let d = 1; d <= targetDays; d++) {
            for (let t = 1; t <= 3; t++) {
                const key = d * 10 + t;
                if (!completed.includes(key)) {
                    completed.push(key);
                }
            }
            completedDayTimes[d] = now;
        }

        const updated = await db.updateUserProgress(username, {
            ...user,
            completed,
            completedDayTimes,
            lastCompletedTime: now
        });
        res.json({ user: sanitizeUser(updated) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post("/api/admin/users/:username/reset", requireAdmin, async (req, res) => {
    try {
        const username = req.params.username;
        const user = await db.getUserByUsername(username);
        if (!user) return res.status(404).json({ error: "Foydalanuvchi topilmadi." });

        const settings = await db.getSettings();
        const updated = await db.updateUserProgress(username, {
            completed: [],
            coins: settings.initialCoins || 15,
            streak: 0,
            lastDay: "",
            inventory: {},
            lastBonusDate: "",
            lastCompletedTime: 0,
            completedDayTimes: {}
        });
        res.json({ user: sanitizeUser(updated) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post("/api/admin/users/:username/premium", requireAdmin, async (req, res) => {
    try {
        const username = req.params.username;
        const isPremium = Boolean(req.body?.isPremium);
        const updated = await db.setUserPremium(username, {
            isPremium,
            plan: isPremium ? "admin_granted" : ""
        });
        if (!updated) return res.status(404).json({ error: "Foydalanuvchi topilmadi." });
        res.json({ user: sanitizeUser(updated) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete("/api/admin/users/:username", requireAdmin, async (req, res) => {
    try {
        await db.deleteUser(req.params.username);
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete("/api/admin/users", requireAdmin, async (req, res) => {
    try {
        if (req.body?.confirm !== "DELETE_ALL") {
            return res.status(400).json({ error: "Tasdiqlash talab qilinadi." });
        }
        await db.deleteAllUsers();
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put("/api/admin/settings", requireAdmin, async (req, res) => {
    try {
        const updated = await db.updateSettings(req.body || {});
        res.json({ settings: updated });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// STATIK FRONTEND FAYLLARNI XAVFSIZ UZATISH
// (.env, server.js, lib/, data/ fayllari tashqariga chiqarilmaydi!)
// ============================================================

const ROOT_DIR = __dirname;

app.get("/", (req, res) => {
    res.sendFile(path.join(ROOT_DIR, "index.html"));
});

app.get("/index.html", (req, res) => {
    res.sendFile(path.join(ROOT_DIR, "index.html"));
});

app.get("/style.css", (req, res) => {
    res.sendFile(path.join(ROOT_DIR, "style.css"));
});

app.get("/script.js", (req, res) => {
    res.sendFile(path.join(ROOT_DIR, "script.js"));
});

module.exports = app;
