import { createApp } from "./http.js";

const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT должен быть целым числом от 1 до 65535.");

const server = createApp();
server.listen(port, host, () => console.log("NightFall AI слушает %s:%d", host, port));
