process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const DigestFetch = require("digest-fetch");
const QRCode = require("qrcode");
const fs = require("fs");
const path = require("path");

const app = express();

// ================= MIDDLEWARE =================
app.use(express.json());
app.use(cookieParser());

app.use(cors({
    origin: true,
    credentials: true
}));

// ================= SERVIR FRONTEND =================
const frontendPath = path.join(__dirname, "..", "frontend");
console.log("Sirviendo frontend desde:", frontendPath);

app.use(express.static(frontendPath));

app.get("/", (req, res) => {
    res.sendFile(path.join(frontendPath, "login.html"));
});

// ================= CONFIG HIKVISION =================
const HIK_HOST = "https://7.7.7.148";
const HIK_USER = "admin";
const HIK_PASS = "DEFCo0762";

// ---- Cliente digest auto-recuperable ----
function buildClient() {
    return new DigestFetch(HIK_USER, HIK_PASS, { algorithm: "MD5" });
}

let client = buildClient();

async function digestFetchRetry(url, options) {
    let resp = await client.fetch(url, options);

    if (resp.status === 401 || resp.status === 403) {
        console.log("⚠ Digest expirado — regenerando cliente...");
        client = buildClient();
        resp = await client.fetch(url, options);
    }

    return resp;
}

// =============== LOGIN USUARIOS =====================
const users = {
    "101": "95839211",
    "102": "1160430655",
    "103": "1136687070",
    "104": "36724170",
    "201": "5267217",
    "202": "39466116",
    "203": "1137724870",
    "204": "26420891",
    "301": "34497761",
    "302": "35339304",
    "303": "35620354",
    "304": "96041914",
    "401": "38893661",
    "402": "34682611",
    "403": "17944550",
    "404": "20994916",
    "501": "23477278",
    "502": "18122264",
    "503": "31065524",
    "504": "36721944",
    "601": "33691973",
    "602": "37120957",
    "603": "1130880383",
    "701": "26625699"
};

// Middleware de autenticación
function auth(req, res, next) {
    const uf = req.cookies.uf;
    if (!uf || !users[uf]) return res.status(401).json({ error: "No autenticado" });

    req.uf = uf;
    next();
}

// LOGIN
app.post("/login", (req, res) => {
    const { uf, password } = req.body;

    if (!uf || !password)
        return res.status(400).json({ error: "Faltan datos" });

    if (users[uf] !== password)
        return res.status(401).json({ error: "Credenciales inválidas" });

    res.cookie("uf", uf, {
        httpOnly: true,
        secure: false,
        sameSite: "lax",
        maxAge: 86400000
    });

    res.json({ success: true });
});

// LOGOUT
app.get("/logout", (req, res) => {
    res.clearCookie("uf");
    res.json({ success: true });
});

// ================ HISTORIAL =======================
function fileFor(uf) {
    return `historial_${uf}.json`;
}

function getHistorial(uf) {
    const f = fileFor(uf);
    if (!fs.existsSync(f)) return [];
    return JSON.parse(fs.readFileSync(f));
}

function saveHistorial(uf, data) {
    fs.writeFileSync(fileFor(uf), JSON.stringify(data, null, 2));
}

// ============= GENERADORES ===================
function genEmp() {
    return String(Math.floor(Math.random() * 255) + 1);
}

function genCard() {
    return String(Math.floor(1000000000 + Math.random() * 9000000000));
}

