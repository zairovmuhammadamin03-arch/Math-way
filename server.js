const app = require("./app");
const db = require("./lib/db");
const payme = require("./lib/payme");

const PORT = Number(process.env.PORT) || 3000;

app.listen(PORT, () => {
    const paymeCfg = payme.getPaymeConfig();
    console.log(`MathWay server ishga tushdi: http://localhost:${PORT}`);
    console.log(`Ma'lumotlar bazasi rejimi: ${db.getDatabaseMode()}`);
    console.log(
        `Payme rejimi: ${paymeCfg.mode} (${paymeCfg.configured ? "kalitlar kiritilgan" : "kalitlar .env da kutilmoqda"})`
    );
});
