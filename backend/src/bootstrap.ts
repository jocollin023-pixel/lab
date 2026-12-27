import { Logger } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { DataSource } from 'typeorm';
import { config } from './config';
import { ForumCategory, User } from './entities';

const CATEGORIES = [
  [
    'python',
    'Python Development',
    'Разработка на Python',
    'Language, libraries, tooling and best practices.',
    'Язык, библиотеки, инструменты и лучшие практики.',
  ],
  [
    'ai-ml',
    'AI and Machine Learning',
    'ИИ и машинное обучение',
    'Models, training, inference and MLOps.',
    'Модели, обучение, инференс и MLOps.',
  ],
  [
    'data-science',
    'Data Science',
    'Наука о данных',
    'Analysis, visualization and statistics.',
    'Анализ, визуализация и статистика.',
  ],
  [
    'hpc',
    'HPC and Cluster Computing',
    'HPC и кластерные вычисления',
    'Slurm, MPI, parallel and distributed computing.',
    'Slurm, MPI, параллельные и распределённые вычисления.',
  ],
  [
    'scientific',
    'Scientific Computing',
    'Научные вычисления',
    'Simulations, numerical methods and research code.',
    'Моделирование, численные методы и научный код.',
  ],
  [
    'devops',
    'DevOps and Infrastructure',
    'DevOps и инфраструктура',
    'Deployment, Linux, containers and automation.',
    'Развёртывание, Linux, контейнеры и автоматизация.',
  ],
  [
    'general',
    'General Technical Discussion',
    'Общие технические вопросы',
    'Everything else technical.',
    'Всё остальное техническое.',
  ],
];

/** Idempotent first-run setup: administrator account and forum categories */
export async function bootstrap(ds: DataSource) {
  const log = new Logger('Bootstrap');
  const users = ds.getRepository(User);

  if ((await users.count({ where: { role: 'admin' } })) === 0) {
    await users.save(
      users.create({
        username: config.admin.username,
        email: config.admin.email,
        displayName: 'Administrator',
        role: 'admin',
        passwordHash: await bcrypt.hash(config.admin.password, 10),
      }),
    );
    log.warn(`Created administrator "${config.admin.username}". Change its password after the first login.`);
  }

  const cats = ds.getRepository(ForumCategory);

  for (let i = 0; i < CATEGORIES.length; i++) {
    const [slug, nameEn, nameRu, descriptionEn, descriptionRu] = CATEGORIES[i];

    if (!(await cats.findOne({ where: { slug } }))) {
      await cats.save(cats.create({ slug, nameEn, nameRu, descriptionEn, descriptionRu, position: i }));
    }
  }
}
