import { createServer } from './app.js';

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';
const server = createServer();
server.listen(port, host, () => console.log(`daftar-lite listening on http://${host}:${port}`));
const stop = () => { server.close(() => { try { server.db.close(); } catch { /* */ } process.exit(0); }); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
