import http from "node:http";

import { createApp } from "./app";

async function main(): Promise<void> {
  const { app, config, db, services } = createApp();
  await services.preflightService.run();

  if (!config.deferStartupChecks) {
    await services.healthService.runCheck("source");
    await services.healthService.runCheck("target");
  } else {
    services.logger.warning({
      category: "startup",
      message: "Startup dependency checks deferred until runtime",
      stage: "startup",
      details: {
        deferStartupChecks: true
      },
      source: "server"
    });
  }

  services.healthService.start();
  services.scheduler.start();

  const server = http.createServer(app);

  await new Promise<void>((resolve) => {
    server.listen(config.port, () => {
      services.logger.info({
        category: "server",
        message: `HTTP server listening on port ${config.port}`,
        stage: "startup",
        source: "server"
      });
      resolve();
    });
  });

  const shutdown = async (signal: string): Promise<void> => {
    services.logger.info({
      category: "server",
      message: `Received ${signal}, shutting down`,
      stage: "shutdown",
      source: "server"
    });

    services.scheduler.stop();
    services.healthService.stop();

    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve();
      });
    });

    db.close();
  };

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void shutdown(signal).finally(() => process.exit(0));
    });
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Startup failed: ${message}`);
  process.exit(1);
});