// ============= API INVITACIONES =====================
app.post("/api/invitaciones", auth, async (req, res) => {
    try {
        const { nombreInvitado } = req.body;
        const depto = req.uf;

        const employeeNo = genEmp();
        const cardNo = genCard();

        const safeName = nombreInvitado.trim().replace(/ +/g, "_");
        const name = `${safeName}_${depto}`;

        const beginTime = "2025-01-01T00:00:00";
        const endTime = "2030-01-01T23:59:59";

        // ---- Crear usuario ----
        const userPayload = {
            "UserInfo": {
                "employeeNo": employeeNo,
                "name": name,
                "userType": "normal",
                "Valid": {
                    "enable": true,
                    "beginTime": beginTime,
                    "endTime": endTime,
                    "timeType": "local"
                },
                "doorRight": "1",
                "RightPlan": [
                    { "doorNo": 1, "planTemplateNo": "1" }
                ]
            }
        };

        const userResp = await digestFetchRetry(
            `${HIK_HOST}/ISAPI/AccessControl/UserInfo/Record?format=json`,
            {
                method: "POST",
                body: JSON.stringify(userPayload),
                headers: { "Content-Type": "application/json" }
            }
        );

        const userTxt = await userResp.text();
        console.log("UserInfo RESP:", userTxt);

        if (!userTxt.includes("statusCode") ||
            userTxt.includes("Unauthorized") ||
            userTxt.includes("error")) 
        {
            return res.status(500).json({ ok: false, error: "Error creando usuario", detalle: userTxt });
        }

        // ---- Crear tarjeta ----
        const cardPayload = {
            "CardInfo": {
                "employeeNo": employeeNo,
                "cardNo": cardNo,
                "cardType": "normalCard",
                "status": "normal"
            }
        };

        const cardResp = await digestFetchRetry(
            `${HIK_HOST}/ISAPI/AccessControl/CardInfo/Record?format=json`,
            {
                method: "POST",
                body: JSON.stringify(cardPayload),
                headers: { "Content-Type": "application/json" }
            }
        );

        const cardTxt = await cardResp.text();
        console.log("CardInfo RESP:", cardTxt);

        if (cardTxt.includes("employeeNoNotExist") ||
            cardTxt.includes("error")) 
        {
            return res.status(500).json({ ok: false, error: "Error creando tarjeta", detalle: cardTxt });
        }

        // ---- Generar QR ----
        const qr64 = await QRCode.toDataURL(cardNo);

        // ---- Guardar historial ----
        const hist = getHistorial(depto);
        hist.push({
            employeeNo,
            cardNo,
            name,
            qr: qr64,
            estado: "activo",
            fecha: new Date().toISOString()
        });

        saveHistorial(depto, hist);

        res.json({
            ok: true,
            name,
            employeeNo,
            cardNo,
            qr: qr64
        });

    } catch (err) {
        console.log("=== ERROR ===", err);
        res.status(500).json({ ok: false, error: err.toString() });
    }
});

// ===== LISTAR SOLO INVITACIONES ACTIVAS =====
app.get("/api/invitaciones", auth, (req, res) => {
    const todas = getHistorial(req.uf);
    const activas = todas.filter(v => v.estado === "activo");
    res.json(activas);
});

// ============ DESACTIVAR TARJETA (5 INTENTOS) ============
app.post("/api/desactivar", auth, async (req, res) => {
    try {
        const { cardNo } = req.body;
        const uf = req.uf;

        if (!cardNo)
            return res.status(400).json({ ok: false, msg: "Falta cardNo" });

        const payload = {
            "CardInfoDelCond": {
                "CardNoList": [
                    { "cardNo": cardNo }
                ],
                "operateType": "byTerminal",
                "terminalNoList": [1]
            }
        };

        const delay = ms => new Promise(r => setTimeout(r, ms));

        let success = false;
        let lastResponse = "";

        for (let i = 1; i <= 5; i++) {
            console.log(`Intento ${i}: eliminando tarjeta ${cardNo}...`);

            const r = await digestFetchRetry(
                `${HIK_HOST}/ISAPI/AccessControl/CardInfo/Delete?format=json`,
                {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload)
                }
            );

            const txt = await r.text();
            lastResponse = txt;

            console.log(`RESP intento ${i}:`, txt);

            if (txt.includes("statusCode") && txt.includes("1"))
            {
                success = true;
                break;
            }

            await delay(300);
        }

        if (!success) {
            return res.status(500).json({
                ok: false,
                msg: "La controladora no eliminó la tarjeta tras 5 intentos",
                resp: lastResponse
            });
        }

        const hist = getHistorial(uf);
        const item = hist.find(v => v.cardNo === cardNo);
        if (item) item.estado = "desactivado";
        saveHistorial(uf, hist);

        res.json({ ok: true });

    } catch (err) {
        console.error(err);
        res.status(500).json({ ok: false, msg: err.toString() });
    }
});

// ============ ABRIR PUERTA ============
app.post("/api/abrir", auth, async (req, res) => {
    try {
        const xmlBody =
            `<RemoteControlDoor version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">
                <cmd>open</cmd>
             </RemoteControlDoor>`;

        const hikResp = await digestFetchRetry(
            `${HIK_HOST}/ISAPI/AccessControl/RemoteControl/door/1`,
            {
                method: "PUT",
                headers: { "Content-Type": "application/xml" },
                body: xmlBody
            }
        );

        const txt = await hikResp.text();
        console.log("ABRIR PUERTA RESP:", txt);

        if (txt.includes("statusCode") && txt.includes("1"))
            return res.json({ ok: true });

        res.status(500).json({ ok: false, msg: txt });

    } catch (err) {
        console.error("ERR abrir puerta:", err);
        res.status(500).json({ ok: false, msg: err.toString() });
    }
});

// ================= INIT =================
app.listen(3000, () =>
    console.log("Backend corriendo en http://localhost:3000")
);
