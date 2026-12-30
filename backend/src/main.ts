import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { ServerOptions } from 'socket.io';
import cookieParser from 'cookie-parser';
import { DataSource } from 'typeorm';
import { AppModule } from './app.module';
import { bootstrap } from './bootstrap';
import { config, ensureDirs } from './config';
import { mountJupyterProxy } from './workspaces/jupyter.proxy';

/**
 * One socket.io server serves every gateway (realtime, terminal, collab), so its options are set here:
 * - destroyUpgrade off: socket.io would otherwise kill the Jupyter kernel WebSockets sharing this HTTP server
 * - 16 MB messages: the initial state of a large notebook (images in outputs) is sent in one message
 */
class LabXIoAdapter extends IoAdapter {
  createIOServer(port: number, options?: ServerOptions) {
    return super.createIOServer(port, {
      ...options,
      destroyUpgrade: false,
      maxHttpBufferSize: 16 * 1024 * 1024,
    } as ServerOptions);
  }
}

async function main() {
  ensureDirs();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    logger: ['log', 'warn', 'error'],
  });

  app.useWebSocketAdapter(new LabXIoAdapter(app));
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  // Jupyter proxy must see the raw request body, so it is mounted before body parsers
  mountJupyterProxy(app);
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '12mb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '1mb' });
  app.setGlobalPrefix('api', { exclude: [] });
  app.enableCors({ origin: true, credentials: true });
  app.enableShutdownHooks();
  await bootstrap(app.get(DataSource));
  await app.listen(config.port, config.host);
  new Logger('LabX').log(
    `API listening on http://${config.host}:${config.port} (compute: ${config.compute.provider}, data: ${config.dataDir})`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
