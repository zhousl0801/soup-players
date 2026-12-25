import { createApplication } from './app.js';

const production = process.env.NODE_ENV === 'production';
const application = await createApplication({ clientMode: production ? 'static' : 'vite' });
const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? '127.0.0.1';

application.httpServer.listen(port, hostname, () => {
  console.log(JSON.stringify({
    level: 'info', message: 'soup-players started', port,
    mode: production ? 'production' : 'development', persistence: 'sqlite', hostMode: application.host.mode,
  }));
});

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await application.close();
  process.exit(0);
}
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
