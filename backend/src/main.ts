import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { DataSource } from 'typeorm';
import { AppModule } from './app.module';
import { bootstrap } from './bootstrap';
import { config, ensureDirs } from './config';
import { mountJupyterProxy } from './workspaces/jupyter.proxy';

async function main() {
  ensureDirs();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, logger: ['log', 'warn', 'error'] });
  app.set('trust proxy', 'loopback');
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
  new Logger('PyLab').log(`API listening on http://${config.host}:${config.port} (compute: ${config.compute.provider}, data: ${config.dataDir})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
